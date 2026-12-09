import { useState, useEffect, useMemo, useRef, useCallback, type FC } from 'react';
import { generateClient } from 'aws-amplify/data';
import type { Schema } from '../amplify/data/resource';
import { MapContainer, TileLayer, Marker, Popup, Polyline } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Bus as BusIcon,
  Users,
  AlertTriangle,
  Radio,
  CheckCircle,
  Navigation,
  RefreshCw,
  LogOut,
  ShieldAlert,
  ArrowUpRight,
} from 'lucide-react';
import { AdminAuthGate } from './components/AdminAuthGate';
import { ActiveTripsPanel } from './components/ActiveTripsPanel';
import { BusesManager } from './components/BusesManager';
import { BusDetailView } from './components/BusDetailView';
import { UsersManager } from './components/UsersManager';
import { OperationsCalendarPanel } from './components/OperationsCalendarPanel';
import { SosConsoleView } from './components/SosConsoleView';
import { GlidingMarker } from './components/GlidingMarker';
import { DayReportPage } from './components/DayReportPage';
import { StudentHistoryPage } from './components/StudentHistoryPage';
import { navigate, useHashRoute } from './utils/hashRoute';
import {
  parseStopsJson,
  parsePolylineJson,
  parseSosReporters,
  fallbackStraightPolyline,
  toLocalDateKey,
  onBoardOf,
  formatAlightMethod,
} from './utils/routeUtils';
import {
  hashPin,
  generateSecureId,
  generateSecureQrSecret,
  sanitizeCsvCell,
} from './utils/crypto';
import type { FeeUpsertPayload } from './utils/feeImport';
import './App.css';

const client = generateClient<Schema>({ authMode: 'userPool' });

type BusType = Schema['Bus']['type'];
type BusLocationType = Schema['BusLocation']['type'];
type TripType = Schema['Trip']['type'];
type AttendanceLogType = Schema['AttendanceLog']['type'];
type UserProfileType = Schema['UserProfile']['type'];

const busMarkerIcon = new L.DivIcon({
  className: 'custom-bus-marker',
  html: `<div style="background-color: #f2b705; width: 38px; height: 38px; border-radius: 10px; display: flex; align-items: center; justify-content: center; border: 2.5px solid #1b2330; box-shadow: 0 3px 0 #1b2330;"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#1b2330" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4C2.9 6 1.9 6.8 1.6 7.8l-1.4 5c-.1.4-.2.8-.2 1.2 0 .4.1.8.2 1.2.3 1.1.8 2.8.8 2.8h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/></svg></div>`,
  iconSize: [38, 38],
  iconAnchor: [19, 19],
  popupAnchor: [0, -22],
});

interface FleetPortalProps {
  adminEmail: string;
  onSignOut: () => Promise<void>;
}

const FleetPortal: FC<FleetPortalProps> = ({ adminEmail, onSignOut }) => {
  const [activeTab, setActiveTabState] = useState<'operations' | 'buses' | 'users' | 'sos'>('operations');
  // Day and passenger pages are opened by address; the sidebar returns to the main screens
  const route = useHashRoute();
  const setActiveTab = (tab: 'operations' | 'buses' | 'users' | 'sos') => {
    navigate(null);
    setActiveTabState(tab);
  };
  const [selectedDetailBusId, setSelectedDetailBusId] = useState<string | null>(null);
  const [selectedMapBusFilter, setSelectedMapBusFilter] = useState<string>('all');

  // Real-time DynamoDB entities
  const [buses, setBuses] = useState<BusType[]>([]);
  const [busLocations, setBusLocations] = useState<BusLocationType[]>([]);
  const [trips, setTrips] = useState<TripType[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLogType[]>([]);
  const [users, setUsers] = useState<UserProfileType[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [mapLayer, setMapLayer] = useState<'street' | 'satellite'>('street');
  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [todayLocalKey, setTodayLocalKey] = useState<string>(() => toLocalDateKey());
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(
      () => setTodayLocalKey(toLocalDateKey()),
      60000,
    );
    return () => {
      window.clearInterval(id);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (msg: string) => {
    setGlobalToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setGlobalToast(null), 3500);
  };

  // Paginated snapshot fetch backs up AppSync WebSocket subscriptions so IAM Lambda writes
  // (trip start/location/boarding) always appear promptly even after tab sleep or reconnects.
  const syncFleetSnapshot = useCallback(async () => {
    try {
      async function listAll<T>(
        fetcher: (args: { limit: number; nextToken?: string | null }) => Promise<{
          data: T[];
          nextToken?: string | null;
        }>,
      ): Promise<T[]> {
        const collected: T[] = [];
        let token: string | null | undefined = undefined;
        let guard = 0;
        do {
          const res = await fetcher({ limit: 500, nextToken: token });
          if (Array.isArray(res.data)) collected.push(...res.data);
          token = res.nextToken;
          guard += 1;
        } while (token && guard < 10);
        return collected;
      }

      const [busRows, locRows, tripRows, attRows, userRows] = await Promise.all([
        listAll<BusType>((args) => client.models.Bus.list(args)),
        listAll<BusLocationType>((args) => client.models.BusLocation.list(args)),
        listAll<TripType>((args) => client.models.Trip.list(args)),
        listAll<AttendanceLogType>((args) => client.models.AttendanceLog.list(args)),
        listAll<UserProfileType>((args) => client.models.UserProfile.list(args)),
      ]);

      setBuses([...busRows].sort((a, b) => a.busId.localeCompare(b.busId)));
      setBusLocations([...locRows]);
      setTrips([...tripRows]);
      setAttendanceLogs(
        [...attRows].sort((a, b) =>
          (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''),
        ),
      );
      setUsers(
        [...userRows].sort(
          (a, b) =>
            a.role.localeCompare(b.role) || a.fullName.localeCompare(b.fullName),
        ),
      );
      setLastSyncedAt(new Date());
    } catch (err) {
      console.error('Snapshot sync error', err);
    }
  }, []);

  const handleManualSync = async () => {
    setIsSyncing(true);
    try {
      await syncFleetSnapshot();
    } finally {
      setIsSyncing(false);
    }
  };

  // Real-time observeQuery subscriptions + 5s polling & tab-focus reconciliation
  useEffect(() => {
    const initialSyncTimer = window.setTimeout(() => {
      void syncFleetSnapshot();
    }, 0);

    const subBus = client.models.Bus.observeQuery().subscribe({
      next: ({ items }) => {
        setBuses([...items].sort((a, b) => a.busId.localeCompare(b.busId)));
        setLastSyncedAt(new Date());
      },
      error: (err) => console.error('Bus observeQuery error', err),
    });

    const subBusLoc = client.models.BusLocation.observeQuery().subscribe({
      next: ({ items }) => {
        setBusLocations([...items]);
        setLastSyncedAt(new Date());
      },
      error: (err) => console.error('BusLocation observeQuery error', err),
    });

    const subTrip = client.models.Trip.observeQuery().subscribe({
      next: ({ items }) => {
        setTrips([...items]);
        setLastSyncedAt(new Date());
      },
      error: (err) => console.error('Trip observeQuery error', err),
    });

    const subAttendance = client.models.AttendanceLog.observeQuery().subscribe({
      next: ({ items }) => {
        setAttendanceLogs(
          [...items].sort((a, b) =>
            (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''),
          ),
        );
        setLastSyncedAt(new Date());
      },
      error: (err) => console.error('AttendanceLog observeQuery error', err),
    });

    const subUsers = client.models.UserProfile.observeQuery().subscribe({
      next: ({ items }) => {
        setUsers(
          [...items].sort(
            (a, b) =>
              a.role.localeCompare(b.role) || a.fullName.localeCompare(b.fullName),
          ),
        );
        setLastSyncedAt(new Date());
      },
      error: (err) => console.error('UserProfile observeQuery error', err),
    });

    const pollId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void syncFleetSnapshot();
      }
    }, 5000);

    const handleWakeSync = () => {
      if (document.visibilityState === 'visible') {
        void syncFleetSnapshot();
      }
    };
    window.addEventListener('focus', handleWakeSync);
    document.addEventListener('visibilitychange', handleWakeSync);

    return () => {
      window.clearTimeout(initialSyncTimer);
      window.clearInterval(pollId);
      window.removeEventListener('focus', handleWakeSync);
      document.removeEventListener('visibilitychange', handleWakeSync);
      subBus.unsubscribe();
      subBusLoc.unsubscribe();
      subTrip.unsubscribe();
      subAttendance.unsubscribe();
      subUsers.unsubscribe();
    };
  }, [syncFleetSnapshot]);

  // Emergency SOS list
  const activeSosTrips = useMemo(() => {
    return trips.filter((trip) => trip.status === 'sos');
  }, [trips]);

  const handleResolveSos = async (tripId: string, busId?: string) => {
    try {
      // Read the latest record so recent votes are kept and an ended trip isn't reopened
      const { data: trip, errors: readErrors } = await client.models.Trip.get({ id: tripId });
      if (readErrors?.length || !trip) {
        throw new Error(readErrors?.map((e) => e.message).join(', ') || 'Trip not found');
      }
      if (trip.status !== 'sos') {
        showToast('This SOS alert is no longer active');
        return;
      }

      // Close this incident's votes without deleting them, so the next SOS starts from zero
      const resolvedAt = new Date().toISOString();
      const reporters = parseSosReporters(trip.sosReporterIdsJson).map((r) =>
        r.resolvedAt ? r : { ...r, resolvedAt },
      );
      const { errors } = await client.models.Trip.update({
        id: tripId,
        status: 'active',
        ...(reporters.length > 0 && { sosReporterIdsJson: JSON.stringify(reporters) }),
      });
      if (errors?.length) {
        throw new Error(errors.map((e) => e.message).join(', '));
      }
      if (busId) {
        const existingLoc = busLocations.find((l) => l.busId === busId);
        if (existingLoc) {
          await client.models.BusLocation.update({
            busId,
            tripStatus: 'active',
            sosCategory: null,
            sosTriggerSource: null,
            sosReporterCount: 0,
          });
        }
      }
      showToast('SOS Alert marked as resolved');
    } catch (err) {
      console.error('Could not update trip in DynamoDB:', err);
      alert('Failed to resolve SOS alert in DynamoDB. Please retry.');
    }
  };

  const handleTriggerEmergencyBuzzer = async (
    busId: string,
    tripId: string | undefined,
    message: string,
  ) => {
    const buzzerAlertId = generateSecureId('buz');
    const nowIso = new Date().toISOString();
    try {
      const existingLoc = busLocations.find((l) => l.busId === busId);
      if (existingLoc) {
        const { errors } = await client.models.BusLocation.update({
          busId,
          buzzerAlertId,
          buzzerTarget: 'all',
          buzzerMessage: message,
          buzzerTriggeredAt: nowIso,
        });
        if (errors?.length) throw new Error(errors[0].message);
      } else {
        const { errors } = await client.models.BusLocation.create({
          busId,
          tripId: tripId || 'DISPATCH_ALERT',
          lat: 16.4632,
          lng: 80.5064,
          speed: 0,
          heading: 0,
          boardedCount: 0,
          tripStatus: 'active',
          buzzerAlertId,
          buzzerTarget: 'all',
          buzzerMessage: message,
          buzzerTriggeredAt: nowIso,
        });
        if (errors?.length) throw new Error(errors[0].message);
      }
      if (tripId) {
        await client.models.Trip.update({
          id: tripId,
          buzzerAlertId,
          buzzerTriggeredAt: nowIso,
        });
      }
      showToast(`Emergency buzzer triggered for ${busId} (Driver & Passengers).`);
    } catch (err) {
      console.error('Failed to trigger emergency buzzer:', err);
      alert('Could not broadcast emergency buzzer.');
    }
  };

  // Force End Trip Action
  const handleForceEndTrip = async (tripId: string, busId: string) => {
    try {
      const { errors } = await client.models.Trip.update({
        id: tripId,
        status: 'completed',
        endedAt: new Date().toISOString(),
      });
      if (errors?.length) {
        throw new Error(errors.map((e) => e.message).join(', '));
      }
      const existingLoc = busLocations.find((l) => l.busId === busId);
      if (existingLoc && existingLoc.tripId === tripId) {
        await client.models.BusLocation.update({
          busId,
          speed: 0,
          tripStatus: 'completed',
          onBoardCount: 0,
        });
      }
      showToast(`Trip for ${busId} has been forcibly ended.`);
    } catch (err) {
      console.error('Failed to end trip:', err);
      alert('Failed to end trip in DynamoDB.');
    }
  };

  const handleUpdateTripDestination = async (
    tripId: string,
    busId: string,
    destination: string,
  ) => {
    try {
      const { errors } = await client.models.Trip.update({
        id: tripId,
        destination,
      });
      if (errors?.length) {
        throw new Error(errors.map((e) => e.message).join(', '));
      }
      await client.models.Bus.update({ busId, destination });
      const existingLoc = busLocations.find((l) => l.busId === busId);
      if (existingLoc) {
        await client.models.BusLocation.update({ busId, destination });
      }
      showToast(`Destination for ${busId} updated to "${destination}".`);
    } catch (err) {
      console.error('Failed to update trip destination:', err);
      alert('Failed to update destination in DynamoDB.');
    }
  };

  // Bus Management CRUD Actions
  const handleAddBus = async (busData: {
    busId: string;
    routeName: string;
    destination?: string;
    stopsJson?: string;
    routePolylineJson?: string;
    capacity: number;
    qrSecret: string;
  }) => {
    const { errors } = await client.models.Bus.create({
      busId: busData.busId,
      routeName: busData.routeName,
      destination: busData.destination,
      stopsJson: busData.stopsJson,
      routePolylineJson: busData.routePolylineJson,
      capacity: busData.capacity,
      qrSecret: busData.qrSecret,
      isActive: true,
    });
    if (errors?.length) throw new Error(errors[0].message);
  };

  const handleUpdateBus = async (busData: {
    busId: string;
    routeName: string;
    destination?: string;
    stopsJson?: string;
    routePolylineJson?: string;
    capacity: number;
  }) => {
    const { errors } = await client.models.Bus.update({
      busId: busData.busId,
      routeName: busData.routeName,
      destination: busData.destination ?? null,
      stopsJson: busData.stopsJson ?? null,
      routePolylineJson: busData.routePolylineJson ?? null,
      capacity: busData.capacity,
    });
    if (errors?.length) throw new Error(errors[0].message);
  };

  const handleSetAllowUnpaidUntil = async (
    busId: string,
    allowUnpaidUntil: string | null,
  ) => {
    const { errors } = await client.models.Bus.update({
      busId,
      allowUnpaidUntil,
    });
    if (errors?.length) throw new Error(errors[0].message);
    showToast(
      allowUnpaidUntil
        ? `Unpaid boarding grace enabled for ${busId}.`
        : `Strict fee verification restored for ${busId}.`,
    );
  };

  const handleManualBoardPassenger = async (
    busId: string,
    tripId: string,
    passenger: UserProfileType,
  ) => {
    const alreadyBoarded = attendanceLogs.some(
      (log) => log.tripId === tripId && log.studentId === passenger.loginId,
    );
    if (alreadyBoarded) {
      showToast(`${passenger.fullName} is already marked boarded on this trip.`);
      return;
    }
    const loc = busLocations.find((l) => l.busId === busId);
    const { errors } = await client.models.AttendanceLog.create({
      // Same id the server uses, so a passenger cannot be boarded twice on one trip
      id: `ride_${tripId}_${passenger.loginId}_1`,
      tripId,
      busId,
      studentId: passenger.loginId,
      studentName: passenger.fullName,
      scanLat: loc?.lat ?? 16.4632,
      scanLng: loc?.lng ?? 80.5064,
      scannedAt: new Date().toISOString(),
      unpaidOverride: passenger.feePaid === false,
      markedByAdmin: true,
      isGuest: Boolean(passenger.assignedBusId) && passenger.assignedBusId !== busId,
      assignedBusId: passenger.assignedBusId ?? null,
    });
    if (errors?.length) throw new Error(errors[0].message);
    if (loc) {
      await client.models.BusLocation.update({
        busId,
        boardedCount: (loc.boardedCount ?? 0) + 1,
        onBoardCount: (loc.onBoardCount ?? 0) + 1,
      });
    }
    showToast(`Marked ${passenger.fullName} boarded on ${busId}.`);
  };

  const handleRotateSecret = async (busId: string): Promise<string> => {
    const newSecret = generateSecureQrSecret(busId);
    const { errors } = await client.models.Bus.update({
      busId,
      qrSecret: newSecret,
    });
    if (errors?.length) throw new Error(errors[0].message);
    return newSecret;
  };

  const handleDeleteBus = async (busId: string) => {
    // End any trip still open on this bus (trip history is kept)
    const endedAt = new Date().toISOString();
    for (const t of trips.filter(
      (x) => x.busId === busId && (x.status === 'active' || x.status === 'sos'),
    )) {
      const { errors } = await client.models.Trip.update({ id: t.id, status: 'completed', endedAt });
      if (errors?.length) throw new Error(errors[0].message);
    }
    // Remove its live position and route, so a deleted bus never appears on maps or in apps
    if (busLocations.some((l) => l.busId === busId)) {
      const { errors } = await client.models.BusLocation.delete({ busId });
      if (errors?.length) throw new Error(errors[0].message);
    }
    const { errors } = await client.models.Bus.delete({ busId });
    if (errors?.length) throw new Error(errors[0].message);
  };

  // User Management CRUD Actions (hashing PINs client-side before transmission)
  const handleAddUser = async (userData: {
    loginId: string;
    pin: string;
    fullName: string;
    role: string;
    phone?: string;
    assignedBusId?: string;
    parentOfStudentId?: string;
    pickupStopJson?: string | null;
    dropStopJson?: string | null;
    feePaid?: boolean;
    feeReceiptId?: string;
    feeValidUntil?: string | null;
  }) => {
    const pinHash = await hashPin(userData.pin);
    const userId = generateSecureId('usr');
    const { errors } = await client.models.UserProfile.create({
      userId,
      loginId: userData.loginId,
      pinHash,
      fullName: userData.fullName,
      role: userData.role,
      phone: userData.phone,
      assignedBusId: userData.assignedBusId,
      parentOfStudentId: userData.parentOfStudentId,
      pickupStopJson: userData.pickupStopJson ?? null,
      dropStopJson: userData.dropStopJson ?? null,
      feePaid: userData.feePaid ?? true,
      feeReceiptId: userData.feeReceiptId,
      feeValidUntil: userData.feeValidUntil ?? null,
      failedAttempts: 0,
      lockedUntil: null,
    });
    if (errors?.length) throw new Error(errors[0].message);
  };

  const handleUpdateUser = async (userData: {
    userId: string;
    loginId: string;
    pin?: string;
    fullName: string;
    role: string;
    phone?: string;
    assignedBusId?: string;
    parentOfStudentId?: string;
    pickupStopJson?: string | null;
    dropStopJson?: string | null;
    feePaid?: boolean;
    feeReceiptId?: string;
    feeValidUntil?: string | null;
  }) => {
    const patch: {
      userId: string;
      loginId: string;
      pinHash?: string;
      fullName: string;
      role: string;
      phone?: string | null;
      assignedBusId?: string | null;
      parentOfStudentId?: string | null;
      pickupStopJson?: string | null;
      dropStopJson?: string | null;
      feePaid: boolean;
      feeReceiptId?: string | null;
      feeValidUntil?: string | null;
      failedAttempts?: number;
      lockedUntil?: string | null;
    } = {
      userId: userData.userId,
      loginId: userData.loginId,
      fullName: userData.fullName,
      role: userData.role,
      phone: userData.phone ?? null,
      assignedBusId: userData.assignedBusId ?? null,
      parentOfStudentId: userData.parentOfStudentId ?? null,
      pickupStopJson: userData.pickupStopJson ?? null,
      dropStopJson: userData.dropStopJson ?? null,
      feePaid: userData.feePaid ?? true,
      feeReceiptId: userData.feeReceiptId ?? null,
      feeValidUntil: userData.feeValidUntil ?? null,
    };

    if (userData.pin) {
      patch.pinHash = await hashPin(userData.pin);
      patch.failedAttempts = 0;
      patch.lockedUntil = null;
    }

    const { errors } = await client.models.UserProfile.update(patch);
    if (errors?.length) throw new Error(errors[0].message);
  };

  // Touches only the lockout fields so profile and fee data stay intact
  const handleUnlockUser = async (userId: string) => {
    const { errors } = await client.models.UserProfile.update({
      userId,
      failedAttempts: 0,
      lockedUntil: null,
    });
    if (errors?.length) throw new Error(errors[0].message);
  };

  const handleBulkUpsertFeeUser = async (payload: FeeUpsertPayload) => {
    if (payload.kind === 'update') {
      const { errors } = await client.models.UserProfile.update({
        userId: payload.userId,
        ...payload.changes,
      });
      if (errors?.length) throw new Error(errors[0].message);
    } else {
      const { errors } = await client.models.UserProfile.create({
        ...payload.values,
        userId: generateSecureId('usr'),
        loginId: payload.loginId,
        pinHash: payload.pinHash,
        role: 'student',
        failedAttempts: 0,
        lockedUntil: null,
      });
      if (errors?.length) throw new Error(errors[0].message);
    }
  };

  const handleBulkDeleteUsers = async (userIds: string[]) => {
    for (const userId of userIds) {
      const { errors } = await client.models.UserProfile.delete({ userId });
      if (errors?.length) throw new Error(errors[0].message);
    }
  };

  // Data-deletion request: removes every ride record for one passenger (account kept)
  const handleDeleteRideHistory = async (loginId: string): Promise<number> => {
    const ids: string[] = [];
    let nextToken: string | null | undefined;
    do {
      const page = await client.models.AttendanceLog.listAttendanceLogByStudentId(
        { studentId: loginId },
        { nextToken, limit: 1000 },
      );
      if (page.errors?.length) throw new Error(page.errors[0].message);
      ids.push(...(page.data ?? []).map((r) => r.id));
      nextToken = page.nextToken;
    } while (nextToken);
    let deleted = 0;
    for (const id of ids) {
      const { errors } = await client.models.AttendanceLog.delete({ id });
      if (errors?.length) throw new Error(errors[0].message);
      deleted++;
    }
    showToast(`Deleted ${deleted} ride records for ${loginId}.`);
    return deleted;
  };

  const handleToggleFeePaid = async (userId: string, currentStatus: boolean) => {
    try {
      const { errors } = await client.models.UserProfile.update({
        userId,
        feePaid: !currentStatus,
      });
      if (errors?.length) throw new Error(errors[0].message);
      showToast(`Transit fee status updated to ${!currentStatus ? 'Paid' : 'Unpaid'}`);
    } catch (err) {
      console.error('Failed to toggle fee status:', err);
      alert('Could not update fee status.');
    }
  };

  const handleDeleteUser = async (userId: string) => {
    const { errors } = await client.models.UserProfile.delete({ userId });
    if (errors?.length) throw new Error(errors[0].message);
  };

  // KPI Calculations
  // A bus is live only if it is registered and has an open trip. Live location records can
  // outlast their bus or trip (deleted bus, force-ended trip), so their own status is not trusted.
  const liveBusIds = useMemo(() => {
    const registered = new Set(buses.map((b) => b.busId));
    return new Set(
      trips
        .filter((t) => (t.status === 'active' || t.status === 'sos') && registered.has(t.busId))
        .map((t) => t.busId),
    );
  }, [trips, buses]);

  const totalActiveBuses = liveBusIds.size;

  const totalStudentsBoardedToday = useMemo(() => {
    const todayLogs = attendanceLogs.filter(
      (log) => toLocalDateKey(log.scannedAt) === todayLocalKey,
    );
    return todayLogs.length;
  }, [attendanceLogs, todayLocalKey]);

  const activeSosCount = activeSosTrips.length;

  // Numeric per-bus occupancy (not whole-fleet percentage)
  const selectedBusOccupancy = useMemo(() => {
    const targetBus =
      selectedMapBusFilter !== 'all'
        ? buses.find((b) => b.busId === selectedMapBusFilter)
        : buses[0];
    if (!targetBus) {
      return { label: '0 / 45 seats', sub: 'No Bus Registered' };
    }
    const loc = busLocations.find((l) => l.busId === targetBus.busId);
    const boarded = onBoardOf(loc);
    const cap = targetBus.capacity ?? 45;
    return {
      label: `${boarded} / ${cap}`,
      sub: `${targetBus.busId} Seating Strength`,
    };
  }, [buses, busLocations, selectedMapBusFilter]);

  // Display only requested bus on map when filtered (or active tracked buses)
  const displayLocations = useMemo(() => {
    // Never show buses that are no longer registered
    const registered = new Set(buses.map((b) => b.busId));
    const known = busLocations.filter((l) => registered.has(l.busId));
    if (selectedMapBusFilter !== 'all') {
      return known.filter((l) => l.busId === selectedMapBusFilter);
    }
    // Live buses when any are running; otherwise each registered bus's last known position
    return liveBusIds.size > 0 ? known.filter((l) => liveBusIds.has(l.busId)) : known;
  }, [busLocations, buses, liveBusIds, selectedMapBusFilter]);

  const mapRouteOverlay = useMemo(() => {
    const targetBusId =
      selectedMapBusFilter !== 'all'
        ? selectedMapBusFilter
        : displayLocations[0]?.busId;
    if (!targetBusId) return { stops: [], polyline: [] as Array<[number, number]> };
    const bus = buses.find((b) => b.busId === targetBusId);
    const loc = busLocations.find((l) => l.busId === targetBusId);
    const stops = parseStopsJson(loc?.stopsJson || bus?.stopsJson);
    const rawPoly = parsePolylineJson(loc?.routePolylineJson || bus?.routePolylineJson);
    return {
      stops,
      polyline: rawPoly.length >= 2 ? rawPoly : fallbackStraightPolyline(stops),
    };
  }, [selectedMapBusFilter, displayLocations, buses, busLocations]);

  // Formula-safe RFC 4180 CSV Export Handler
  const handleExportCsv = () => {
    if (attendanceLogs.length === 0) {
      alert('No attendance data available to export.');
      return;
    }
    const headers = [
      'Log ID',
      'Trip ID',
      'Bus ID',
      'Passenger ID',
      'Passenger Name',
      'Guest',
      'Boarded At',
      'Board Stop',
      'Board Latitude',
      'Board Longitude',
      'Got Off At',
      'Drop Stop',
      'Drop Latitude',
      'Drop Longitude',
      'Drop Recorded By',
    ];
    const rows = attendanceLogs.map((log) => [
      sanitizeCsvCell(log.id),
      sanitizeCsvCell(log.tripId),
      sanitizeCsvCell(log.busId),
      sanitizeCsvCell(log.studentId),
      sanitizeCsvCell(log.studentName || ''),
      sanitizeCsvCell(log.isGuest ? 'Yes' : 'No'),
      sanitizeCsvCell(log.scannedAt || ''),
      sanitizeCsvCell(log.boardStopName || ''),
      sanitizeCsvCell(log.scanLat ?? ''),
      sanitizeCsvCell(log.scanLng ?? ''),
      sanitizeCsvCell(log.alightedAt || ''),
      sanitizeCsvCell(log.alightStopName || ''),
      sanitizeCsvCell(log.alightLat ?? ''),
      sanitizeCsvCell(log.alightLng ?? ''),
      sanitizeCsvCell(formatAlightMethod(log.alightMethod)),
    ]);

    const csvText = [headers.map(sanitizeCsvCell).join(','), ...rows.map((r) => r.join(','))].join(
      '\n',
    );
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `VahanSync_Attendance_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const headerMeta: Record<typeof activeTab, { title: string; subtitle: string }> = {
    operations: {
      title: 'Live operations',
      subtitle: 'Fleet telemetry, route monitoring, and daily ridership',
    },
    buses: {
      title: selectedDetailBusId ? `Bus ${selectedDetailBusId}` : 'Fleet & routes',
      subtitle: selectedDetailBusId
        ? 'Live route stops, passenger manifest, and unpaid grace override'
        : 'Manage bus credentials, capacities, and route stops',
    },
    users: {
      title: 'Passengers & staff',
      subtitle: 'Manage passenger clearances, driver accounts, and parent links',
    },
    sos: {
      title: 'SOS console',
      subtitle: 'Active emergency incidents and driver-passenger buzzer dispatch',
    },
  };

  return (
    <div className="dispatch-shell">
      {globalToast && (
        <div className="floating-toast">
          <CheckCircle size={16} strokeWidth={1.5} className="text-[var(--positive)]" />
          <span>{globalToast}</span>
        </div>
      )}

      <aside className="dispatch-sidebar">
        <div className="space-y-6">
          <div className="brand-row">
            <div className="brand-mark">
              <BusIcon size={17} strokeWidth={1.5} />
            </div>
            <div>
              <div className="brand-name">VahanSync</div>
              <div className="brand-caption">Transit control tower</div>
            </div>
          </div>

          <div>
            <div className="sidebar-section-label">Dispatch</div>
            <nav className="sidebar-nav" aria-label="Primary navigation">
              <button
                type="button"
                className={`nav-item ${!route && activeTab === 'operations' ? 'active' : ''}`}
                onClick={() => setActiveTab('operations')}
              >
                <span className="nav-item-left">
                  <span className="nav-icon-slot">
                    <Radio size={16} strokeWidth={1.5} />
                  </span>
                  <span>Live operations</span>
                </span>
                {activeSosCount > 0 && (
                  <span className="nav-alert-count">{activeSosCount}</span>
                )}
              </button>

              <button
                type="button"
                className={`nav-item ${!route && activeTab === 'buses' ? 'active' : ''}`}
                onClick={() => {
                  setSelectedDetailBusId(null);
                  setActiveTab('buses');
                }}
              >
                <span className="nav-item-left">
                  <span className="nav-icon-slot">
                    <BusIcon size={16} strokeWidth={1.5} />
                  </span>
                  <span>Fleet &amp; routes</span>
                </span>
                <span className="nav-count-mono">{buses.length}</span>
              </button>

              <button
                type="button"
                className={`nav-item ${!route && activeTab === 'users' ? 'active' : ''}`}
                onClick={() => setActiveTab('users')}
              >
                <span className="nav-item-left">
                  <span className="nav-icon-slot">
                    <Users size={16} strokeWidth={1.5} />
                  </span>
                  <span>Passengers &amp; staff</span>
                </span>
                <span className="nav-count-mono">{users.length}</span>
              </button>

              <button
                type="button"
                className={`nav-item ${!route && activeTab === 'sos' ? 'active' : ''}`}
                onClick={() => setActiveTab('sos')}
              >
                <span className="nav-item-left">
                  <span className="nav-icon-slot">
                    <ShieldAlert
                      size={16}
                      strokeWidth={1.5}
                      className={activeSosCount > 0 ? 'text-[var(--negative)]' : ''}
                    />
                  </span>
                  <span>SOS console</span>
                </span>
                {activeSosCount > 0 && (
                  <span className="nav-alert-count">{activeSosCount}</span>
                )}
              </button>
            </nav>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="sync-status-row">
            <span className="live-dot" aria-hidden="true" />
            <span>
              {lastSyncedAt
                ? `Synced ${lastSyncedAt.toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}`
                : 'Connecting to AppSync'}
            </span>
          </div>
          <div className="px-2 text-[12px] text-[var(--text-muted)] truncate" title={adminEmail}>
            {adminEmail}
          </div>

          <button
            type="button"
            className="btn-secondary w-full h-[32px] text-[12px]"
            onClick={handleManualSync}
            disabled={isSyncing}
            title="Fetch latest trips, locations, and boarding scans"
          >
            <RefreshCw size={14} strokeWidth={1.5} />
            <span>{isSyncing ? 'Syncing' : 'Sync now'}</span>
          </button>

          <button
            type="button"
            className="btn-secondary w-full h-[32px] text-[12px]"
            onClick={onSignOut}
            title="Sign out of Admin Console"
          >
            <LogOut size={14} strokeWidth={1.5} />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      <main className="dispatch-main">
        {activeSosTrips.length > 0 && (
          <div className="sos-banner">
            <div className="sos-banner-left">
              <AlertTriangle size={18} strokeWidth={1.5} className="text-[var(--negative)] shrink-0" />
              <div>
                <span className="sos-headline">Emergency SOS active</span>
                <div className="sos-subline">
                  {activeSosTrips.map((trip) => (
                    <span key={trip.id} className="sos-bus-badge font-mono">
                      {trip.busId} · {trip.driverId}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="btn-secondary h-[32px] text-[12px] px-3"
              onClick={() => activeSosTrips.forEach((t) => handleResolveSos(t.id, t.busId))}
            >
              Resolve alerts
            </button>
          </div>
        )}

        {route?.page === 'day' && (
          <DayReportPage
            date={route.date}
            trips={trips}
            attendanceLogs={attendanceLogs}
            buses={buses}
            users={users}
          />
        )}
        {route?.page === 'student' && (
          <StudentHistoryPage
            loginId={route.loginId}
            month={route.month}
            trips={trips}
            attendanceLogs={attendanceLogs}
            users={users}
            onDeleteHistory={handleDeleteRideHistory}
          />
        )}

        {!route && (
        <header className="page-header">
          <div>
            <h1 className="page-title">{headerMeta[activeTab].title}</h1>
            <p className="page-subtitle">{headerMeta[activeTab].subtitle}</p>
          </div>
        </header>
        )}

        {!route && activeTab === 'operations' && (
          <div className="space-y-5">
            <section className="kpi-grid">
              <div className="kpi-card">
                <span className="kpi-label">Active buses</span>
                <div className="kpi-value text-[var(--positive)]">{totalActiveBuses}</div>
                <div className="kpi-sub">Active trips on road</div>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">Boarded today</span>
                <div className="kpi-value">{totalStudentsBoardedToday}</div>
                <div className="kpi-sub">Verified HMAC scans</div>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">Active SOS alerts</span>
                <div
                  className={`kpi-value ${
                    activeSosCount > 0 ? 'text-[var(--negative)]' : 'text-[var(--text-primary)]'
                  }`}
                >
                  {activeSosCount}
                </div>
                <div className="kpi-sub">
                  {activeSosCount > 0 ? 'Attention required' : 'All fleets normal'}
                </div>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">Bus occupancy</span>
                <div className="kpi-value">{selectedBusOccupancy.label}</div>
                <div className="kpi-sub">{selectedBusOccupancy.sub}</div>
              </div>
            </section>

            <ActiveTripsPanel
              trips={trips}
              busLocations={busLocations}
              buses={buses}
              onForceEndTrip={handleForceEndTrip}
              onUpdateDestination={handleUpdateTripDestination}
              onInspectBus={(busId) => {
                setSelectedDetailBusId(busId);
                setActiveTab('buses');
              }}
            />

            <div className="dashboard-grid">
              <section className="dashboard-panel map-panel">
                <div className="panel-header">
                  <div className="panel-title-group">
                    <Navigation size={16} strokeWidth={1.5} className="text-[var(--route)]" />
                    <h2 className="panel-title">Live fleet map</h2>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={selectedMapBusFilter}
                      onChange={(e) => setSelectedMapBusFilter(e.target.value)}
                      className="filter-select"
                      title="Filter map and calendar by bus"
                    >
                      <option value="all">All active buses</option>
                      {buses.map((b) => (
                        <option key={b.busId} value={b.busId}>
                          {b.busId} — {b.routeName}
                        </option>
                      ))}
                    </select>
                    <div className="segmented-control">
                      <button
                        type="button"
                        className={`segmented-btn ${mapLayer === 'street' ? 'active' : ''}`}
                        onClick={() => setMapLayer('street')}
                      >
                        Street
                      </button>
                      <button
                        type="button"
                        className={`segmented-btn ${mapLayer === 'satellite' ? 'active' : ''}`}
                        onClick={() => setMapLayer('satellite')}
                      >
                        Satellite
                      </button>
                    </div>
                  </div>
                </div>

                <div className="map-container-wrapper">
                  <MapContainer
                    center={[16.4632, 80.5064]}
                    zoom={14}
                    scrollWheelZoom={true}
                    className="leaflet-map"
                  >
                    {mapLayer === 'street' ? (
                      <TileLayer
                        key="street"
                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                      />
                    ) : (
                      <TileLayer
                        key="satellite"
                        attribution="Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community"
                        url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                      />
                    )}
                    {mapRouteOverlay.polyline.length >= 2 && (
                      <Polyline
                        positions={mapRouteOverlay.polyline}
                        pathOptions={{ color: '#2350c2', weight: 4, opacity: 0.78 }}
                      />
                    )}
                    {mapRouteOverlay.stops.map((stop, idx) => (
                      <Marker
                        key={`stop-${stop.order}-${idx}`}
                        position={[stop.lat, stop.lng]}
                        icon={
                          new L.DivIcon({
                            className: 'stop-pin-marker',
                            html: `<div style="background:#ffffff;color:#1b2330;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:10px;border:2px solid #f2b705;">${idx + 1}</div>`,
                            iconSize: [20, 20],
                            iconAnchor: [10, 10],
                          })
                        }
                      >
                        <Popup>Stop #{idx + 1}: {stop.name}</Popup>
                      </Marker>
                    ))}
                    {displayLocations.map((bus) => (
                      <GlidingMarker
                        key={bus.busId}
                        position={[bus.lat || 16.4632, bus.lng || 80.5064]}
                        icon={busMarkerIcon}
                      >
                        <Popup className="custom-popup">
                          <div className="popup-card">
                            <div className="popup-header">
                              <span className="popup-bus-id font-mono">{bus.busId}</span>
                              <span className="popup-status">Live</span>
                            </div>
                            <div className="popup-body tabular-nums">
                              {bus.destination && (
                                <div>
                                  Dest: <strong>{bus.destination}</strong>
                                </div>
                              )}
                              <div>
                                Speed: <strong>{(bus.speed ?? 0).toFixed(1)} km/h</strong>
                              </div>
                              <div>
                                On board: <strong>{onBoardOf(bus)}</strong>
                              </div>
                              <div>
                                Trip: <code className="font-mono">{bus.tripId || 'Active'}</code>
                              </div>
                            </div>
                            <div className="popup-actions">
                              <a
                                href={`https://www.google.com/maps/search/?api=1&query=${bus.lat || 16.4632},${bus.lng || 80.5064}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="google-maps-link inline-flex items-center gap-1"
                              >
                                <span>Open in Google Maps</span>
                                <ArrowUpRight size={13} strokeWidth={1.5} />
                              </a>
                            </div>
                          </div>
                        </Popup>
                      </GlidingMarker>
                    ))}
                  </MapContainer>
                </div>
              </section>

              <OperationsCalendarPanel
                trips={trips}
                attendanceLogs={attendanceLogs}
                buses={buses}
                users={users}
                selectedBusFilter={selectedMapBusFilter}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                onExportCsv={handleExportCsv}
              />
            </div>
          </div>
        )}

        {!route && activeTab === 'buses' && (
          selectedDetailBusId && buses.some((b) => b.busId === selectedDetailBusId) ? (
            <BusDetailView
              bus={buses.find((b) => b.busId === selectedDetailBusId)!}
              location={busLocations.find((l) => l.busId === selectedDetailBusId)}
              trips={trips}
              users={users}
              attendanceLogs={attendanceLogs}
              onBack={() => setSelectedDetailBusId(null)}
              onSetAllowUnpaidUntil={handleSetAllowUnpaidUntil}
              onManualBoardPassenger={handleManualBoardPassenger}
            />
          ) : (
            <BusesManager
              buses={buses}
              trips={trips}
              busLocations={busLocations}
              onSelectBusDetail={(busId) => setSelectedDetailBusId(busId)}
              onAddBus={handleAddBus}
              onUpdateBus={handleUpdateBus}
              onRotateSecret={handleRotateSecret}
              onDeleteBus={handleDeleteBus}
            />
          )
        )}

        {!route && activeTab === 'users' && (
          <UsersManager
            users={users}
            buses={buses}
            onAddUser={handleAddUser}
            onUpdateUser={handleUpdateUser}
            onUnlockUser={handleUnlockUser}
            onBulkUpsertFeeUser={handleBulkUpsertFeeUser}
            onToggleFeePaid={handleToggleFeePaid}
            onDeleteUser={handleDeleteUser}
            onBulkDeleteUsers={handleBulkDeleteUsers}
          />
        )}

        {!route && activeTab === 'sos' && (
          <SosConsoleView
            buses={buses}
            trips={trips}
            busLocations={busLocations}
            onTriggerBuzzer={handleTriggerEmergencyBuzzer}
            onResolveSos={handleResolveSos}
          />
        )}
      </main>
    </div>
  );
};

export default function App() {
  return (
    <AdminAuthGate>
      {({ email, signOut }) => <FleetPortal adminEmail={email} onSignOut={signOut} />}
    </AdminAuthGate>
  );
}

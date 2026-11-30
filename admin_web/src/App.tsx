import { useState, useEffect, useMemo, useRef, type FC } from 'react';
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
  Database,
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
import {
  parseStopsJson,
  parsePolylineJson,
  parseSosReporters,
  fallbackStraightPolyline,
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
  html: `<div style="background-color: #10b981; width: 38px; height: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; border: 3px solid #0f172a; box-shadow: 0 4px 14px rgba(16, 185, 129, 0.6);"><svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4C2.9 6 1.9 6.8 1.6 7.8l-1.4 5c-.1.4-.2.8-.2 1.2 0 .4.1.8.2 1.2.3 1.1.8 2.8.8 2.8h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/></svg></div>`,
  iconSize: [38, 38],
  iconAnchor: [19, 19],
  popupAnchor: [0, -22],
});

interface FleetPortalProps {
  adminEmail: string;
  onSignOut: () => Promise<void>;
}

const FleetPortal: FC<FleetPortalProps> = ({ adminEmail, onSignOut }) => {
  const [activeTab, setActiveTab] = useState<'operations' | 'buses' | 'users' | 'sos'>('operations');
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
  const [todayPrefix, setTodayPrefix] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(
      () => setTodayPrefix(new Date().toISOString().slice(0, 10)),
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

  // Real-time observeQuery subscriptions (authenticated as ADMINS)
  useEffect(() => {
    const subBus = client.models.Bus.observeQuery().subscribe({
      next: ({ items }) =>
        setBuses([...items].sort((a, b) => a.busId.localeCompare(b.busId))),
      error: (err) => console.error('Bus observeQuery error', err),
    });

    const subBusLoc = client.models.BusLocation.observeQuery().subscribe({
      next: ({ items }) => setBusLocations([...items]),
      error: (err) => console.error('BusLocation observeQuery error', err),
    });

    const subTrip = client.models.Trip.observeQuery().subscribe({
      next: ({ items }) => setTrips([...items]),
      error: (err) => console.error('Trip observeQuery error', err),
    });

    const subAttendance = client.models.AttendanceLog.observeQuery().subscribe({
      next: ({ items }) =>
        setAttendanceLogs(
          [...items].sort((a, b) =>
            (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''),
          ),
        ),
      error: (err) => console.error('AttendanceLog observeQuery error', err),
    });

    const subUsers = client.models.UserProfile.observeQuery().subscribe({
      next: ({ items }) =>
        setUsers(
          [...items].sort(
            (a, b) =>
              a.role.localeCompare(b.role) || a.fullName.localeCompare(b.fullName),
          ),
        ),
      error: (err) => console.error('UserProfile observeQuery error', err),
    });

    return () => {
      subBus.unsubscribe();
      subBusLoc.unsubscribe();
      subTrip.unsubscribe();
      subAttendance.unsubscribe();
      subUsers.unsubscribe();
    };
  }, []);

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
    const loc = busLocations.find((l) => l.busId === busId);
    const { errors } = await client.models.AttendanceLog.create({
      tripId,
      busId,
      studentId: passenger.loginId,
      studentName: passenger.fullName,
      scanLat: loc?.lat ?? 16.4632,
      scanLng: loc?.lng ?? 80.5064,
      scannedAt: new Date().toISOString(),
      unpaidOverride: passenger.feePaid === false,
      markedByAdmin: true,
    });
    if (errors?.length) throw new Error(errors[0].message);
    if (loc) {
      await client.models.BusLocation.update({
        busId,
        boardedCount: (loc.boardedCount ?? 0) + 1,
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

  // Seed Sample Campus Data with hashed PINs & cryptographic QR secret
  const handleSeedSampleData = async () => {
    const hasBus01 = buses.some((b) => b.busId === 'BUS_01');
    if (!hasBus01) {
      await client.models.Bus.create({
        busId: 'BUS_01',
        routeName: 'Central Campus Express',
        capacity: 45,
        qrSecret: generateSecureQrSecret('BUS_01'),
        isActive: true,
      });
    }

    const sampleUsers = [
      {
        loginId: 'driver_01',
        pin: '1234',
        fullName: 'Rajesh Sharma',
        role: 'driver',
        assignedBusId: 'BUS_01',
        feePaid: true,
      },
      {
        loginId: 'student_01',
        pin: '1234',
        fullName: 'Aarav Patel',
        role: 'student',
        assignedBusId: 'BUS_01',
        feePaid: true,
      },
      {
        loginId: 'student_02',
        pin: '1234',
        fullName: 'Sneha Reddy',
        role: 'student',
        assignedBusId: 'BUS_01',
        feePaid: false,
      },
      {
        loginId: '9876543210',
        pin: '1234',
        fullName: 'Vikram Patel',
        role: 'parent',
        assignedBusId: 'BUS_01',
        parentOfStudentId: 'student_01',
        feePaid: true,
      },
    ];

    for (const u of sampleUsers) {
      const exists = users.some((existing) => existing.loginId === u.loginId);
      if (!exists) {
        const pinHash = await hashPin(u.pin);
        await client.models.UserProfile.create({
          userId: generateSecureId('usr'),
          loginId: u.loginId,
          pinHash,
          fullName: u.fullName,
          role: u.role,
          assignedBusId: u.assignedBusId,
          parentOfStudentId: u.parentOfStudentId,
          feePaid: u.feePaid,
          failedAttempts: 0,
        });
      }
    }
  };

  // KPI Calculations
  const totalActiveBuses = useMemo(() => {
    const activeFromTrips = new Set(
      trips
        .filter((t) => t.status === 'active' || t.status === 'sos')
        .map((t) => t.busId),
    );
    return activeFromTrips.size;
  }, [trips]);

  const totalStudentsBoardedToday = useMemo(() => {
    const todayLogs = attendanceLogs.filter((log) =>
      (log.scannedAt ?? '').startsWith(todayPrefix),
    );
    return todayLogs.length;
  }, [attendanceLogs, todayPrefix]);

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
    const boarded = loc?.boardedCount ?? 0;
    const cap = targetBus.capacity ?? 45;
    return {
      label: `${boarded} / ${cap}`,
      sub: `${targetBus.busId} Seating Strength`,
    };
  }, [buses, busLocations, selectedMapBusFilter]);

  // Display only requested bus on map when filtered (or active tracked buses)
  const displayLocations = useMemo(() => {
    if (selectedMapBusFilter !== 'all') {
      return busLocations.filter((l) => l.busId === selectedMapBusFilter);
    }
    const activeBusIds = new Set(
      trips
        .filter((t) => t.status === 'active' || t.status === 'sos')
        .map((t) => t.busId),
    );
    if (activeBusIds.size > 0) {
      return busLocations.filter((l) => activeBusIds.has(l.busId));
    }
    return busLocations;
  }, [busLocations, trips, selectedMapBusFilter]);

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
      'Scanned At',
      'Latitude',
      'Longitude',
    ];
    const rows = attendanceLogs.map((log) => [
      sanitizeCsvCell(log.id),
      sanitizeCsvCell(log.tripId),
      sanitizeCsvCell(log.busId),
      sanitizeCsvCell(log.studentId),
      sanitizeCsvCell(log.studentName || ''),
      sanitizeCsvCell(log.scannedAt || ''),
      sanitizeCsvCell(log.scanLat ?? ''),
      sanitizeCsvCell(log.scanLng ?? ''),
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
          <CheckCircle size={16} strokeWidth={1.5} className="text-[#4cc38a]" />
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
                className={`nav-item ${activeTab === 'operations' ? 'active' : ''}`}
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
                className={`nav-item ${activeTab === 'buses' ? 'active' : ''}`}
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
                className={`nav-item ${activeTab === 'users' ? 'active' : ''}`}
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
                className={`nav-item ${activeTab === 'sos' ? 'active' : ''}`}
                onClick={() => setActiveTab('sos')}
              >
                <span className="nav-item-left">
                  <span className="nav-icon-slot">
                    <ShieldAlert
                      size={16}
                      strokeWidth={1.5}
                      className={activeSosCount > 0 ? 'text-[#e5484d]' : ''}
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
            <span>AppSync connected</span>
          </div>
          <div className="px-2 text-[12px] text-[#7a8296] truncate" title={adminEmail}>
            {adminEmail}
          </div>

          {users.length === 0 && (
            <button
              type="button"
              className="btn-secondary w-full h-[32px] text-[12px]"
              onClick={handleSeedSampleData}
              title="Preload sample bus, driver, and passenger records"
            >
              <Database size={14} strokeWidth={1.5} />
              <span>Seed sample data</span>
            </button>
          )}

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
              <AlertTriangle size={18} strokeWidth={1.5} className="text-[#e5484d] shrink-0" />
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

        <header className="page-header">
          <div>
            <h1 className="page-title">{headerMeta[activeTab].title}</h1>
            <p className="page-subtitle">{headerMeta[activeTab].subtitle}</p>
          </div>
        </header>

        {activeTab === 'operations' && (
          <div className="space-y-5">
            <section className="kpi-grid">
              <div className="kpi-card">
                <span className="kpi-label">Active buses</span>
                <div className="kpi-value text-[#4cc38a]">{totalActiveBuses}</div>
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
                    activeSosCount > 0 ? 'text-[#e5484d]' : 'text-[#eef0f5]'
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
                    <Navigation size={16} strokeWidth={1.5} className="text-[#10b981]" />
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
                        pathOptions={{ color: '#10b981', weight: 4, opacity: 0.78 }}
                      />
                    )}
                    {mapRouteOverlay.stops.map((stop, idx) => (
                      <Marker
                        key={`stop-${stop.order}-${idx}`}
                        position={[stop.lat, stop.lng]}
                        icon={
                          new L.DivIcon({
                            className: 'stop-pin-marker',
                            html: `<div style="background:#11141c;color:#eef0f5;width:20px;height:20px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:10px;border:2px solid #10b981;">${idx + 1}</div>`,
                            iconSize: [20, 20],
                            iconAnchor: [10, 10],
                          })
                        }
                      >
                        <Popup>Stop #{idx + 1}: {stop.name}</Popup>
                      </Marker>
                    ))}
                    {displayLocations.map((bus) => (
                      <Marker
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
                                Boarded: <strong>{bus.boardedCount ?? 0}</strong>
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
                      </Marker>
                    ))}
                  </MapContainer>
                </div>
              </section>

              <OperationsCalendarPanel
                trips={trips}
                attendanceLogs={attendanceLogs}
                selectedBusFilter={selectedMapBusFilter}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                onExportCsv={handleExportCsv}
              />
            </div>
          </div>
        )}

        {activeTab === 'buses' && (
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

        {activeTab === 'users' && (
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
            onSeedSampleData={handleSeedSampleData}
          />
        )}

        {activeTab === 'sos' && (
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

import { type FC } from 'react';
import { MapContainer, TileLayer, Marker, Popup, Polyline } from 'react-leaflet';
import L from 'leaflet';
import type { Schema } from '../../amplify/data/resource';
import {
  parseStopsJson,
  parsePolylineJson,
  fallbackStraightPolyline,
  isBusOverrideActive,
  isUserFeeValid,
  onBoardOf,
} from '../utils/routeUtils';
import {
  ArrowLeft,
  Bus as BusIcon,
  ShieldCheck,
  ShieldOff,
  Clock,
  Route,
  Users,
  CheckCircle,
  UserCheck,
  MapPin,
} from 'lucide-react';

type BusType = Schema['Bus']['type'];
type BusLocationType = Schema['BusLocation']['type'];
type TripType = Schema['Trip']['type'];
type UserProfileType = Schema['UserProfile']['type'];
type AttendanceLogType = Schema['AttendanceLog']['type'];

interface BusDetailViewProps {
  bus: BusType;
  location?: BusLocationType;
  trips: TripType[];
  users: UserProfileType[];
  attendanceLogs: AttendanceLogType[];
  onBack: () => void;
  onSetAllowUnpaidUntil: (busId: string, allowUnpaidUntil: string | null) => Promise<void>;
  onManualBoardPassenger: (busId: string, tripId: string, student: UserProfileType) => Promise<void>;
}

const busPinIcon = new L.DivIcon({
  className: 'custom-bus-marker',
  html: `<div style="background:#f2b705;width:32px;height:32px;border-radius:9px;display:flex;align-items:center;justify-content:center;border:2px solid #1b2330;box-shadow:0 2px 0 #1b2330;"><svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#1b2330" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4C2.9 6 1.9 6.8 1.6 7.8l-1.4 5c-.1.4-.2.8-.2 1.2 0 .4.1.8.2 1.2.3 1.1.8 2.8.8 2.8h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/></svg></div>`,
  iconSize: [32, 32],
  iconAnchor: [16, 16],
});

function stopMarkerIcon(order: number) {
  return new L.DivIcon({
    className: 'stop-pin-marker',
    html: `<div style="background:#edeff2;color:#1b2330;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:11px;border:1.5px solid #1b2330;">${order}</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

export const BusDetailView: FC<BusDetailViewProps> = ({
  bus,
  location,
  trips,
  users,
  attendanceLogs,
  onBack,
  onSetAllowUnpaidUntil,
  onManualBoardPassenger,
}) => {
  const busTrips = trips
    .filter((t) => t.busId === bus.busId)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));

  const activeTrip = busTrips.find((t) => t.status === 'active' || t.status === 'sos');
  const busDrivers = users.filter((u) => u.role === 'driver' && u.assignedBusId === bus.busId);
  const busPassengers = users.filter((u) => u.role === 'student' && u.assignedBusId === bus.busId);

  const stops = parseStopsJson(location?.stopsJson || bus.stopsJson);
  const rawPoly = parsePolylineJson(location?.routePolylineJson || bus.routePolylineJson);
  const polyline = rawPoly.length >= 2 ? rawPoly : fallbackStraightPolyline(stops);

  const capacity = bus.capacity ?? 45;
  const boardedCount = onBoardOf(location);
  const overrideActive = isBusOverrideActive(bus.allowUnpaidUntil);

  const boardedIdsInActiveTrip = new Set(
    activeTrip
      ? attendanceLogs.filter((l) => l.tripId === activeTrip.id).map((l) => l.studentId)
      : [],
  );

  const mapCenter: [number, number] = location
    ? [location.lat, location.lng]
    : stops[0]
    ? [stops[0].lat, stops[0].lng]
    : [16.4632, 80.5064];

  const enableOverrideForDays = async (days: number) => {
    const target = new Date();
    target.setDate(target.getDate() + (days - 1));
    target.setHours(23, 59, 59, 999);
    await onSetAllowUnpaidUntil(bus.busId, target.toISOString());
  };

  return (
    <div className="space-y-5">
      <div className="manager-header-strip">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="btn-secondary h-8 px-3 text-xs"
          >
            <ArrowLeft size={15} strokeWidth={1.5} />
            <span>Back</span>
          </button>
          <div className="bus-badge-icon">
            <BusIcon size={18} strokeWidth={1.5} />
          </div>
          <div>
            <h2 className="text-lg font-medium text-[var(--text-primary)]">
              <span className="font-mono">{bus.busId}</span> — {bus.routeName}
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Destination: <span className="text-[var(--text-secondary)]">{bus.destination || 'Not set'}</span> •{' '}
              Driver:{' '}
              <span className="text-[var(--text-secondary)]">
                {busDrivers[0]?.fullName || activeTrip?.driverId || 'Unassigned'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="px-3 h-8 rounded-lg bg-[var(--bg-raised)] border border-[rgba(27,35,48,0.08)] flex items-center text-xs font-mono tabular-nums text-[var(--text-primary)]">
            {boardedCount} / {capacity} seats
          </div>
          <span
            className={`status-tag ${
              activeTrip
                ? activeTrip.status === 'sos'
                  ? 'status-tag-sos'
                  : 'status-tag-active'
                : 'status-tag-idle'
            }`}
          >
            {activeTrip ? (activeTrip.status === 'sos' ? 'SOS active' : 'Active') : 'Idle'}
          </span>
        </div>
      </div>

      {/* Bus-Wise Temporary Unpaid Boarding Override Control */}
      <div className="p-4 rounded-xl bg-[var(--bg-card)] border border-[rgba(27,35,48,0.08)] flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          {overrideActive ? (
            <ShieldCheck size={18} strokeWidth={1.5} className="text-[var(--warning)] shrink-0" />
          ) : (
            <ShieldOff size={18} strokeWidth={1.5} className="text-[var(--text-muted)] shrink-0" />
          )}
          <div>
            <div className="text-sm font-medium text-[var(--text-primary)]">
              Allow unpaid boarding ({bus.busId})
            </div>
            <div className="text-xs text-[var(--text-muted)]">
              {overrideActive
                ? `Temporary grace active until ${new Date(bus.allowUnpaidUntil!).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
                : 'Strict fee verification active; unpaid passes cannot scan QR to board'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => enableOverrideForDays(1)}
            className="btn-secondary h-8 px-3 text-xs"
          >
            Allow today
          </button>
          <button
            type="button"
            onClick={() => enableOverrideForDays(3)}
            className="btn-secondary h-8 px-3 text-xs"
          >
            Allow 3 days
          </button>
          {overrideActive && (
            <button
              type="button"
              onClick={() => onSetAllowUnpaidUntil(bus.busId, null)}
              className="btn-danger-outline"
            >
              Disable grace
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="dashboard-panel">
          <div className="panel-header">
            <div className="panel-title-group">
              <MapPin size={16} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
              <h3 className="panel-title">Single-bus route and live map</h3>
            </div>
          </div>
          <div className="rounded-lg overflow-hidden border border-[rgba(27,35,48,0.08)] h-80">
            <MapContainer center={mapCenter} zoom={14} scrollWheelZoom={true} className="h-full w-full">
              <TileLayer
                attribution="&copy; OpenStreetMap"
                url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              {polyline.length >= 2 && (
                <Polyline positions={polyline} pathOptions={{ color: '#2350c2', weight: 4 }} />
              )}
              {stops.map((stop, idx) => (
                <Marker
                  key={`${stop.order}-${idx}`}
                  position={[stop.lat, stop.lng]}
                  icon={stopMarkerIcon(idx + 1)}
                >
                  <Popup>
                    Stop {idx + 1}: {stop.name}
                  </Popup>
                </Marker>
              ))}
              {location && (
                <Marker position={[location.lat, location.lng]} icon={busPinIcon}>
                  <Popup>
                    {bus.busId} • {(location.speed ?? 0).toFixed(0)} km/h • {boardedCount}/{capacity} seats
                  </Popup>
                </Marker>
              )}
            </MapContainer>
          </div>
        </div>

        <div className="dashboard-panel">
          <div className="panel-header">
            <div className="panel-title-group">
              <Route size={16} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
              <h3 className="panel-title">
                Route stops ({stops.length}){' '}
                {location?.tripDirection === 'to_home' ? '— Reversed for return' : ''}
              </h3>
            </div>
          </div>
          {stops.length > 0 ? (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {stops.map((s, i) => (
                <div
                  key={`${s.order}-${i}`}
                  className="p-3 rounded-lg bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.06)] flex items-center justify-between text-xs"
                >
                  <div className="flex items-center gap-3">
                    <span className="w-6 h-6 rounded-md bg-[var(--bg-raised)] border border-[rgba(27,35,48,0.08)] text-[var(--text-primary)] font-mono font-medium flex items-center justify-center">
                      {i + 1}
                    </span>
                    <span className="font-medium text-[var(--text-primary)]">{s.name}</span>
                  </div>
                  <span className="font-mono text-xs text-[var(--text-muted)]">
                    {s.lat.toFixed(4)}, {s.lng.toFixed(4)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-[var(--text-muted)] py-8 text-center">
              No route stops configured; edit this bus to drop stops on the map
            </div>
          )}
        </div>
      </div>

      <div className="dashboard-panel">
        <div className="panel-header">
          <div className="panel-title-group">
            <Users size={16} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
            <h3 className="panel-title">
              Assigned passengers ({busPassengers.length})
            </h3>
          </div>
          <span className="text-xs text-[var(--text-muted)]">
            Manual boarding unlocks when a trip is active
          </span>
        </div>

        <div className="table-responsive">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Passenger name</th>
                <th>Login ID</th>
                <th>Phone</th>
                <th>Fee status</th>
                <th>Valid until</th>
                <th style={{ textAlign: 'right' }}>Active trip boarding</th>
              </tr>
            </thead>
            <tbody>
              {busPassengers.length > 0 ? (
                busPassengers.map((p) => {
                  const feeOk = isUserFeeValid(p);
                  const alreadyBoarded = boardedIdsInActiveTrip.has(p.loginId);
                  return (
                    <tr key={p.userId}>
                      <td className="font-medium">{p.fullName}</td>
                      <td className="font-mono text-xs text-[var(--text-secondary)]">{p.loginId}</td>
                      <td className="font-mono text-xs text-[var(--text-muted)]">{p.phone || '—'}</td>
                      <td>
                        <span
                          className={`text-xs font-medium px-2 py-0.5 rounded-md ${
                            feeOk
                              ? 'bg-[rgba(29,122,69,0.12)] text-[var(--positive)]'
                              : overrideActive
                              ? 'bg-[rgba(214,140,0,0.12)] text-[var(--warning)]'
                              : 'bg-[rgba(196,43,59,0.12)] text-[var(--negative)]'
                          }`}
                        >
                          {feeOk ? 'Paid' : overrideActive ? 'Grace approved' : 'Pending or expired'}
                        </span>
                      </td>
                      <td className="text-xs font-mono text-[var(--text-muted)]">
                        {p.feeValidUntil ? p.feeValidUntil.slice(0, 10) : 'No expiry'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        {!activeTrip ? (
                          <span className="text-xs text-[var(--text-muted)]">No active trip</span>
                        ) : alreadyBoarded ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--positive)]">
                            <CheckCircle size={14} strokeWidth={1.5} /> Boarded
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onManualBoardPassenger(bus.busId, activeTrip.id, p)}
                            className="btn-secondary h-8 px-2.5 text-xs"
                          >
                            <UserCheck size={14} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                            <span>Mark boarded</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={6} className="text-center py-8 text-xs text-[var(--text-muted)]">
                    No passengers assigned to {bus.busId}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="dashboard-panel">
        <div className="panel-header">
          <div className="panel-title-group">
            <Clock size={16} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
            <h3 className="panel-title">Historical trips and distance ({busTrips.length})</h3>
          </div>
        </div>
        <div className="table-responsive">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Direction</th>
                <th>Driver</th>
                <th>Start time</th>
                <th>Stop time</th>
                <th>Distance</th>
                <th>Boarded</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {busTrips.length > 0 ? (
                busTrips.slice(0, 25).map((t) => {
                  const count = attendanceLogs.filter((l) => l.tripId === t.id).length;
                  return (
                    <tr key={t.id}>
                      <td className="font-medium">
                        {t.tripDirection === 'to_home' ? 'To home' : 'To campus'}
                      </td>
                      <td className="text-xs font-mono text-[var(--text-secondary)]">{t.driverId}</td>
                      <td className="text-xs font-mono text-[var(--text-secondary)]">
                        {t.startedAt ? new Date(t.startedAt).toLocaleString() : '—'}
                      </td>
                      <td className="text-xs font-mono text-[var(--text-secondary)]">
                        {t.endedAt ? new Date(t.endedAt).toLocaleString() : 'Active'}
                      </td>
                      <td className="font-mono text-xs text-[var(--positive)]">
                        {(t.distanceKm ?? 0).toFixed(2)} km
                      </td>
                      <td className="font-mono text-xs">{count}</td>
                      <td>
                        <span className="status-tag status-tag-idle">{t.status}</span>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="text-center py-8 text-xs text-[var(--text-muted)]">
                    No trips recorded for {bus.busId}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

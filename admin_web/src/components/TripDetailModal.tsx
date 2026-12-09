import { useEffect, useMemo, useRef, type FC } from 'react';
import {
  MapContainer,
  TileLayer,
  Polyline,
  CircleMarker,
  Marker,
  Popup,
  Tooltip,
  useMap,
} from 'react-leaflet';
import L from 'leaflet';
import { X, Clock, Route, User, Users, Timer, MapPin } from 'lucide-react';
import type { Schema } from '../../amplify/data/resource';
import {
  parsePolylineJson,
  parseStopsJson,
  parseStopJson,
  formatAlightMethod,
} from '../utils/routeUtils';

type TripType = Schema['Trip']['type'];
type BusType = Schema['Bus']['type'];
type AttendanceLogType = Schema['AttendanceLog']['type'];
type UserProfileType = Schema['UserProfile']['type'];

interface TripDetailModalProps {
  trip: TripType;
  tripLabel: string;
  bus?: BusType;
  logs: AttendanceLogType[];
  users: UserProfileType[];
  onClose: () => void;
}

const DEFAULT_CENTER: [number, number] = [16.4632, 80.5064];

function stopIcon(order: number) {
  return new L.DivIcon({
    className: 'stop-pin-marker',
    html: `<div style="background:#edeff2;color:#1b2330;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:11px;border:1.5px solid #1b2330;">${order}</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

function formatTime(iso?: string | null): string {
  return iso
    ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '—';
}

function formatDuration(startIso?: string | null, endIso?: string | null): string {
  if (!startIso) return '—';
  const ms = (endIso ? Date.parse(endIso) : Date.now()) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const mins = Math.round(ms / 60000);
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
}

/** Fits the map once on open, and again when the first points arrive, but not on every update. */
const FitToPoints: FC<{ points: Array<[number, number]>; fitKey: string }> = ({
  points,
  fitKey,
}) => {
  const map = useMap();
  // Latest points without making them a dependency, so live updates don't reset the view
  const pointsRef = useRef(points);
  useEffect(() => {
    pointsRef.current = points;
  });
  useEffect(() => {
    const current = pointsRef.current;
    if (current.length === 1) map.setView(current[0], 15);
    if (current.length > 1) map.fitBounds(L.latLngBounds(current), { padding: [28, 28] });
  }, [map, fitKey]);
  return null;
};

export const TripDetailModal: FC<TripDetailModalProps> = ({
  trip,
  tripLabel,
  bus,
  logs,
  users,
  onClose,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const isLive = trip.status === 'active' || trip.status === 'sos';
  const path = parsePolylineJson(trip.pathJson);

  // Planned stops for this direction: return trips run the route in reverse
  const plannedStops = useMemo(() => {
    const stops = parseStopsJson(bus?.stopsJson);
    return trip.tripDirection === 'to_home' ? [...stops].reverse() : stops;
  }, [bus?.stopsJson, trip.tripDirection]);

  const boarded = useMemo(
    () =>
      [...logs]
        .sort((a, b) => (a.scannedAt ?? '').localeCompare(b.scannedAt ?? ''))
        .map((log) => {
          const profile = users.find(
            (u) => u.role === 'student' && u.loginId === log.studentId,
          );
          return { log, pickup: parseStopJson(profile?.pickupStopJson) };
        }),
    [logs, users],
  );

  const scanPoints = boarded.filter(
    ({ log }) => typeof log.scanLat === 'number' && typeof log.scanLng === 'number',
  );
  const dropPoints = boarded.filter(
    ({ log }) => typeof log.alightLat === 'number' && typeof log.alightLng === 'number',
  );
  const onBoardNow = logs.filter((l) => !l.alightedAt).length;

  const allPoints: Array<[number, number]> = [
    ...path,
    ...plannedStops.map((s) => [s.lat, s.lng] as [number, number]),
  ];
  const fitKey = `${trip.id}-${path.length > 0 ? 'path' : 'nopath'}`;

  const stats = [
    { icon: Clock, label: 'Started', value: formatTime(trip.startedAt) },
    {
      icon: Clock,
      label: 'Ended',
      value: trip.endedAt ? formatTime(trip.endedAt) : isLive ? 'In progress' : '—',
    },
    { icon: Timer, label: 'Duration', value: formatDuration(trip.startedAt, trip.endedAt) },
    { icon: Route, label: 'Distance', value: `${(trip.distanceKm ?? 0).toFixed(2)} km` },
    { icon: User, label: 'Driver', value: trip.driverId },
    isLive
      ? {
          icon: Users,
          label: 'On board now',
          value: `${onBoardNow}${bus?.capacity ? ` / ${bus.capacity}` : ''}`,
        }
      : { icon: Users, label: 'Rides', value: String(logs.length) },
  ];

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card"
        style={{ maxWidth: '880px' }}
        role="dialog"
        aria-modal="true"
        aria-label={`${trip.busId} ${tripLabel} details`}
      >
        <div className="modal-header">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h3 className="modal-title">
              <span className="font-mono">{trip.busId}</span> • {tripLabel} (
              {trip.tripDirection === 'to_home' ? 'To home' : 'To campus'})
            </h3>
            <span
              className={`status-tag ${
                trip.status === 'sos'
                  ? 'status-tag-sos'
                  : isLive
                  ? 'status-tag-active'
                  : 'status-tag-idle'
              }`}
            >
              {trip.status === 'sos' ? 'SOS active' : isLive ? 'Live' : 'Completed'}
            </span>
            {trip.endReason === 'breakdown' && (
              <span className="status-tag status-tag-sos">Ended: breakdown</span>
            )}
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} title="Close">
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {stats.map(({ icon: Icon, label, value }) => (
              <div
                key={label}
                className="p-3 rounded-lg bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.06)]"
              >
                <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                  <Icon size={12} strokeWidth={1.5} />
                  <span>{label}</span>
                </div>
                <div className="mt-1 text-sm font-medium text-[var(--text-primary)] font-mono tabular-nums truncate">
                  {value}
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-lg overflow-hidden border border-[rgba(27,35,48,0.08)] h-80 relative">
            <MapContainer
              center={allPoints[0] ?? DEFAULT_CENTER}
              zoom={14}
              scrollWheelZoom={true}
              className="h-full w-full"
            >
              <TileLayer
                attribution="&copy; OpenStreetMap"
                url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              <FitToPoints points={allPoints} fitKey={fitKey} />

              {plannedStops.length >= 2 && (
                <Polyline
                  positions={plannedStops.map((s) => [s.lat, s.lng] as [number, number])}
                  pathOptions={{ color: '#6b7482', weight: 3, opacity: 0.7, dashArray: '6 8' }}
                />
              )}
              {plannedStops.map((stop, idx) => (
                <Marker
                  key={`stop-${idx}`}
                  position={[stop.lat, stop.lng]}
                  icon={stopIcon(idx + 1)}
                >
                  <Popup>
                    Stop {idx + 1}: {stop.name}
                  </Popup>
                </Marker>
              ))}

              {path.length >= 2 && (
                <Polyline positions={path} pathOptions={{ color: '#2350c2', weight: 5 }} />
              )}
              {path.length > 0 && (
                <CircleMarker
                  center={path[0]}
                  radius={7}
                  pathOptions={{ color: '#1b2330', fillColor: '#f2b705', fillOpacity: 1, weight: 2 }}
                >
                  <Tooltip>Start {formatTime(trip.startedAt)}</Tooltip>
                </CircleMarker>
              )}
              {path.length > 1 && (
                <CircleMarker
                  center={path[path.length - 1]}
                  radius={7}
                  pathOptions={{
                    color: '#ffffff',
                    fillColor: isLive ? '#d68c00' : '#c42b3b',
                    fillOpacity: 1,
                    weight: 2,
                  }}
                >
                  <Tooltip>
                    {isLive ? 'Latest position' : `End ${formatTime(trip.endedAt)}`}
                  </Tooltip>
                </CircleMarker>
              )}

              {scanPoints.map(({ log }) => (
                <CircleMarker
                  key={log.id}
                  center={[log.scanLat as number, log.scanLng as number]}
                  radius={5}
                  pathOptions={{ color: '#ffffff', fillColor: '#2350c2', fillOpacity: 1, weight: 1.5 }}
                >
                  <Tooltip>
                    {log.studentName || log.studentId} got on {formatTime(log.scannedAt)}
                    {log.boardStopName ? ` at ${log.boardStopName}` : ''}
                  </Tooltip>
                </CircleMarker>
              ))}
              {dropPoints.map(({ log }) => (
                <CircleMarker
                  key={`${log.id}-off`}
                  center={[log.alightLat as number, log.alightLng as number]}
                  radius={5}
                  pathOptions={{ color: '#ffffff', fillColor: '#e0641b', fillOpacity: 1, weight: 1.5 }}
                >
                  <Tooltip>
                    {log.studentName || log.studentId} got off {formatTime(log.alightedAt)}
                    {log.alightStopName ? ` at ${log.alightStopName}` : ''}
                    {log.alightMethod && log.alightMethod !== 'scan'
                      ? ` (${formatAlightMethod(log.alightMethod)})`
                      : ''}
                  </Tooltip>
                </CircleMarker>
              ))}
            </MapContainer>

            {path.length === 0 && (
              <div className="absolute inset-x-0 top-3 z-[500] flex justify-center pointer-events-none">
                <div className="bg-[var(--bg-sunken)]/90 text-[var(--text-secondary)] text-xs px-3 py-1.5 rounded-md border border-[rgba(27,35,48,0.12)]">
                  {isLive
                    ? 'Waiting for the first GPS position from the driver'
                    : 'No driven path was recorded for this trip'}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
            <span className="flex items-center gap-1.5">
              <span className="w-4 h-1 rounded bg-[var(--signal)]" /> Driven path
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-4 border-t-2 border-dashed border-[var(--text-muted)]" /> Planned route
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--route)]" /> Got on
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[var(--alight)]" /> Got off
            </span>
          </div>

          <div>
            <div className="flex items-center gap-2 mb-2">
              <Users size={14} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
              <span className="text-sm font-medium text-[var(--text-primary)]">
                Passengers ({boarded.length} {boarded.length === 1 ? 'ride' : 'rides'})
              </span>
            </div>
            {boarded.length > 0 ? (
              <div className="table-responsive max-h-56 overflow-y-auto">
                <table className="ledger-table">
                  <thead>
                    <tr>
                      <th>Passenger</th>
                      <th>Login ID</th>
                      <th>Got on</th>
                      <th>Got off</th>
                      <th>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {boarded.map(({ log, pickup }) => (
                      <tr key={log.id}>
                        <td className="font-medium">{log.studentName || 'Passenger'}</td>
                        <td className="text-[var(--text-secondary)] font-mono text-xs">{log.studentId}</td>
                        <td className="text-[var(--text-secondary)] text-xs">
                          <span className="font-mono tabular-nums">{formatTime(log.scannedAt)}</span>
                          {(log.boardStopName || pickup) && (
                            <span className="flex items-center gap-1 text-[var(--text-muted)]">
                              <MapPin size={12} strokeWidth={1.5} />
                              {log.boardStopName ?? `${pickup?.name} (usual stop)`}
                            </span>
                          )}
                        </td>
                        <td className="text-[var(--text-secondary)] text-xs">
                          {log.alightedAt ? (
                            <>
                              <span className="font-mono tabular-nums">{formatTime(log.alightedAt)}</span>
                              <span
                                className={`block ${log.alightMethod === 'missed_scan' ? 'text-[var(--warning)]' : 'text-[var(--text-muted)]'}`}
                              >
                                {[log.alightStopName, formatAlightMethod(log.alightMethod)]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </>
                          ) : (
                            <span className="text-[var(--positive)]">On board</span>
                          )}
                        </td>
                        <td className="text-xs">
                          <span className="text-[var(--text-secondary)]">
                            {log.markedByAdmin ? 'Marked by admin' : 'QR scan'}
                          </span>
                          {log.isGuest && (
                            <span className="ml-2 px-1.5 py-0.5 rounded bg-[rgba(35,80,194,0.14)] text-[var(--route)]">
                              Guest{log.assignedBusId ? ` (usual ${log.assignedBusId})` : ''}
                            </span>
                          )}
                          {log.unpaidOverride && (
                            <span className="ml-2 px-1.5 py-0.5 rounded bg-[rgba(214,140,0,0.14)] text-[var(--warning)]">
                              Grace
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="py-5 text-center text-xs text-[var(--text-muted)] border border-dashed border-[rgba(27,35,48,0.1)] rounded-lg">
                No passengers boarded this trip
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

import type { FC } from 'react';
import type { Schema } from '../../amplify/data/resource';
import { onBoardOf } from '../utils/routeUtils';
import { Square, Navigation, Clock, User, MapPin, ArrowUpRight } from 'lucide-react';

type TripType = Schema['Trip']['type'];
type BusLocationType = Schema['BusLocation']['type'];
type BusType = Schema['Bus']['type'];

interface ActiveTripsPanelProps {
  trips: TripType[];
  busLocations: BusLocationType[];
  buses: BusType[];
  onForceEndTrip: (tripId: string, busId: string) => Promise<void>;
  onUpdateDestination: (
    tripId: string,
    busId: string,
    destination: string,
  ) => Promise<void>;
  onInspectBus: (busId: string) => void;
}

export const ActiveTripsPanel: FC<ActiveTripsPanelProps> = ({
  trips,
  busLocations,
  buses,
  onForceEndTrip,
  onUpdateDestination,
  onInspectBus,
}) => {
  const activeTrips = trips.filter(
    (t) => t.status === 'active' || t.status === 'sos',
  );

  if (activeTrips.length === 0) {
    return (
      <div className="active-trips-banner-empty">
        <div className="flex items-center gap-2.5">
          <span className="w-2 h-2 rounded-full bg-[var(--text-muted)]" />
          <span>No active bus trips broadcasting telemetry right now</span>
        </div>
      </div>
    );
  }

  return (
    <section className="active-trips-section">
      <div className="panel-header">
        <div className="flex items-center gap-2.5">
          <span className="live-dot" />
          <h2 className="panel-title">
            Active trips on road ({activeTrips.length})
          </h2>
        </div>
        <span className="text-xs text-[var(--text-muted)]">
          Live telemetry from driver consoles
        </span>
      </div>

      <div className="active-trips-grid">
        {activeTrips.map((trip) => {
          const matchingBus = buses.find((b) => b.busId === trip.busId);
          const location = busLocations.find((l) => l.busId === trip.busId);
          const isSos = trip.status === 'sos';
          const currentDestination =
            trip.destination ||
            location?.destination ||
            matchingBus?.destination ||
            'Not set';

          return (
            <div
              key={trip.id}
              className={`active-trip-card ${isSos ? 'card-sos-border' : ''}`}
            >
              <div className="trip-card-header">
                <div className="trip-bus-tag">
                  <span className="font-medium text-sm text-[var(--text-primary)] font-mono">
                    {trip.busId}
                  </span>
                  <span
                    className={`status-tag ${
                      isSos ? 'status-tag-sos' : 'status-tag-active'
                    }`}
                  >
                    {isSos ? 'SOS active' : 'On road'}
                  </span>
                  {trip.tripDirection && (
                    <span className="text-xs px-2 py-0.5 rounded-md bg-[var(--bg-raised)] text-[var(--text-secondary)] border border-[rgba(27,35,48,0.08)]">
                      {trip.tripDirection === 'to_home' ? 'To home' : 'To campus'}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    className="btn-secondary h-8 px-2.5 text-xs"
                    title={`Open details for ${trip.busId}`}
                    onClick={() => onInspectBus(trip.busId)}
                  >
                    <ArrowUpRight size={14} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                    <span>Details</span>
                  </button>
                  <button
                    type="button"
                    className="btn-secondary h-8 px-2.5 text-xs"
                    title="Set or change destination for this trip"
                    onClick={() => {
                      const next = window.prompt(
                        `Enter destination for ${trip.busId}:`,
                        currentDestination === 'Not set' ? '' : currentDestination,
                      );
                      if (next !== null && next.trim().length > 0) {
                        onUpdateDestination(trip.id, trip.busId, next.trim());
                      }
                    }}
                  >
                    <MapPin size={14} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                    <span>Set dest</span>
                  </button>
                  <button
                    type="button"
                    className="btn-danger-outline"
                    title="Force stop this trip from admin console"
                    onClick={() => {
                      if (
                        window.confirm(
                          `Force end the active trip for ${trip.busId}?`,
                        )
                      ) {
                        onForceEndTrip(trip.id, trip.busId);
                      }
                    }}
                  >
                    <Square size={12} strokeWidth={1.5} />
                    <span>End trip</span>
                  </button>
                </div>
              </div>

              <div className="text-sm text-[var(--text-secondary)]">
                {matchingBus?.routeName || 'Campus transit route'}
              </div>

              <div className="trip-card-meta">
                <div className="meta-item">
                  <MapPin size={14} strokeWidth={1.5} className="text-[var(--text-muted)] shrink-0" />
                  <span>
                    Destination: <span className="text-[var(--text-primary)]">{currentDestination}</span>
                  </span>
                </div>
                <div className="meta-item">
                  <User size={14} strokeWidth={1.5} className="text-[var(--text-muted)] shrink-0" />
                  <span>
                    Driver: <span className="text-[var(--text-primary)] font-mono">{trip.driverId}</span>
                  </span>
                </div>
                <div className="meta-item">
                  <Clock size={14} strokeWidth={1.5} className="text-[var(--text-muted)] shrink-0" />
                  <span>
                    Started{' '}
                    {trip.startedAt
                      ? new Date(trip.startedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'recently'}
                  </span>
                </div>
                {location && (
                  <div className="meta-item">
                    <Navigation size={14} strokeWidth={1.5} className="text-[var(--text-muted)] shrink-0" />
                    <span className="font-mono text-xs text-[var(--text-secondary)]">
                      {(location.lat ?? 0).toFixed(4)}, {(location.lng ?? 0).toFixed(4)} •{' '}
                      {(location.speed ?? 0).toFixed(0)} km/h • {onBoardOf(location)} on
                      board
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};

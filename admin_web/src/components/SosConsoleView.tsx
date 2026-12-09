import { useState, type FC } from 'react';
import type { Schema } from '../../amplify/data/resource';
import {
  parseSosReporters,
  formatSosCategoryLabel,
  onBoardOf,
} from '../utils/routeUtils';
import {
  AlertTriangle,
  Volume2,
  CheckCircle,
  MapPin,
  Users,
  ShieldAlert,
  ArrowUpRight,
} from 'lucide-react';

type TripType = Schema['Trip']['type'];
type BusLocationType = Schema['BusLocation']['type'];
type BusType = Schema['Bus']['type'];

interface SosConsoleViewProps {
  buses: BusType[];
  trips: TripType[];
  busLocations: BusLocationType[];
  onTriggerBuzzer: (busId: string, tripId: string | undefined, message: string) => Promise<void>;
  onResolveSos: (tripId: string, busId: string) => Promise<void>;
}

export const SosConsoleView: FC<SosConsoleViewProps> = ({
  buses,
  trips,
  busLocations,
  onTriggerBuzzer,
  onResolveSos,
}) => {
  const [selectedBusId, setSelectedBusId] = useState<string>(buses[0]?.busId || '');
  const [customMessage, setCustomMessage] = useState('');
  const [isSending, setIsSending] = useState(false);

  const activeBusId = buses.some((b) => b.busId === selectedBusId)
    ? selectedBusId
    : buses[0]?.busId || '';

  const activeSosTrips = trips.filter((t) => t.status === 'sos');
  const historicalSosTrips = trips
    .filter(
      (t) =>
        t.status !== 'sos' &&
        (Boolean(t.sosCategory) || Boolean(t.sosReporterIdsJson)),
    )
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));

  const handleBroadcastBuzzer = async (targetBusId: string, tripId?: string) => {
    setIsSending(true);
    try {
      const msg =
        customMessage.trim() ||
        `EMERGENCY ALERT FROM DISPATCH (${targetBusId}): Follow safety instructions immediately.`;
      await onTriggerBuzzer(targetBusId, tripId, msg);
      setCustomMessage('');
    } finally {
      setIsSending(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="dashboard-panel" style={{ borderColor: 'rgba(229, 72, 77, 0.28)' }}>
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-[8px] bg-[#e5484d]/12 border border-[#e5484d]/25 flex items-center justify-center text-[#e5484d] shrink-0">
            <Volume2 size={18} strokeWidth={1.5} />
          </div>
          <div>
            <h2 className="text-[16px] font-medium text-[#eef0f5]">
              Emergency buzzer broadcast (driver &amp; passengers)
            </h2>
            <p className="text-[13px] text-[#7a8296] mt-0.5">
              Triggers an emergency siren and alert banner on both the driver and passenger apps for
              the selected bus. Parents are excluded.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <select
            value={activeBusId}
            onChange={(e) => setSelectedBusId(e.target.value)}
            className="filter-select h-[36px]"
          >
            {buses.map((b) => (
              <option key={b.busId} value={b.busId}>
                {b.busId} — {b.routeName}
              </option>
            ))}
            {buses.length === 0 && (
              <option value="" disabled>
                No buses registered
              </option>
            )}
          </select>
          <input
            type="text"
            value={customMessage}
            onChange={(e) => setCustomMessage(e.target.value)}
            placeholder="Optional emergency alert message"
            className="md:col-span-2 h-[36px] px-3 rounded-[8px] bg-[#0b0d14] border border-[rgba(238,240,245,0.1)] text-[13px] text-[#eef0f5] placeholder-[#7a8296] focus:border-[#10b981] outline-none"
          />
          <button
            type="button"
            disabled={isSending || !activeBusId}
            onClick={() => {
              if (!activeBusId) return;
              const activeForBus = trips.find(
                (t) =>
                  t.busId === activeBusId &&
                  (t.status === 'active' || t.status === 'sos'),
              );
              handleBroadcastBuzzer(activeBusId, activeForBus?.id);
            }}
            className="btn-danger-outline justify-center h-[36px]"
          >
            <Volume2 size={15} strokeWidth={1.5} />
            <span>{isSending ? 'Broadcasting' : 'Sound alert buzzer'}</span>
          </button>
        </div>
      </section>

      <section className="dashboard-panel">
        <div className="panel-header">
          <div className="panel-title-group">
            <ShieldAlert size={16} strokeWidth={1.5} className="text-[#e5484d]" />
            <h2 className="panel-title">
              Active SOS alerts <span className="font-mono text-[#7a8296] text-[13px] tabular-nums">({activeSosTrips.length})</span>
            </h2>
          </div>
        </div>

        {activeSosTrips.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {activeSosTrips.map((trip) => {
              const loc = busLocations.find((l) => l.busId === trip.busId);
              const reporters = parseSosReporters(trip.sosReporterIdsJson).filter(
                (r) => !r.resolvedAt,
              );
              const boardedCount = onBoardOf(loc);
              return (
                <div
                  key={trip.id}
                  className="p-4 rounded-[12px] bg-[#161a24] border border-[rgba(229,72,77,0.38)] space-y-3"
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle size={16} strokeWidth={1.5} className="text-[#e5484d]" />
                      <span className="font-mono font-medium text-[#eef0f5]">{trip.busId}</span>
                      <span className="status-tag status-tag-sos">
                        {formatSosCategoryLabel(trip.sosCategory)}
                      </span>
                    </div>
                    <span className="text-[12px] text-[#e5a93b]">
                      Source:{' '}
                      {trip.sosTriggerSource === 'passengers_majority'
                        ? '>50% passengers'
                        : 'Driver'}
                    </span>
                  </div>

                  <div className="text-[13px] text-[#a3a9b8] space-y-1.5">
                    <div className="tabular-nums">
                      Driver: <strong className="font-medium text-[#eef0f5]">{trip.driverId}</strong>
                      <span className="mx-2 text-[#7a8296]">·</span>
                      On board: <strong className="font-medium text-[#eef0f5]">{boardedCount}</strong>
                    </div>
                    {loc && (
                      <div className="flex items-center gap-2">
                        <MapPin size={14} strokeWidth={1.5} className="text-[#4cc38a]" />
                        <span className="font-mono text-[12px] tabular-nums text-[#eef0f5]">
                          {loc.lat.toFixed(5)}, {loc.lng.toFixed(5)}
                        </span>
                        <a
                          href={`https://www.google.com/maps/search/?api=1&query=${loc.lat},${loc.lng}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-0.5 text-[12px] font-medium text-[#10b981] hover:underline"
                        >
                          <span>Open map</span>
                          <ArrowUpRight size={13} strokeWidth={1.5} />
                        </a>
                      </div>
                    )}
                    {reporters.length > 0 && (
                      <div className="flex items-center gap-1.5 text-[12px] text-[#e5a93b]">
                        <Users size={14} strokeWidth={1.5} />
                        <span>
                          Passenger reports (<span className="tabular-nums">{reporters.length}</span>):{' '}
                          {reporters.map((r) => r.fullName).join(', ')}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-1 flex-wrap">
                    <button
                      type="button"
                      disabled={isSending}
                      onClick={() => handleBroadcastBuzzer(trip.busId, trip.id)}
                      className="btn-secondary h-[32px] text-[12px] px-3"
                    >
                      <Volume2 size={14} strokeWidth={1.5} />
                      <span>Alert buzzer</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onResolveSos(trip.id, trip.busId)}
                      className="btn-primary h-[32px] text-[12px] px-3"
                    >
                      <CheckCircle size={14} strokeWidth={1.5} />
                      <span>Resolve SOS</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-8 text-center text-[13px] text-[#7a8296]">
            No active SOS alerts. All fleet units are operating normally.
          </div>
        )}
      </section>

      <section className="dashboard-panel">
        <div className="panel-header">
          <div className="panel-title-group">
            <AlertTriangle size={16} strokeWidth={1.5} className="text-[#7a8296]" />
            <h3 className="panel-title">
              Recent SOS history <span className="font-mono text-[#7a8296] text-[13px] tabular-nums">({historicalSosTrips.length})</span>
            </h3>
          </div>
        </div>
        <div className="table-responsive">
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Bus ID</th>
                <th>Category</th>
                <th>Trigger source</th>
                <th>Passenger reports</th>
                <th>Started at</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {historicalSosTrips.length > 0 ? (
                historicalSosTrips.slice(0, 20).map((t) => {
                  const reps = parseSosReporters(t.sosReporterIdsJson);
                  return (
                    <tr key={t.id}>
                      <td>
                        <span className="bus-pill">{t.busId}</span>
                      </td>
                      <td className="font-medium text-[#eef0f5]">
                        {formatSosCategoryLabel(t.sosCategory)}
                      </td>
                      <td className="text-[13px] text-[#a3a9b8]">
                        {t.sosTriggerSource === 'passengers_majority'
                          ? '>50% passengers'
                          : t.sosTriggerSource || 'Driver'}
                      </td>
                      <td className="font-mono text-[13px] tabular-nums text-[#a3a9b8]">
                        {reps.length}
                      </td>
                      <td className="text-[12px] text-[#7a8296] tabular-nums">
                        {t.startedAt ? new Date(t.startedAt).toLocaleString() : '—'}
                      </td>
                      <td className="text-[12px] font-medium text-[#a3a9b8] capitalize">
                        {t.status}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={6} className="text-center py-6 text-[13px] text-[#7a8296]">
                    No past SOS incidents logged.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};

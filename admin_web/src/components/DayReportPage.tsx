import { useMemo, useState, type FC } from 'react';
import type { Schema } from '../../amplify/data/resource';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Map as MapIcon,
  AlertTriangle,
} from 'lucide-react';
import { toLocalDateKey, formatAlightMethod, formatClock } from '../utils/routeUtils';
import { navigate, shiftDate } from '../utils/hashRoute';
import { sanitizeCsvCell } from '../utils/crypto';
import { GotOnCell, GotOffCell, RideBadges } from './RideCells';
import { TripDetailModal } from './TripDetailModal';

type TripType = Schema['Trip']['type'];
type RideType = Schema['AttendanceLog']['type'];
type BusType = Schema['Bus']['type'];
type UserProfileType = Schema['UserProfile']['type'];

interface DayReportPageProps {
  date: string;
  trips: TripType[];
  attendanceLogs: RideType[];
  buses: BusType[];
  users: UserProfileType[];
}

function formatLongDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

const studentLink = (loginId: string, date: string) => () =>
  navigate({ page: 'student', loginId, month: date.slice(0, 7) });

/** Everything that happened on one day: trips by bus, every ride, and what needs follow-up. */
export const DayReportPage: FC<DayReportPageProps> = ({
  date,
  trips,
  attendanceLogs,
  buses,
  users,
}) => {
  const [busFilter, setBusFilter] = useState('all');
  const [openTripId, setOpenTripId] = useState<string | null>(null);

  const dayTrips = useMemo(
    () =>
      trips
        .filter((t) => toLocalDateKey(t.startedAt ?? t.endedAt) === date)
        .filter((t) => busFilter === 'all' || t.busId === busFilter)
        .sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? '')),
    [trips, date, busFilter],
  );
  const ridesByTrip = useMemo(() => {
    const ids = new Set(dayTrips.map((t) => t.id));
    const map = new Map<string, RideType[]>();
    for (const r of attendanceLogs) {
      if (!ids.has(r.tripId)) continue;
      map.set(r.tripId, [...(map.get(r.tripId) ?? []), r]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.scannedAt ?? '').localeCompare(b.scannedAt ?? ''));
    }
    return map;
  }, [attendanceLogs, dayTrips]);
  const rides = useMemo(() => [...ridesByTrip.values()].flat(), [ridesByTrip]);

  const stats = {
    trips: dayTrips.length,
    buses: new Set(dayTrips.map((t) => t.busId)).size,
    rides: rides.length,
    passengers: new Set(rides.map((r) => r.studentId)).size,
    guests: rides.filter((r) => r.isGuest).length,
    missed: rides.filter((r) => r.alightMethod === 'missed_scan').length,
    breakdowns: dayTrips.filter((t) => t.endReason === 'breakdown').length,
    km: dayTrips.reduce((sum, t) => sum + (t.distanceKm ?? 0), 0),
  };
  const followUp = rides.filter((r) => r.alightMethod === 'missed_scan');
  const busIds = [...new Set(dayTrips.map((t) => t.busId))].sort();
  const tripNumber = (t: TripType) =>
    dayTrips.filter((x) => x.busId === t.busId).findIndex((x) => x.id === t.id) + 1;
  const openTrip = openTripId ? trips.find((t) => t.id === openTripId) : undefined;

  const handleExportCsv = () => {
    const header = [
      'Bus', 'Trip', 'Direction', 'Trip Started', 'Trip Ended', 'Distance km', 'Trip End Reason',
      'Passenger ID', 'Passenger', 'Guest', 'Got On', 'Board Stop', 'Got Off', 'Drop Stop', 'Drop Recorded By',
    ];
    const rows = dayTrips.flatMap((t) =>
      (ridesByTrip.get(t.id) ?? [null]).map((r) => [
        t.busId, `Trip ${tripNumber(t)}`, t.tripDirection === 'to_home' ? 'To home' : 'To campus',
        t.startedAt ?? '', t.endedAt ?? '', (t.distanceKm ?? 0).toFixed(2), t.endReason ?? '',
        r?.studentId ?? '', r?.studentName ?? '', r ? (r.isGuest ? 'Yes' : 'No') : '',
        r?.scannedAt ?? '', r?.boardStopName ?? '', r?.alightedAt ?? '', r?.alightStopName ?? '',
        formatAlightMethod(r?.alightMethod),
      ]),
    );
    const csv = [header, ...rows].map((row) => row.map(sanitizeCsvCell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `VahanSync_Day_${date}${busFilter === 'all' ? '' : `_${busFilter}`}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <header className="page-header flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={() => navigate(null)}>
            <ArrowLeft size={15} strokeWidth={1.5} />
            <span>Live operations</span>
          </button>
          <div>
            <h1 className="page-title">{formatLongDate(date)}</h1>
            <p className="page-subtitle">Every trip, ride and drop-off on this day</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            className="btn-secondary h-9 w-9 justify-center"
            title="Previous day"
            onClick={() => navigate({ page: 'day', date: shiftDate(date, -1) })}
          >
            <ChevronLeft size={16} strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className="btn-secondary h-9 w-9 justify-center"
            title="Next day"
            onClick={() => navigate({ page: 'day', date: shiftDate(date, 1) })}
          >
            <ChevronRight size={16} strokeWidth={1.5} />
          </button>
          <select
            value={busFilter}
            onChange={(e) => setBusFilter(e.target.value)}
            className="filter-select h-9"
            aria-label="Filter by bus"
          >
            <option value="all">All buses</option>
            {buses.map((b) => (
              <option key={b.busId} value={b.busId}>
                {b.busId}
              </option>
            ))}
          </select>
          <button type="button" className="btn-secondary h-9" onClick={handleExportCsv} disabled={!dayTrips.length}>
            <Download size={15} strokeWidth={1.5} />
            <span>Export CSV</span>
          </button>
        </div>
      </header>

      <section className="kpi-grid">
        {[
          { label: 'Trips', value: stats.trips, sub: `${stats.buses} ${stats.buses === 1 ? 'bus' : 'buses'}` },
          { label: 'Rides', value: stats.rides, sub: `${stats.passengers} ${stats.passengers === 1 ? 'passenger' : 'passengers'} · ${stats.guests} guest` },
          {
            label: 'Missed scan-offs',
            value: stats.missed,
            sub: stats.missed ? 'Follow up below' : 'All drop-offs scanned',
            warn: stats.missed > 0,
          },
          {
            label: 'Distance',
            value: `${stats.km.toFixed(1)} km`,
            sub: stats.breakdowns ? `${stats.breakdowns} breakdown` : 'No breakdowns',
            warn: stats.breakdowns > 0,
          },
        ].map((k) => (
          <div key={k.label} className="kpi-card">
            <span className="kpi-label">{k.label}</span>
            <div className={`kpi-value ${k.warn ? 'text-[var(--warning)]' : 'text-[var(--text-primary)]'}`}>{k.value}</div>
            <div className="kpi-sub">{k.sub}</div>
          </div>
        ))}
      </section>

      {followUp.length > 0 && (
        <section className="dashboard-panel" style={{ borderColor: 'rgba(214,140,0,0.35)' }}>
          <div className="panel-header">
            <div className="panel-title-group">
              <AlertTriangle size={16} strokeWidth={1.5} className="text-[var(--warning)]" />
              <h2 className="panel-title">Needs follow-up: did not scan off ({followUp.length})</h2>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {followUp.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={studentLink(r.studentId, date)}
                className="text-left px-3 py-2 rounded-lg bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)] hover:border-[rgba(214,140,0,0.5)] text-xs"
              >
                <span className="font-medium text-[var(--text-primary)]">{r.studentName}</span>
                <span className="block text-[var(--text-muted)]">
                  {r.busId} · dropped at trip end {r.alightStopName ? `(${r.alightStopName})` : ''}{' '}
                  {formatClock(r.alightedAt)}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {busIds.length === 0 ? (
        <section className="dashboard-panel">
          <div className="py-10 text-center text-sm text-[var(--text-muted)]">
            No trips on {formatLongDate(date)}
            {busFilter === 'all' ? '' : ` for ${busFilter}`}.
          </div>
        </section>
      ) : (
        busIds.map((busId) => (
          <section key={busId} className="dashboard-panel">
            <div className="panel-header">
              <h2 className="panel-title">
                <span className="font-mono">{busId}</span>
                <span className="text-[var(--text-muted)] text-[13px] ml-2">
                  {buses.find((b) => b.busId === busId)?.routeName ?? ''}
                </span>
              </h2>
            </div>
            <div className="space-y-4">
              {dayTrips
                .filter((t) => t.busId === busId)
                .map((t) => {
                  const tripRides = ridesByTrip.get(t.id) ?? [];
                  return (
                    <div key={t.id} className="rounded-xl bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)] p-4 space-y-3">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <div className="text-sm text-[var(--text-primary)] font-medium">
                          Trip {tripNumber(t)} · {t.tripDirection === 'to_home' ? 'To home' : 'To campus'}
                          <span className="ml-3 font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                            {formatClock(t.startedAt)} – {t.endedAt ? formatClock(t.endedAt) : 'In progress'} ·{' '}
                            {(t.distanceKm ?? 0).toFixed(2)} km · Driver {t.driverId}
                          </span>
                          {t.endReason === 'breakdown' && (
                            <span className="ml-2 status-tag status-tag-sos">Breakdown</span>
                          )}
                        </div>
                        <button type="button" className="btn-secondary h-8 px-3 text-xs" onClick={() => setOpenTripId(t.id)}>
                          <MapIcon size={14} strokeWidth={1.5} />
                          <span>Route map &amp; details</span>
                        </button>
                      </div>
                      {tripRides.length > 0 ? (
                        <div className="table-responsive">
                          <table className="ledger-table">
                            <thead>
                              <tr>
                                <th>Passenger</th>
                                <th>Got on</th>
                                <th>Got off</th>
                              </tr>
                            </thead>
                            <tbody>
                              {tripRides.map((r) => (
                                <tr key={r.id}>
                                  <td>
                                    <button
                                      type="button"
                                      onClick={studentLink(r.studentId, date)}
                                      className="font-medium text-[var(--text-primary)] hover:underline"
                                      title="Open ride history"
                                    >
                                      {r.studentName}
                                    </button>
                                    <span className="ml-2 font-mono text-xs text-[var(--text-muted)]">{r.studentId}</span>
                                    <RideBadges ride={r} />
                                  </td>
                                  <GotOnCell ride={r} />
                                  <GotOffCell ride={r} />
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <div className="text-xs text-[var(--text-muted)]">No passengers rode this trip.</div>
                      )}
                    </div>
                  );
                })}
            </div>
          </section>
        ))
      )}

      {openTrip && (
        <TripDetailModal
          trip={openTrip}
          tripLabel={`Trip ${tripNumber(openTrip)}`}
          bus={buses.find((b) => b.busId === openTrip.busId)}
          logs={attendanceLogs.filter((l) => l.tripId === openTrip.id)}
          users={users}
          onClose={() => setOpenTripId(null)}
        />
      )}
    </div>
  );
};

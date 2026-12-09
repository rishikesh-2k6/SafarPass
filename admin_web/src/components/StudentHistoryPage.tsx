import { useMemo, useState, type FC } from 'react';
import type { Schema } from '../../amplify/data/resource';
import { ArrowLeft, ChevronLeft, ChevronRight, Trash2 } from 'lucide-react';
import { toLocalDateKey, parseStopJson } from '../utils/routeUtils';
import { navigate, shiftMonth } from '../utils/hashRoute';
import { GotOnCell, GotOffCell, RideBadges } from './RideCells';

type TripType = Schema['Trip']['type'];
type RideType = Schema['AttendanceLog']['type'];
type UserProfileType = Schema['UserProfile']['type'];

interface StudentHistoryPageProps {
  loginId: string;
  month: string;
  trips: TripType[];
  attendanceLogs: RideType[];
  users: UserProfileType[];
  /** Deletes every ride record for this passenger; resolves to the number deleted. */
  onDeleteHistory: (loginId: string) => Promise<number>;
}

function formatMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString([], { month: 'long', year: 'numeric' });
}

function formatDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

/** One passenger's rides for a month: buses, where they got on and off, and missed scan-offs. */
export const StudentHistoryPage: FC<StudentHistoryPageProps> = ({
  loginId,
  month,
  trips,
  attendanceLogs,
  users,
  onDeleteHistory,
}) => {
  const [isDeleting, setIsDeleting] = useState(false);
  const allRides = attendanceLogs.filter((r) => r.studentId === loginId).length;
  const handleDelete = async () => {
    if (
      !window.confirm(
        `Permanently delete all ${allRides} ride records for ${loginId}? ` +
          'This removes their boarding and drop-off history for every month and cannot be undone. ' +
          'Their account is kept.',
      )
    ) {
      return;
    }
    setIsDeleting(true);
    try {
      const deleted = await onDeleteHistory(loginId);
      window.alert(`Deleted ${deleted} ride records.`);
    } catch (err) {
      console.error('Delete ride history failed:', err);
      window.alert('Could not delete all ride records. Please retry.');
    } finally {
      setIsDeleting(false);
    }
  };
  const profile = users.find((u) => u.loginId === loginId && u.role === 'student');
  const tripById = useMemo(() => new Map(trips.map((t) => [t.id, t])), [trips]);
  const rides = useMemo(
    () =>
      attendanceLogs
        .filter((r) => r.studentId === loginId && toLocalDateKey(r.scannedAt).startsWith(month))
        .sort((a, b) => (b.scannedAt ?? '').localeCompare(a.scannedAt ?? '')),
    [attendanceLogs, loginId, month],
  );
  const byDay = useMemo(() => {
    const map = new Map<string, RideType[]>();
    for (const r of rides) {
      const key = toLocalDateKey(r.scannedAt);
      map.set(key, [...(map.get(key) ?? []), r]);
    }
    return [...map.entries()];
  }, [rides]);

  const name = profile?.fullName ?? rides[0]?.studentName ?? loginId;
  const stats = [
    { label: 'Rides', value: rides.length },
    { label: 'Days travelled', value: byDay.length },
    { label: 'Guest rides', value: rides.filter((r) => r.isGuest).length },
    {
      label: 'Missed scan-offs',
      value: rides.filter((r) => r.alightMethod === 'missed_scan').length,
      warn: true,
    },
  ];

  return (
    <div className="space-y-5">
      <header className="page-header flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <button type="button" className="btn-secondary h-9 px-3 text-xs" onClick={() => window.history.back()}>
            <ArrowLeft size={15} strokeWidth={1.5} />
            <span>Back</span>
          </button>
          <div>
            <h1 className="page-title">{name}</h1>
            <p className="page-subtitle">
              <span className="font-mono">{loginId}</span>
              {profile?.assignedBusId ? ` · usual bus ${profile.assignedBusId}` : ''}
              {profile?.pickupStopJson || profile?.dropStopJson
                ? ` · ${parseStopJson(profile.pickupStopJson)?.name ?? '—'} → ${parseStopJson(profile.dropStopJson)?.name ?? '—'}`
                : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="btn-secondary h-9 w-9 justify-center"
            title="Previous month"
            onClick={() => navigate({ page: 'student', loginId, month: shiftMonth(month, -1) })}
          >
            <ChevronLeft size={16} strokeWidth={1.5} />
          </button>
          <span className="text-sm font-medium text-[var(--text-primary)] min-w-[130px] text-center">{formatMonth(month)}</span>
          <button
            type="button"
            className="btn-secondary h-9 w-9 justify-center"
            title="Next month"
            onClick={() => navigate({ page: 'student', loginId, month: shiftMonth(month, 1) })}
          >
            <ChevronRight size={16} strokeWidth={1.5} />
          </button>
        </div>
      </header>

      <div className="flex items-center justify-between flex-wrap gap-2 text-xs text-[var(--text-muted)]">
        <span>Exact locations and driven routes older than 6 months are removed automatically.</span>
        <button
          type="button"
          className="btn-danger-outline"
          disabled={isDeleting || allRides === 0}
          onClick={handleDelete}
        >
          <Trash2 size={14} strokeWidth={1.5} />
          <span>{isDeleting ? 'Deleting' : 'Delete ride history'}</span>
        </button>
      </div>

      <section className="kpi-grid">
        {stats.map((k) => (
          <div key={k.label} className="kpi-card">
            <span className="kpi-label">{k.label}</span>
            <div className={`kpi-value ${k.warn && k.value > 0 ? 'text-[var(--warning)]' : 'text-[var(--text-primary)]'}`}>{k.value}</div>
          </div>
        ))}
      </section>

      <section className="dashboard-panel">
        {byDay.length === 0 ? (
          <div className="py-10 text-center text-sm text-[var(--text-muted)]">No rides in {formatMonth(month)}.</div>
        ) : (
          <div className="table-responsive">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Day</th>
                  <th>Bus &amp; trip</th>
                  <th>Got on</th>
                  <th>Got off</th>
                </tr>
              </thead>
              <tbody>
                {byDay.flatMap(([day, dayRides]) =>
                  dayRides.map((r, i) => {
                    const trip = tripById.get(r.tripId);
                    return (
                      <tr key={r.id}>
                        <td className="text-xs text-[var(--text-secondary)] whitespace-nowrap">
                          {i === 0 && (
                            <button
                              type="button"
                              className="hover:underline"
                              title="Open this day's report"
                              onClick={() => navigate({ page: 'day', date: day })}
                            >
                              {formatDay(day)}
                            </button>
                          )}
                        </td>
                        <td className="text-xs">
                          <span className="bus-pill">{r.busId}</span>
                          <span className="ml-2 text-[var(--text-secondary)]">
                            {trip?.tripDirection === 'to_home' ? 'To home' : 'To campus'}
                          </span>
                          <RideBadges ride={r} />
                        </td>
                        <GotOnCell ride={r} />
                        <GotOffCell ride={r} />
                      </tr>
                    );
                  }),
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};

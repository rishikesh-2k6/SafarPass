import { useState, useMemo, type FC } from 'react';
import type { Schema } from '../../amplify/data/resource';
import { toLocalDateKey, formatAlightMethod } from '../utils/routeUtils';
import { TripDetailModal } from './TripDetailModal';
import { navigate } from '../utils/hashRoute';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Users,
  Search,
  Download,
  Clock,
  Route,
} from 'lucide-react';

type TripType = Schema['Trip']['type'];
type AttendanceLogType = Schema['AttendanceLog']['type'];
type BusType = Schema['Bus']['type'];
type UserProfileType = Schema['UserProfile']['type'];

interface OperationsCalendarPanelProps {
  trips: TripType[];
  attendanceLogs: AttendanceLogType[];
  buses: BusType[];
  users: UserProfileType[];
  selectedBusFilter: string;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onExportCsv: () => void;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const OperationsCalendarPanel: FC<OperationsCalendarPanelProps> = ({
  trips,
  attendanceLogs,
  buses,
  users,
  selectedBusFilter,
  searchQuery,
  onSearchChange,
  onExportCsv,
}) => {
  const [viewMode, setViewMode] = useState<'calendar' | 'live'>('calendar');
  const [monthCursor, setMonthCursor] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [selectedDateKey, setSelectedDateKey] = useState<string>(() => toLocalDateKey());
  const [openTripId, setOpenTripId] = useState<string | null>(null);

  const filteredTripsAll = useMemo(() => {
    if (selectedBusFilter === 'all') return trips;
    return trips.filter((t) => t.busId === selectedBusFilter);
  }, [trips, selectedBusFilter]);

  const tripDatesSet = useMemo(() => {
    const s = new Set<string>();
    filteredTripsAll.forEach((t) => {
      const k = toLocalDateKey(t.startedAt ?? t.endedAt);
      if (k) s.add(k);
    });
    return s;
  }, [filteredTripsAll]);

  const calendarDays = useMemo(() => {
    const year = monthCursor.getFullYear();
    const month = monthCursor.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: Array<{ day: number | null; dateKey: string | null }> = [];
    for (let i = 0; i < firstWeekday; i += 1) {
      cells.push({ day: null, dateKey: null });
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      const key = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      cells.push({ day: d, dateKey: key });
    }
    return cells;
  }, [monthCursor]);

  const tripsOnDate = useMemo(
    () =>
      filteredTripsAll
        .filter((t) => toLocalDateKey(t.startedAt ?? t.endedAt) === selectedDateKey)
        .sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? '')),
    [filteredTripsAll, selectedDateKey],
  );

  const logsOnDate = useMemo(() => {
    const tripIds = new Set(tripsOnDate.map((t) => t.id));
    return attendanceLogs.filter((l) => {
      if (selectedBusFilter !== 'all' && l.busId !== selectedBusFilter) return false;
      return tripIds.has(l.tripId) || toLocalDateKey(l.scannedAt) === selectedDateKey;
    });
  }, [attendanceLogs, tripsOnDate, selectedBusFilter, selectedDateKey]);

  const filteredLiveLogs = useMemo(() => {
    const scoped =
      selectedBusFilter === 'all'
        ? attendanceLogs
        : attendanceLogs.filter((l) => l.busId === selectedBusFilter);
    const q = searchQuery.trim().toLowerCase();
    if (!q) return scoped;
    return scoped.filter(
      (log) =>
        (log.studentName && log.studentName.toLowerCase().includes(q)) ||
        (log.studentId && log.studentId.toLowerCase().includes(q)) ||
        (log.busId && log.busId.toLowerCase().includes(q)),
    );
  }, [attendanceLogs, selectedBusFilter, searchQuery]);

  // Looked up from the live list so an open trip keeps updating
  const openTrip = openTripId ? trips.find((t) => t.id === openTripId) : undefined;

  const shiftMonth = (delta: number) => {
    setMonthCursor(
      (prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1),
    );
  };

  const todayKey = toLocalDateKey();
  const jumpToToday = () => {
    const now = new Date();
    setMonthCursor(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelectedDateKey(toLocalDateKey());
  };

  return (
    <section className="dashboard-panel">
      <div className="panel-header">
        <div className="panel-title-group">
          {viewMode === 'calendar' ? (
            <Calendar size={16} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
          ) : (
            <Users size={16} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
          )}
          <h2 className="panel-title">
            {viewMode === 'calendar' ? 'Trip calendar and summary' : 'Live attendance ledger'}
          </h2>
        </div>

        <div className="segmented-control">
          <button
            type="button"
            className={`segmented-btn ${viewMode === 'calendar' ? 'active' : ''}`}
            onClick={() => setViewMode('calendar')}
          >
            Calendar
          </button>
          <button
            type="button"
            className={`segmented-btn ${viewMode === 'live' ? 'active' : ''}`}
            onClick={() => setViewMode('live')}
          >
            Live attendance
          </button>
        </div>
      </div>

      {viewMode === 'calendar' ? (
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)]">
            <div className="flex items-center justify-between mb-3 gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => shiftMonth(-1)}
                  className="w-8 h-8 rounded-lg bg-[var(--bg-raised)] border border-[rgba(27,35,48,0.08)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center"
                  title="Previous month"
                >
                  <ChevronLeft size={16} strokeWidth={1.5} />
                </button>
                <span className="text-sm font-medium text-[var(--text-primary)] min-w-[136px] text-center">
                  {MONTH_NAMES[monthCursor.getMonth()]} {monthCursor.getFullYear()}
                </span>
                <button
                  type="button"
                  onClick={() => shiftMonth(1)}
                  className="w-8 h-8 rounded-lg bg-[var(--bg-raised)] border border-[rgba(27,35,48,0.08)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center"
                  title="Next month"
                >
                  <ChevronRight size={16} strokeWidth={1.5} />
                </button>
              </div>
              {selectedDateKey !== todayKey && (
                <button
                  type="button"
                  onClick={jumpToToday}
                  className="text-xs font-medium text-[var(--text-primary)] px-2.5 h-7 rounded-md bg-[var(--bg-raised)] border border-[rgba(27,35,48,0.1)] hover:border-[rgba(27,35,48,0.2)]"
                >
                  Today
                </button>
              )}
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-xs text-[var(--text-muted)] mb-1.5">
              <span>Sun</span>
              <span>Mon</span>
              <span>Tue</span>
              <span>Wed</span>
              <span>Thu</span>
              <span>Fri</span>
              <span>Sat</span>
            </div>

            <div className="grid grid-cols-7 gap-1">
              {calendarDays.map((cell, idx) => {
                if (!cell.day || !cell.dateKey) {
                  return <div key={`empty-${idx}`} className="h-8" />;
                }
                const isSelected = cell.dateKey === selectedDateKey;
                const isToday = cell.dateKey === todayKey;
                const hasTrip = tripDatesSet.has(cell.dateKey);
                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    onClick={() => {
                      // Opens the full page for that day; Back returns here
                      setSelectedDateKey(cell.dateKey!);
                      navigate({ page: 'day', date: cell.dateKey! });
                    }}
                    aria-label={`Open report for ${cell.dateKey}`}
                    className={`h-8 rounded-lg text-xs font-medium tabular-nums relative flex items-center justify-center transition-colors ${
                      isSelected
                        ? 'bg-[var(--signal)] text-[var(--on-signal)] font-semibold'
                        : isToday
                        ? 'bg-[var(--bg-raised)] text-[var(--text-primary)] ring-1 ring-[rgba(35,80,194,0.5)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>{cell.day}</span>
                    {hasTrip && (
                      <span
                        className={`w-1.5 h-1.5 rounded-full absolute bottom-1 ${
                          isSelected ? 'bg-[var(--on-signal)]' : 'bg-[var(--signal)]'
                        }`}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)] space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-medium text-[var(--text-primary)] font-mono tabular-nums">
                {selectedDateKey}
                {selectedBusFilter !== 'all' ? ` • ${selectedBusFilter}` : ''}
              </span>
              <div className="flex items-center gap-3 text-xs text-[var(--text-secondary)] font-mono tabular-nums">
                <button
                  type="button"
                  onClick={() => navigate({ page: 'day', date: selectedDateKey })}
                  className="font-sans text-[var(--route)] hover:underline"
                >
                  Open day report
                </button>
                <span>
                  {tripsOnDate.length} {tripsOnDate.length === 1 ? 'trip' : 'trips'}
                </span>
                <span className="text-[var(--text-muted)]">•</span>
                <span>{logsOnDate.length} passengers</span>
              </div>
            </div>

            {tripsOnDate.length > 0 ? (
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {tripsOnDate.map((t, idx) => {
                  const startLabel = t.startedAt
                    ? new Date(t.startedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : '—';
                  const endLabel = t.endedAt
                    ? new Date(t.endedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : t.status === 'active' || t.status === 'sos'
                    ? 'Active'
                    : '—';
                  const tripLogs = logsOnDate.filter((l) => l.tripId === t.id);

                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setOpenTripId(t.id)}
                      title="View trip details"
                      className="w-full text-left p-3 rounded-lg bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.06)] hover:border-[rgba(35,80,194,0.45)] hover:bg-[var(--bg-raised)] transition-colors text-xs flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--text-primary)]">
                          <span className="font-mono">{t.busId}</span> • Trip {idx + 1} (
                          {t.tripDirection === 'to_home' ? 'To home' : 'To campus'})
                          {t.endReason === 'breakdown' && (
                            <span className="ml-2 text-[var(--negative)]">Breakdown</span>
                          )}
                        </span>
                        <span className="font-mono tabular-nums text-[var(--positive)]">
                          {tripLogs.length} boarded
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)] font-mono tabular-nums">
                        <span className="flex items-center gap-1.5">
                          <Clock size={12} strokeWidth={1.5} className="text-[var(--text-muted)]" />
                          {startLabel} – {endLabel}
                        </span>
                        <span className="flex items-center gap-1.5">
                          <Route size={12} strokeWidth={1.5} className="text-[var(--text-muted)]" />
                          {(t.distanceKm ?? 0).toFixed(2)} km
                        </span>
                        <span>Driver {t.driverId}</span>
                      </div>
                      {tripLogs.length > 0 && (
                        <div className="text-xs text-[var(--text-muted)] pt-1.5 border-t border-[rgba(27,35,48,0.06)]">
                          Passengers:{' '}
                          <span className="text-[var(--text-secondary)]">
                            {tripLogs.map((l) => l.studentName || l.studentId).join(', ')}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="py-6 text-center text-xs text-[var(--text-muted)] border border-dashed border-[rgba(27,35,48,0.1)] rounded-lg">
                No bus trips or passenger boarding records on {selectedDateKey}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="ledger-controls">
            <div className="search-box">
              <Search size={15} strokeWidth={1.5} className="search-icon" />
              <input
                type="text"
                placeholder="Search ledger"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                className="search-input"
              />
            </div>
            <button
              type="button"
              className="btn-secondary"
              onClick={onExportCsv}
              title="Download CSV"
            >
              <Download size={15} strokeWidth={1.5} />
              <span>Export CSV</span>
            </button>
          </div>

          <div className="table-responsive">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>Passenger name</th>
                  <th>Login ID</th>
                  <th>Bus ID</th>
                  <th>Got on</th>
                  <th>Got off</th>
                </tr>
              </thead>
              <tbody>
                {filteredLiveLogs.length > 0 ? (
                  filteredLiveLogs.map((log) => (
                    <tr key={log.id}>
                      <td>
                        <span className="font-medium">{log.studentName || 'Passenger'}</span>
                        {log.unpaidOverride && (
                          <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-[rgba(214,140,0,0.14)] text-[var(--warning)]">
                            Grace
                          </span>
                        )}
                        {log.isGuest && (
                          <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-[rgba(35,80,194,0.14)] text-[var(--route)]">
                            Guest
                          </span>
                        )}
                      </td>
                      <td className="text-[var(--text-secondary)] font-mono text-xs">{log.studentId}</td>
                      <td>
                        <span className="bus-pill">{log.busId}</span>
                      </td>
                      <td className="text-[var(--text-secondary)] text-xs">
                        <span className="font-mono">
                          {log.scannedAt
                            ? new Date(log.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                            : 'Just now'}
                        </span>
                        {log.boardStopName && (
                          <span className="block text-[var(--text-muted)]">{log.boardStopName}</span>
                        )}
                      </td>
                      <td className="text-[var(--text-secondary)] text-xs">
                        {log.alightedAt ? (
                          <>
                            <span className="font-mono">
                              {new Date(log.alightedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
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
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-xs text-[var(--text-muted)]">
                      No matching attendance records
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {openTrip && (
        <TripDetailModal
          trip={openTrip}
          tripLabel={`Trip ${tripsOnDate.findIndex((t) => t.id === openTrip.id) + 1 || ''}`.trim()}
          bus={buses.find((b) => b.busId === openTrip.busId)}
          logs={attendanceLogs.filter((l) => l.tripId === openTrip.id)}
          users={users}
          onClose={() => setOpenTripId(null)}
        />
      )}
    </section>
  );
};

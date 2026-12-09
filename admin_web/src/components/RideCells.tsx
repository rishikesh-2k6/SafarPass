import type { FC } from 'react';
import type { Schema } from '../../amplify/data/resource';
import { formatAlightMethod, formatClock } from '../utils/routeUtils';

type RideType = Schema['AttendanceLog']['type'];

/** Time and stop where the passenger got on. */
export const GotOnCell: FC<{ ride: RideType }> = ({ ride }) => (
  <td className="text-[var(--text-secondary)] text-xs">
    <span className="font-mono tabular-nums">{formatClock(ride.scannedAt)}</span>
    <span className="block text-[var(--text-muted)]">
      {ride.boardStopName ?? 'Off-route'}
      {ride.boardMethod === 'driver' ? ' · by driver' : ride.markedByAdmin ? ' · by admin' : ''}
    </span>
  </td>
);

/** Time, stop and how the drop-off was recorded; missed scan-offs stand out. */
export const GotOffCell: FC<{ ride: RideType }> = ({ ride }) => (
  <td className="text-[var(--text-secondary)] text-xs">
    {ride.alightedAt ? (
      <>
        <span className="font-mono tabular-nums">{formatClock(ride.alightedAt)}</span>
        <span
          className={`block ${ride.alightMethod === 'missed_scan' || ride.alightMethod === 'breakdown' ? 'text-[var(--warning)]' : 'text-[var(--text-muted)]'}`}
        >
          {[ride.alightStopName ?? 'Off-route', formatAlightMethod(ride.alightMethod)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </>
    ) : (
      <span className="text-[var(--positive)]">On board</span>
    )}
  </td>
);

/** Guest and grace badges. */
export const RideBadges: FC<{ ride: RideType }> = ({ ride }) => (
  <>
    {ride.isGuest && (
      <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-[rgba(35,80,194,0.14)] text-[var(--route)]">
        Guest{ride.assignedBusId ? ` (usual ${ride.assignedBusId})` : ''}
      </span>
    )}
    {ride.unpaidOverride && (
      <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-[rgba(214,140,0,0.14)] text-[var(--warning)]">
        Grace
      </span>
    )}
  </>
);

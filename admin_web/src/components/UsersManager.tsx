import { useState, useMemo, useRef, useEffect, type FC, type FormEvent } from 'react';
import type { Schema } from '../../amplify/data/resource';
import { generateSecurePin } from '../utils/crypto';
import type { FeeUpsertPayload } from '../utils/feeImport';
import type { RouteStop } from '../utils/routeUtils';
import {
  isUserFeeValid,
  parseStopsJson,
  parseStopJson,
  stopToJson,
} from '../utils/routeUtils';
import { FeeBulkImportModal } from './FeeBulkImportModal';
import { navigate } from '../utils/hashRoute';
import { toLocalDateKey } from '../utils/routeUtils';
import {
  Users,
  UserPlus,
  Search,
  Edit2,
  Trash2,
  CheckCircle,
  X,
  Copy,
  Bus as BusIcon,
  Phone,
  School,
  Shuffle,
  Check,
  AlertCircle,
  Lock,
  Eye,
  EyeOff,
  FileSpreadsheet,
  History,
} from 'lucide-react';

type UserProfileType = Schema['UserProfile']['type'];
type BusType = Schema['Bus']['type'];

interface UsersManagerProps {
  users: UserProfileType[];
  buses: BusType[];
  onAddUser: (user: {
    userId?: string;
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
  }) => Promise<void>;
  onUpdateUser: (user: {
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
  }) => Promise<void>;
  onUnlockUser: (userId: string) => Promise<void>;
  onBulkUpsertFeeUser: (payload: FeeUpsertPayload) => Promise<void>;
  onToggleFeePaid: (userId: string, currentStatus: boolean) => Promise<void>;
  onDeleteUser: (userId: string) => Promise<void>;
  onBulkDeleteUsers: (userIds: string[]) => Promise<void>;
}

interface StopPickersProps {
  busStops: RouteStop[];
  busId: string;
  pickup: string;
  drop: string;
  onPickupChange: (value: string) => void;
  onDropChange: (value: string) => void;
}

const StopPickers: FC<StopPickersProps> = ({
  busStops,
  busId,
  pickup,
  drop,
  onPickupChange,
  onDropChange,
}) => {
  if (busStops.length < 2) {
    return (
      <div className="text-[12px] text-[var(--text-muted)] p-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)]">
        {busId} has no route stops yet. Add stops in Fleet &amp; routes to set this
        passenger&apos;s boarding and drop-off stops.
      </div>
    );
  }

  const options = busStops.map((s, idx) => ({
    value: stopToJson(s),
    label: `${idx + 1}. ${s.name}`,
  }));

  const renderSelect = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    otherValue: string,
  ) => {
    // A saved stop that was later removed from the route stays visible until changed
    const saved = value && !options.some((o) => o.value === value) ? parseStopJson(value) : null;
    return (
      <div className="form-group">
        <label>{label}</label>
        <select value={value} onChange={(e) => onChange(e.target.value)} className="modal-select" required>
          <option value="">Select stop</option>
          {saved && <option value={value}>{saved.name} (no longer on route)</option>}
          {options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.value === otherValue}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    );
  };

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {renderSelect('Boarding stop', pickup, onPickupChange, drop)}
        {renderSelect('Drop-off stop', drop, onDropChange, pickup)}
      </div>
      <span className="text-[12px] text-[var(--text-muted)]">
        Stops follow the route to campus; return trips use them in reverse.
      </span>
    </div>
  );
};

export const UsersManager: FC<UsersManagerProps> = ({
  users,
  buses,
  onAddUser,
  onUpdateUser,
  onUnlockUser,
  onBulkUpsertFeeUser,
  onToggleFeePaid,
  onDeleteUser,
  onBulkDeleteUsers,
}) => {
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'driver' | 'parent'>('all');
  const [busFilter, setBusFilter] = useState<string>('all');
  const [feeFilter, setFeeFilter] = useState<'all' | 'valid' | 'unpaid_or_expired'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isFeeImportOpen, setIsFeeImportOpen] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<UserProfileType | null>(null);

  // Form states
  const [formRole, setFormRole] = useState<'student' | 'driver' | 'parent'>('student');
  const [formFullName, setFormFullName] = useState('');
  const [formLoginId, setFormLoginId] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formPin, setFormPin] = useState('');
  const [formAssignedBusId, setFormAssignedBusId] = useState('');
  const [formParentOfStudentId, setFormParentOfStudentId] = useState('');
  // Canonical stop JSON (stopToJson) or '' when not chosen
  const [formPickupStop, setFormPickupStop] = useState('');
  const [formDropStop, setFormDropStop] = useState('');
  const [formFeePaid, setFormFeePaid] = useState(true);
  const [formFeeReceiptId, setFormFeeReceiptId] = useState('');
  const [formFeeValidUntil, setFormFeeValidUntil] = useState('');
  const [showPin, setShowPin] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [issuedCredential, setIssuedCredential] = useState<{
    fullName: string;
    loginId: string;
    pin: string;
    role: string;
  } | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => {
      window.clearInterval(id);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 3000);
  };

  // Open Add Modal
  const handleOpenAddModal = (defaultRole: 'student' | 'driver' | 'parent' = 'student') => {
    setEditingUser(null);
    setFormRole(defaultRole);
    setFormFullName('');
    setFormLoginId('');
    setFormPhone('');
    setFormPin('');
    setFormAssignedBusId(buses[0]?.busId || '');
    setFormParentOfStudentId('');
    setFormPickupStop('');
    setFormDropStop('');
    setFormFeePaid(true);
    setFormFeeReceiptId('');
    setFormFeeValidUntil('');
    setShowPin(false);

    setIsModalOpen(true);
  };

  // Open Edit Modal (existing PIN is hashed & cannot be read back; blank preserves existing)
  const handleOpenEditModal = (user: UserProfileType) => {
    setEditingUser(user);
    setFormRole((user.role as 'student' | 'driver' | 'parent') || 'student');
    setFormFullName(user.fullName);
    setFormLoginId(user.loginId);
    setFormPhone(user.phone || '');
    setFormPin('');
    setFormAssignedBusId(user.assignedBusId || '');
    setFormParentOfStudentId(user.parentOfStudentId || '');
    const savedPickup = parseStopJson(user.pickupStopJson);
    const savedDrop = parseStopJson(user.dropStopJson);
    setFormPickupStop(savedPickup ? stopToJson(savedPickup) : '');
    setFormDropStop(savedDrop ? stopToJson(savedDrop) : '');
    setFormFeePaid(user.feePaid ?? true);
    setFormFeeReceiptId(user.feeReceiptId || '');
    setFormFeeValidUntil(user.feeValidUntil ? user.feeValidUntil.slice(0, 10) : '');
    setShowPin(false);
    setIsModalOpen(true);
  };

  const handleRoleChange = (role: 'student' | 'driver' | 'parent') => {
    setFormRole(role);
  };

  // Stops on the selected bus, in route order (Source → Campus)
  const formBusStops = useMemo(
    () => parseStopsJson(buses.find((b) => b.busId === formAssignedBusId)?.stopsJson),
    [buses, formAssignedBusId],
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanName = formFullName.trim();
    const cleanLoginId = formLoginId.trim();
    const cleanPhone = formPhone.replace(/\D/g, '').trim();
    let cleanPin = formPin.trim();

    if (!cleanName || !cleanLoginId) return;

    // Default to first 6 digits of phone when creating a user with blank PIN
    if (!editingUser && !cleanPin && cleanPhone.length >= 6) {
      cleanPin = cleanPhone.slice(0, 6);
    }

    if (!editingUser && !/^\d{4,6}$/.test(cleanPin)) {
      alert('Enter a 4–6 digit PIN or a 6+ digit phone number (first 6 digits used as initial PIN).');
      return;
    }
    if (editingUser && cleanPin.length > 0 && !/^\d{4,6}$/.test(cleanPin)) {
      alert('New PIN must be 4 to 6 numeric digits (or leave blank to keep current PIN).');
      return;
    }

    const duplicate = users.find(
      (u) =>
        u.loginId.toLowerCase() === cleanLoginId.toLowerCase() &&
        u.userId !== editingUser?.userId,
    );
    if (duplicate) {
      alert(`Login ID "${cleanLoginId}" is already assigned to ${duplicate.fullName}.`);
      return;
    }

    if (formRole !== 'parent' && !formAssignedBusId.trim()) {
      alert('Assign a bus before saving a driver or passenger.');
      return;
    }

    if (formRole === 'student' && formBusStops.length >= 2) {
      if (!formPickupStop || !formDropStop) {
        alert('Choose the boarding stop and drop-off stop for this passenger.');
        return;
      }
      if (formPickupStop === formDropStop) {
        alert('The boarding stop and drop-off stop must be different.');
        return;
      }
    }
    const stopFields = {
      pickupStopJson: formRole === 'student' ? formPickupStop || null : null,
      dropStopJson: formRole === 'student' ? formDropStop || null : null,
    };

    const resolvedValidUntil =
      formRole === 'student' && formFeeValidUntil.trim()
        ? new Date(`${formFeeValidUntil.trim()}T23:59:59Z`).toISOString()
        : null;

    try {
      setIsSubmitting(true);
      if (editingUser) {
        await onUpdateUser({
          userId: editingUser.userId,
          loginId: cleanLoginId,
          pin: cleanPin || undefined,
          fullName: cleanName,
          role: formRole,
          phone: cleanPhone || undefined,
          assignedBusId: formAssignedBusId || undefined,
          parentOfStudentId:
            formRole === 'parent' ? formParentOfStudentId.trim() || undefined : undefined,
          ...stopFields,
          feePaid: formRole === 'student' ? formFeePaid : true,
          feeReceiptId: formRole === 'student' ? formFeeReceiptId.trim() || undefined : undefined,
          feeValidUntil: resolvedValidUntil,
        });
        if (cleanPin) {
          setIssuedCredential({
            fullName: cleanName,
            loginId: cleanLoginId,
            pin: cleanPin,
            role: formRole,
          });
        }
        showToast(`User ${cleanName} updated successfully`);
      } else {
        await onAddUser({
          loginId: cleanLoginId,
          pin: cleanPin,
          fullName: cleanName,
          role: formRole,
          phone: cleanPhone || undefined,
          assignedBusId: formAssignedBusId || undefined,
          parentOfStudentId:
            formRole === 'parent' ? formParentOfStudentId.trim() || undefined : undefined,
          ...stopFields,
          feePaid: formRole === 'student' ? formFeePaid : true,
          feeReceiptId: formRole === 'student' ? formFeeReceiptId.trim() || undefined : undefined,
          feeValidUntil: resolvedValidUntil,
        });
        setIssuedCredential({
          fullName: cleanName,
          loginId: cleanLoginId,
          pin: cleanPin,
          role: formRole,
        });
        showToast(`${cleanName} registered as ${formRole}`);
      }
      setIsModalOpen(false);
    } catch (err) {
      console.error('Error saving user:', err);
      alert('Failed to save user. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (user: UserProfileType) => {
    if (
      !window.confirm(
        `Are you sure you want to delete ${user.fullName} (${user.loginId})? This cannot be undone.`
      )
    ) {
      return;
    }
    try {
      await onDeleteUser(user.userId);
      showToast(`User ${user.fullName} deleted`);
    } catch (err) {
      console.error('Failed to delete user:', err);
      alert('Failed to delete user.');
    }
  };

  const handleUnlockUser = async (user: UserProfileType) => {
    try {
      await onUnlockUser(user.userId);
      showToast(`Unlocked login access for ${user.fullName}`);
    } catch (err) {
      console.error('Failed to unlock user:', err);
      alert('Could not unlock user.');
    }
  };

  const handleCopyLoginId = (user: UserProfileType) => {
    navigator.clipboard.writeText(user.loginId);
    setCopiedId(user.userId);
    showToast(`Copied Login ID "${user.loginId}"`);
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Student list for parent dropdown
  const studentUsers = useMemo(
    () => users.filter((u) => u.role === 'student'),
    [users]
  );

  // Filtered users
  const filteredUsers = useMemo(() => {
    let result = users;
    if (roleFilter !== 'all') {
      result = result.filter((u) => u.role === roleFilter);
    }
    if (busFilter !== 'all') {
      result = result.filter((u) => (u.assignedBusId || '') === busFilter);
    }
    if (feeFilter === 'valid') {
      result = result.filter((u) => u.role === 'student' && isUserFeeValid(u));
    } else if (feeFilter === 'unpaid_or_expired') {
      result = result.filter((u) => u.role === 'student' && !isUserFeeValid(u));
    }
    const q = searchQuery.toLowerCase().trim();
    if (q) {
      result = result.filter(
        (u) =>
          u.fullName.toLowerCase().includes(q) ||
          u.loginId.toLowerCase().includes(q) ||
          (u.phone && u.phone.toLowerCase().includes(q)) ||
          (u.assignedBusId && u.assignedBusId.toLowerCase().includes(q))
      );
    }
    return result;
  }, [users, roleFilter, busFilter, feeFilter, searchQuery]);

  const toggleSelectedUser = (userId: string) => {
    setSelectedIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId],
    );
  };

  const allFilteredSelected =
    filteredUsers.length > 0 &&
    filteredUsers.every((u) => selectedIds.includes(u.userId));

  const toggleSelectAllFiltered = () => {
    if (allFilteredSelected) {
      const filteredSet = new Set(filteredUsers.map((u) => u.userId));
      setSelectedIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    } else {
      const nextSet = new Set(selectedIds);
      filteredUsers.forEach((u) => nextSet.add(u.userId));
      setSelectedIds(Array.from(nextSet));
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    if (
      !window.confirm(
        `Delete ${selectedIds.length} selected user records permanently? Unselected records remain untouched.`,
      )
    ) {
      return;
    }
    try {
      await onBulkDeleteUsers(selectedIds);
      showToast(`Deleted ${selectedIds.length} selected user records.`);
      setSelectedIds([]);
    } catch (err) {
      console.error('Bulk delete error:', err);
      alert('Failed while deleting selected users.');
    }
  };

  const counts = useMemo(
    () => ({
      all: users.length,
      student: users.filter((u) => u.role === 'student').length,
      driver: users.filter((u) => u.role === 'driver').length,
      parent: users.filter((u) => u.role === 'parent').length,
    }),
    [users]
  );

  return (
    <div className="manager-view">
      {toastMessage && (
        <div className="floating-toast">
          <CheckCircle size={16} strokeWidth={1.5} className="text-[var(--positive)]" />
          <span>{toastMessage}</span>
        </div>
      )}

      {issuedCredential && (
        <div className="p-3.5 rounded-[12px] bg-[var(--positive)]/10 border border-[var(--positive)]/25 flex items-center justify-between gap-4 flex-wrap">
          <div className="text-[13px] text-[var(--text-primary)]">
            <strong className="font-medium text-[var(--positive)] block mb-0.5">
              One-time credentials for {issuedCredential.fullName} ({issuedCredential.role})
            </strong>
            Login ID: <code className="bg-[var(--bg-card)] font-mono px-1.5 py-0.5 rounded border border-[rgba(27,35,48,0.08)]">{issuedCredential.loginId}</code>{' '}
            <span className="mx-1 text-[var(--text-muted)]">·</span>
            PIN: <code className="bg-[var(--bg-card)] font-mono px-1.5 py-0.5 rounded border border-[rgba(27,35,48,0.08)]">{issuedCredential.pin}</code>{' '}
            <span className="text-[12px] text-[var(--text-muted)]">(stored hashed — share now and dismiss)</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="btn-secondary h-[32px] text-[12px] px-2.5"
              onClick={() => {
                navigator.clipboard.writeText(
                  `Login ID: ${issuedCredential.loginId}\nPIN: ${issuedCredential.pin}\nRole: ${issuedCredential.role}`,
                );
                showToast('One-time credentials copied');
              }}
            >
              <Copy size={13} strokeWidth={1.5} />
              <span>Copy</span>
            </button>
            <button
              type="button"
              className="modal-close-btn"
              onClick={() => setIssuedCredential(null)}
              title="Dismiss"
            >
              <X size={15} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      )}

      <div className="manager-header-strip">
        <div>
          <h2 className="text-[18px] font-medium text-[var(--text-primary)] tracking-[-0.01em]">
            Passengers &amp; staff directory
          </h2>
          <p className="text-[13px] text-[var(--text-muted)] mt-0.5 tabular-nums">
            {users.length} registered profiles
          </p>
        </div>

        <div className="manager-actions-row">
          <div className="search-box">
            <Search size={14} strokeWidth={1.5} className="search-icon" />
            <input
              type="text"
              placeholder="Search name, login ID, or bus"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="search-input"
            />
          </div>

          <button
            type="button"
            className="btn-secondary h-[36px] text-[13px]"
            onClick={() => setIsFeeImportOpen(true)}
            title="Upload .csv or .xlsx to update fees, extend validity dates, and register new passengers"
          >
            <FileSpreadsheet size={15} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
            <span>Import CSV / Excel</span>
          </button>

          <button
            type="button"
            className="btn-primary h-[36px]"
            onClick={() => handleOpenAddModal('student')}
          >
            <UserPlus size={15} strokeWidth={1.5} />
            <span>Add user</span>
          </button>
        </div>
      </div>

      <div className="role-filter-row">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="segmented-control">
            <button
              type="button"
              className={`segmented-btn ${roleFilter === 'all' ? 'active' : ''}`}
              onClick={() => setRoleFilter('all')}
            >
              All <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums ml-1">{counts.all}</span>
            </button>
            <button
              type="button"
              className={`segmented-btn ${roleFilter === 'student' ? 'active' : ''}`}
              onClick={() => setRoleFilter('student')}
            >
              Passengers <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums ml-1">{counts.student}</span>
            </button>
            <button
              type="button"
              className={`segmented-btn ${roleFilter === 'driver' ? 'active' : ''}`}
              onClick={() => setRoleFilter('driver')}
            >
              Drivers <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums ml-1">{counts.driver}</span>
            </button>
            <button
              type="button"
              className={`segmented-btn ${roleFilter === 'parent' ? 'active' : ''}`}
              onClick={() => setRoleFilter('parent')}
            >
              Parents <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums ml-1">{counts.parent}</span>
            </button>
          </div>

          <select
            value={busFilter}
            onChange={(e) => setBusFilter(e.target.value)}
            className="filter-select"
            title="Filter by assigned bus"
          >
            <option value="all">All buses</option>
            {buses.map((b) => (
              <option key={b.busId} value={b.busId}>
                {b.busId}
              </option>
            ))}
          </select>

          <select
            value={feeFilter}
            onChange={(e) =>
              setFeeFilter(e.target.value as 'all' | 'valid' | 'unpaid_or_expired')
            }
            className="filter-select"
            title="Filter by fee validity status"
          >
            <option value="all">All fee statuses</option>
            <option value="valid">Paid &amp; valid</option>
            <option value="unpaid_or_expired">Pending / expired</option>
          </select>
        </div>

        {selectedIds.length > 0 && (
          <button
            type="button"
            onClick={handleBulkDelete}
            className="btn-danger-outline h-[32px] text-[12px] px-3 tabular-nums"
          >
            <Trash2 size={14} strokeWidth={1.5} />
            <span>Delete selected ({selectedIds.length})</span>
          </button>
        )}
      </div>

      {filteredUsers.length > 0 ? (
        <div className="table-responsive">
          <table className="ledger-table users-table">
            <thead>
              <tr>
                <th style={{ width: '36px' }}>
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAllFiltered}
                    title="Select all visible rows"
                  />
                </th>
                <th>Full name</th>
                <th>Role</th>
                <th>Login ID</th>
                <th>Assigned bus</th>
                <th>Fee / relation</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((user) => {
                const isStudent = user.role === 'student';
                const isParent = user.role === 'parent';
                const isDriver = user.role === 'driver';
                const isLocked =
                  !!user.lockedUntil && Date.parse(user.lockedUntil) > nowMs;
                const feeValid = isUserFeeValid(user);
                const isSelected = selectedIds.includes(user.userId);

                return (
                  <tr key={user.userId} className={isSelected ? 'row-selected' : ''}>
                    <td>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectedUser(user.userId)}
                      />
                    </td>
                    <td>
                      <div className="flex items-center gap-2.5">
                        <div className="avatar-circle">
                          {user.fullName.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div className="font-medium text-[var(--text-primary)]">{user.fullName}</div>
                          <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
                            {isParent && user.parentOfStudentId
                              ? `Parent of ${user.parentOfStudentId}`
                              : isDriver
                              ? 'Authorized driver'
                              : isStudent
                              ? user.phone
                                ? `Phone ${user.phone}`
                                : 'Registered passenger'
                              : 'Campus user'}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="role-badge">
                          {isStudent ? 'Passenger' : isDriver ? 'Driver' : 'Parent'}
                        </span>
                        {isLocked && (
                          <button
                            type="button"
                            onClick={() => handleUnlockUser(user)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--negative)] bg-[var(--negative)]/12 border border-[var(--negative)]/25 px-2 py-0.5 rounded-[6px] hover:bg-[var(--negative)]/20"
                            title="Account temporarily locked — click to unlock"
                          >
                            <Lock size={11} strokeWidth={1.5} />
                            <span>Locked · Unlock</span>
                          </button>
                        )}
                      </div>
                    </td>

                    <td>
                      <div className="flex items-center gap-1.5">
                        <code className="text-[var(--text-primary)] font-mono text-[12px] bg-[var(--bg-subtle)] px-2 py-1 rounded-[6px] border border-[rgba(27,35,48,0.08)]">
                          {user.loginId}
                        </code>
                        <button
                          type="button"
                          className="secret-icon-btn"
                          onClick={() => handleCopyLoginId(user)}
                          title="Copy login ID"
                        >
                          {copiedId === user.userId ? (
                            <Check size={13} strokeWidth={1.5} className="text-[var(--positive)]" />
                          ) : (
                            <Copy size={13} strokeWidth={1.5} />
                          )}
                        </button>
                      </div>
                    </td>

                    <td>
                      {user.assignedBusId ? (
                        <div className="flex flex-col items-start gap-1">
                          <span className="bus-pill">{user.assignedBusId}</span>
                          {isStudent && (user.pickupStopJson || user.dropStopJson) && (
                            <span className="text-[12px] text-[var(--text-muted)]">
                              {parseStopJson(user.pickupStopJson)?.name ?? '—'} →{' '}
                              {parseStopJson(user.dropStopJson)?.name ?? '—'}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[12px] text-[var(--text-muted)]">Unassigned</span>
                      )}
                    </td>

                    <td>
                      {isStudent ? (
                        <div className="flex flex-col items-start gap-1">
                          <button
                            type="button"
                            className={`fee-status-btn ${
                              feeValid ? 'fee-paid' : 'fee-unpaid'
                            }`}
                            onClick={() => onToggleFeePaid(user.userId, user.feePaid ?? true)}
                            title="Click to toggle fee status"
                          >
                            {feeValid ? (
                              <>
                                <CheckCircle size={12} strokeWidth={1.5} />
                                <span>Paid</span>
                              </>
                            ) : (
                              <>
                                <AlertCircle size={12} strokeWidth={1.5} />
                                <span>{user.feePaid === false ? 'Unpaid' : 'Expired'}</span>
                              </>
                            )}
                          </button>
                          {(user.feeValidUntil || user.feeReceiptId) && (
                            <span className="text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
                              {user.feeValidUntil ? `Till ${user.feeValidUntil.slice(0, 10)}` : ''}
                              {user.feeReceiptId ? ` · ${user.feeReceiptId}` : ''}
                            </span>
                          )}
                        </div>
                      ) : isParent ? (
                        <span className="text-[12px] text-[var(--text-secondary)]">
                          Child: {user.parentOfStudentId || 'N/A'}
                        </span>
                      ) : (
                        <span className="text-[12px] text-[var(--text-muted)]">Regular staff</span>
                      )}
                    </td>

                    <td style={{ textAlign: 'right' }}>
                      <div className="flex items-center justify-end gap-1">
                        {isStudent && (
                          <button
                            type="button"
                            className="table-action-btn"
                            onClick={() =>
                              navigate({
                                page: 'student',
                                loginId: user.loginId,
                                month: toLocalDateKey().slice(0, 7),
                              })
                            }
                            title="Ride history"
                          >
                            <History size={14} strokeWidth={1.5} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="table-action-btn"
                          onClick={() => handleOpenEditModal(user)}
                          title="Edit user or reset PIN"
                        >
                          <Edit2 size={14} strokeWidth={1.5} />
                        </button>
                        <button
                          type="button"
                          className="table-action-btn delete-btn"
                          onClick={() => handleDelete(user)}
                          title="Delete user"
                        >
                          <Trash2 size={14} strokeWidth={1.5} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty-manager-state">
          <Users size={36} strokeWidth={1.5} className="text-[var(--text-muted)] mb-3" />
          <h4 className="text-[16px] font-medium text-[var(--text-primary)]">No users found</h4>
          <p className="text-[13px] text-[var(--text-muted)] max-w-md text-center mt-1">
            {searchQuery
              ? `No records match "${searchQuery}".`
              : 'Add a passenger, driver, or parent profile, or import a CSV/Excel file.'}
          </p>
          <div className="flex items-center gap-3 mt-4">
            <button
              type="button"
              className="btn-primary"
              onClick={() => handleOpenAddModal('student')}
            >
              <UserPlus size={15} strokeWidth={1.5} />
              <span>Add user</span>
            </button>
          </div>
        </div>
      )}

      {isModalOpen && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <div className="modal-header">
              <h3 className="modal-title">
                {editingUser ? `Edit ${editingUser.fullName}` : 'Register new user'}
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setIsModalOpen(false)}
                title="Close"
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="modal-form">
              <div className="form-group">
                <label>User role</label>
                <div className="modal-role-selector">
                  <button
                    type="button"
                    className={`modal-role-btn ${formRole === 'student' ? 'active' : ''}`}
                    onClick={() => handleRoleChange('student')}
                  >
                    <School size={15} strokeWidth={1.5} />
                    <span>Passenger</span>
                  </button>
                  <button
                    type="button"
                    className={`modal-role-btn ${formRole === 'driver' ? 'active' : ''}`}
                    onClick={() => handleRoleChange('driver')}
                  >
                    <BusIcon size={15} strokeWidth={1.5} />
                    <span>Driver</span>
                  </button>
                  <button
                    type="button"
                    className={`modal-role-btn ${formRole === 'parent' ? 'active' : ''}`}
                    onClick={() => handleRoleChange('parent')}
                  >
                    <Phone size={15} strokeWidth={1.5} />
                    <span>Parent</span>
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label>Full name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Aarav Patel"
                  value={formFullName}
                  onChange={(e) => setFormFullName(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label>
                  {formRole === 'student'
                    ? 'Passenger login ID'
                    : formRole === 'driver'
                    ? 'Driver login ID'
                    : 'Parent phone number (login ID)'}
                </label>
                <input
                  type="text"
                  required
                  placeholder={
                    formRole === 'student'
                      ? 'e.g. 24AIE001 or student_01'
                      : formRole === 'driver'
                      ? 'e.g. driver_01'
                      : 'e.g. 9876543210'
                  }
                  value={formLoginId}
                  onChange={(e) => setFormLoginId(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label>Phone number (optional — first 6 digits used as initial PIN)</label>
                <input
                  type="tel"
                  placeholder="e.g. 9876543210"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                />
              </div>

              <div className="form-group">
                <div className="flex items-center justify-between">
                  <label>
                    {editingUser
                      ? 'Reset access PIN (leave blank to keep current)'
                      : 'Access PIN (leave blank to use first 6 digits of phone)'}
                  </label>
                  <button
                    type="button"
                    className="text-[12px] text-[var(--route)] hover:underline flex items-center gap-1"
                    onClick={() => {
                      setFormPin(generateSecurePin());
                      setShowPin(true);
                    }}
                  >
                    <Shuffle size={12} strokeWidth={1.5} />
                    <span>Random PIN</span>
                  </button>
                </div>
                <div className="relative flex items-center">
                  <input
                    type={showPin ? 'text' : 'password'}
                    inputMode="numeric"
                    maxLength={6}
                    placeholder={
                      editingUser
                        ? 'Leave blank to keep unchanged'
                        : 'Auto from phone or enter 4–6 digits'
                    }
                    value={formPin}
                    onChange={(e) => setFormPin(e.target.value.replace(/\D/g, ''))}
                    className="w-full pr-10 font-mono text-center tracking-widest text-[15px] font-medium text-[var(--route)] tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPin((prev) => !prev)}
                    className="absolute right-3 text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                    aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
                    title={showPin ? 'Hide PIN' : 'Show PIN'}
                  >
                    {showPin ? <EyeOff size={16} strokeWidth={1.5} /> : <Eye size={16} strokeWidth={1.5} />}
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label>Assigned bus</label>
                <select
                  value={formAssignedBusId}
                  onChange={(e) => {
                    setFormAssignedBusId(e.target.value);
                    setFormPickupStop('');
                    setFormDropStop('');
                  }}
                  className="modal-select"
                >
                  <option value="">Select assigned bus</option>
                  {buses.map((b) => (
                    <option key={b.busId} value={b.busId}>
                      {b.busId} — {b.routeName}
                    </option>
                  ))}
                  {buses.length === 0 && (
                    <option value="" disabled>
                      Register a bus first
                    </option>
                  )}
                </select>
              </div>

              {formRole === 'student' && formAssignedBusId && (
                <StopPickers
                  busStops={formBusStops}
                  busId={formAssignedBusId}
                  pickup={formPickupStop}
                  drop={formDropStop}
                  onPickupChange={setFormPickupStop}
                  onDropChange={setFormDropStop}
                />
              )}

              {formRole === 'parent' && (
                <div className="form-group">
                  <label>Linked passenger</label>
                  <select
                    value={formParentOfStudentId}
                    onChange={(e) => setFormParentOfStudentId(e.target.value)}
                    className="modal-select"
                  >
                    <option value="">Select linked passenger</option>
                    {studentUsers.map((s) => (
                      <option key={s.userId} value={s.loginId}>
                        {s.fullName} ({s.loginId})
                      </option>
                    ))}
                    {studentUsers.length === 0 && (
                      <option value="" disabled>
                        Register a passenger first
                      </option>
                    )}
                  </select>
                  <span className="text-[12px] text-[var(--text-muted)] mt-1">
                    Enables the parent account to track their ward&apos;s assigned bus.
                  </span>
                </div>
              )}

              {formRole === 'student' && (
                <div className="form-group space-y-2.5">
                  <div className="flex items-center justify-between p-3 rounded-[10px] bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)]">
                    <div>
                      <span className="font-medium text-[13px] text-[var(--text-primary)] block">
                        Transit fee clearance
                      </span>
                      <span className="text-[12px] text-[var(--text-muted)]">
                        {formFeePaid
                          ? 'Valid pass — QR scanning will approve boarding'
                          : 'Unpaid — blocked unless a bus grace override is active'}
                      </span>
                    </div>
                    <label className="toggle-switch">
                      <input
                        type="checkbox"
                        checked={formFeePaid}
                        onChange={(e) => setFormFeePaid(e.target.checked)}
                      />
                      <span className="toggle-slider" />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label>Valid until (optional)</label>
                      <input
                        type="date"
                        value={formFeeValidUntil}
                        onChange={(e) => setFormFeeValidUntil(e.target.value)}
                      />
                    </div>
                    <div>
                      <label>Receipt no (optional)</label>
                      <input
                        type="text"
                        placeholder="e.g. REC-2026-101"
                        value={formFeeReceiptId}
                        onChange={(e) => setFormFeeReceiptId(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="modal-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={isSubmitting}
                >
                  {isSubmitting
                    ? 'Saving'
                    : editingUser
                    ? 'Update user'
                    : 'Register user'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isFeeImportOpen && (
        <FeeBulkImportModal
          users={users}
          buses={buses}
          onUpsertUser={onBulkUpsertFeeUser}
          onClose={() => setIsFeeImportOpen(false)}
          onSuccess={(summary) => showToast(summary)}
        />
      )}
    </div>
  );
};

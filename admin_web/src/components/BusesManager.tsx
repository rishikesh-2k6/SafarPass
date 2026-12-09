import { useState, useMemo, useRef, useEffect, type FC, type FormEvent } from 'react';
import type { Schema } from '../../amplify/data/resource';
import { generateSecureQrSecret } from '../utils/crypto';
import {
  type RouteStop,
  parseStopsJson,
  parsePolylineJson,
  isBusOverrideActive,
  onBoardOf,
} from '../utils/routeUtils';
import { RouteStopEditor } from './RouteStopEditor';
import {
  Bus as BusIcon,
  Plus,
  Search,
  Key,
  RotateCw,
  Edit2,
  Trash2,
  CheckCircle,
  X,
  Eye,
  EyeOff,
  Copy,
  Check,
  Route,
  ShieldCheck,
} from 'lucide-react';

type BusType = Schema['Bus']['type'];
type TripType = Schema['Trip']['type'];
type BusLocationType = Schema['BusLocation']['type'];

interface BusesManagerProps {
  buses: BusType[];
  trips: TripType[];
  busLocations: BusLocationType[];
  onSelectBusDetail: (busId: string) => void;
  onAddBus: (bus: {
    busId: string;
    routeName: string;
    destination?: string;
    stopsJson?: string;
    routePolylineJson?: string;
    capacity: number;
    qrSecret: string;
  }) => Promise<void>;
  onUpdateBus: (bus: {
    busId: string;
    routeName: string;
    destination?: string;
    stopsJson?: string;
    routePolylineJson?: string;
    capacity: number;
  }) => Promise<void>;
  onRotateSecret: (busId: string) => Promise<string>;
  onDeleteBus: (busId: string) => Promise<void>;
}

export const BusesManager: FC<BusesManagerProps> = ({
  buses,
  trips,
  busLocations,
  onSelectBusDetail,
  onAddBus,
  onUpdateBus,
  onRotateSecret,
  onDeleteBus,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingBus, setEditingBus] = useState<BusType | null>(null);

  // Form states
  const [formBusId, setFormBusId] = useState('');
  const [formRouteName, setFormRouteName] = useState('');
  const [formDestination, setFormDestination] = useState('');
  const [formCapacity, setFormCapacity] = useState('45');
  const [formQrSecret, setFormQrSecret] = useState('');
  const [formStops, setFormStops] = useState<RouteStop[]>([]);
  const [formPolyline, setFormPolyline] = useState<Array<[number, number]>>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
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

  const generateRandomSecret = (busId: string) => generateSecureQrSecret(busId);

  const handleOpenAddModal = () => {
    setEditingBus(null);
    const nextBusNum = buses.length + 1;
    const defaultId = `BUS_0${nextBusNum}`;
    setFormBusId(defaultId);
    setFormRouteName('');
    setFormDestination('');
    setFormCapacity('45');
    setFormQrSecret(generateRandomSecret(defaultId));
    setFormStops([]);
    setFormPolyline([]);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (bus: BusType) => {
    setEditingBus(bus);
    setFormBusId(bus.busId);
    setFormRouteName(bus.routeName);
    setFormDestination(bus.destination ?? '');
    setFormCapacity(String(bus.capacity ?? 45));
    setFormQrSecret(bus.qrSecret);
    setFormStops(parseStopsJson(bus.stopsJson));
    setFormPolyline(parsePolylineJson(bus.routePolylineJson));
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleanId = formBusId.toUpperCase().trim();
    const cleanRoute = formRouteName.trim();
    if (!cleanId || !cleanRoute) return;

    if (!editingBus && buses.some((b) => b.busId.toUpperCase() === cleanId)) {
      alert(`Bus ID "${cleanId}" is already registered.`);
      return;
    }

    const cleanDest =
      formDestination.trim() ||
      (formStops.length > 0 ? formStops[formStops.length - 1].name : undefined);
    const stopsJson = formStops.length > 0 ? JSON.stringify(formStops) : undefined;
    const routePolylineJson =
      formPolyline.length >= 2 ? JSON.stringify(formPolyline) : undefined;

    try {
      setIsSubmitting(true);
      if (editingBus) {
        await onUpdateBus({
          busId: editingBus.busId,
          routeName: cleanRoute,
          destination: cleanDest,
          stopsJson,
          routePolylineJson,
          capacity: Math.min(Math.max(parseInt(formCapacity, 10) || 45, 1), 120),
        });
        showToast(`Bus ${editingBus.busId} updated`);
      } else {
        await onAddBus({
          busId: cleanId,
          routeName: cleanRoute,
          destination: cleanDest,
          stopsJson,
          routePolylineJson,
          capacity: Math.min(Math.max(parseInt(formCapacity, 10) || 45, 1), 120),
          qrSecret: formQrSecret.trim() || generateRandomSecret(cleanId),
        });
        showToast(`Bus ${cleanId} registered`);
      }
      setIsModalOpen(false);
    } catch (err) {
      console.error('Error saving bus:', err);
      alert('Failed to save bus record.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRotate = async (busId: string) => {
    if (
      !window.confirm(
        `Rotate QR Secret for ${busId}?\nExisting scanned passes for this bus will be invalidated.`
      )
    ) {
      return;
    }
    try {
      await onRotateSecret(busId);
      showToast(`Rotated QR secret for ${busId}`);
    } catch (err) {
      console.error('Failed to rotate secret:', err);
      alert('Failed to rotate secret.');
    }
  };

  const handleDelete = async (busId: string) => {
    if (
      !window.confirm(
        `Delete ${busId}? Its route and live position are permanently removed and any running trip is ended. Past trips are kept.`
      )
    ) {
      return;
    }
    try {
      await onDeleteBus(busId);
      showToast(`Bus ${busId} deleted`);
    } catch (err) {
      console.error('Failed to delete bus:', err);
      alert('Failed to delete bus record.');
    }
  };

  const handleCopySecret = (busId: string, secret: string) => {
    navigator.clipboard.writeText(secret);
    setCopiedId(busId);
    showToast(`Copied secret for ${busId}`);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const toggleRevealSecret = (busId: string) => {
    setRevealedSecrets((prev) => ({
      ...prev,
      [busId]: !prev[busId],
    }));
  };

  const filteredBuses = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return buses;
    return buses.filter(
      (b) =>
        b.busId.toLowerCase().includes(q) ||
        b.routeName.toLowerCase().includes(q)
    );
  }, [buses, searchQuery]);

  const activeTripsMap = useMemo(() => {
    const map = new Map<string, TripType>();
    trips
      .filter((t) => t.status === 'active' || t.status === 'sos')
      .forEach((t) => map.set(t.busId, t));
    return map;
  }, [trips]);

  return (
    <div className="manager-view">
      {toastMessage && (
        <div className="floating-toast">
          <CheckCircle size={16} strokeWidth={1.5} className="text-[var(--positive)]" />
          <span>{toastMessage}</span>
        </div>
      )}

      <div className="manager-header-strip">
        <div>
          <h2 className="text-lg font-medium text-[var(--text-primary)]">
            Fleet directory
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5 tabular-nums">
            {buses.length} registered {buses.length === 1 ? 'bus' : 'buses'}
          </p>
        </div>

        <div className="manager-actions-row">
          <div className="search-box">
            <Search size={15} strokeWidth={1.5} className="search-icon" />
            <input
              type="text"
              placeholder="Search buses"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="search-input"
            />
          </div>

          <button
            type="button"
            className="btn-primary"
            onClick={handleOpenAddModal}
          >
            <Plus size={16} strokeWidth={1.5} />
            <span>Register bus</span>
          </button>
        </div>
      </div>

      {filteredBuses.length > 0 ? (
        <div className="buses-grid">
          {filteredBuses.map((bus) => {
            const activeTrip = activeTripsMap.get(bus.busId);
            const liveLoc = busLocations.find((l) => l.busId === bus.busId);
            const isRevealed = !!revealedSecrets[bus.busId];
            const busStops = parseStopsJson(bus.stopsJson);
            const overrideOn = isBusOverrideActive(bus.allowUnpaidUntil);

            return (
              <div
                key={bus.busId}
                className="bus-management-card"
              >
                <div className="bus-card-top">
                  <div className="flex items-start gap-3">
                    <div className="bus-badge-icon">
                      <BusIcon size={18} strokeWidth={1.5} />
                    </div>
                    <div>
                      <h3 className="font-medium text-base text-[var(--text-primary)] font-mono">
                        {bus.busId}
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                        {bus.routeName}
                      </p>
                      <p className="text-xs text-[var(--text-muted)] mt-0.5">
                        Destination: {bus.destination || 'Not assigned'} • {busStops.length} stops
                      </p>
                      {overrideOn && (
                        <span className="inline-flex items-center gap-1.5 text-xs text-[var(--warning)] mt-1">
                          <ShieldCheck size={13} strokeWidth={1.5} /> Unpaid grace active
                        </span>
                      )}
                    </div>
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
                    {activeTrip
                      ? activeTrip.status === 'sos'
                        ? 'SOS active'
                        : 'Active'
                      : 'Idle'}
                  </span>
                </div>

                <div className="bus-card-stats">
                  <div className="stat-box">
                    <span className="stat-label">Occupancy</span>
                    <span className="stat-val font-mono">
                      {onBoardOf(liveLoc)} / {bus.capacity ?? 45}
                    </span>
                  </div>
                  <div className="stat-box">
                    <span className="stat-label">Route stops</span>
                    <span className="stat-val font-mono">
                      {busStops.length > 0 ? `${busStops.length} pins` : 'None'}
                    </span>
                  </div>
                  <div className="stat-box">
                    <span className="stat-label">Driver</span>
                    <span className="stat-val font-mono truncate">
                      {activeTrip ? activeTrip.driverId : 'Standby'}
                    </span>
                  </div>
                </div>

                <div className="secret-key-box">
                  <div className="secret-header">
                    <span className="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
                      <Key size={13} strokeWidth={1.5} />
                      <span>QR signing secret</span>
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        className="secret-icon-btn"
                        onClick={() => toggleRevealSecret(bus.busId)}
                        title={isRevealed ? 'Hide secret' : 'Reveal secret'}
                      >
                        {isRevealed ? (
                          <EyeOff size={14} strokeWidth={1.5} />
                        ) : (
                          <Eye size={14} strokeWidth={1.5} />
                        )}
                      </button>
                      <button
                        type="button"
                        className="secret-icon-btn"
                        onClick={() => handleCopySecret(bus.busId, bus.qrSecret)}
                        title="Copy secret"
                      >
                        {copiedId === bus.busId ? (
                          <Check size={14} strokeWidth={1.5} className="text-[var(--positive)]" />
                        ) : (
                          <Copy size={14} strokeWidth={1.5} />
                        )}
                      </button>
                    </div>
                  </div>
                  <div className="secret-val font-mono">
                    {isRevealed ? (
                      <span className="text-[var(--text-secondary)] break-all select-all">
                        {bus.qrSecret}
                      </span>
                    ) : (
                      <span className="text-[var(--text-muted)]">
                        {bus.qrSecret.substring(0, 10)}••••••••••••
                      </span>
                    )}
                  </div>
                </div>

                <div className="bus-card-actions">
                  <button
                    type="button"
                    className="bus-action-btn"
                    onClick={() => onSelectBusDetail(bus.busId)}
                    title="Inspect route, passengers, and trip history"
                  >
                    <Route size={14} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                    <span>Details</span>
                  </button>
                  <button
                    type="button"
                    className="bus-action-btn"
                    onClick={() => handleOpenEditModal(bus)}
                    title="Edit route or capacity"
                  >
                    <Edit2 size={14} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    className="bus-action-btn"
                    onClick={() => handleRotate(bus.busId)}
                    title="Generate new QR secret"
                  >
                    <RotateCw size={14} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
                    <span>Rotate key</span>
                  </button>
                  <button
                    type="button"
                    className="bus-action-btn btn-delete"
                    onClick={() => handleDelete(bus.busId)}
                    title="Delete bus record"
                  >
                    <Trash2 size={14} strokeWidth={1.5} />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="empty-manager-state">
          <BusIcon size={28} strokeWidth={1.5} className="text-[var(--text-muted)] mb-3" />
          <h4 className="text-base font-medium text-[var(--text-primary)]">No buses found</h4>
          <p className="text-sm text-[var(--text-muted)] max-w-md mt-1">
            {searchQuery
              ? `No registered buses match "${searchQuery}"`
              : 'Register a campus bus to configure ordered routes, seating strength, and live telemetry'}
          </p>
          <button
            type="button"
            className="btn-primary mt-4"
            onClick={handleOpenAddModal}
          >
            <Plus size={16} strokeWidth={1.5} />
            <span>Register first bus</span>
          </button>
        </div>
      )}

      {isModalOpen && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ maxWidth: '720px' }}>
            <div className="modal-header">
              <h3 className="modal-title">
                {editingBus ? `Edit bus ${editingBus.busId}` : 'Register new bus'}
              </h3>
              <button
                type="button"
                className="modal-close-btn"
                onClick={() => setIsModalOpen(false)}
              >
                <X size={18} strokeWidth={1.5} />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="modal-form">
              <div className="form-group">
                <label>Bus ID</label>
                <input
                  type="text"
                  required
                  disabled={!!editingBus}
                  placeholder="BUS_01"
                  value={formBusId}
                  onChange={(e) => {
                    const val = e.target.value.toUpperCase();
                    setFormBusId(val);
                    if (!editingBus) {
                      setFormQrSecret(generateRandomSecret(val));
                    }
                  }}
                  className={`font-mono ${editingBus ? 'opacity-60 cursor-not-allowed' : ''}`}
                />
              </div>

              <div className="form-group">
                <label>Assigned route name</label>
                <input
                  type="text"
                  required
                  placeholder="North City Express"
                  value={formRouteName}
                  onChange={(e) => setFormRouteName(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="form-group">
                  <label>Default destination</label>
                  <input
                    type="text"
                    placeholder="Main Campus Gate"
                    value={formDestination}
                    onChange={(e) => setFormDestination(e.target.value)}
                  />
                </div>

                <div className="form-group">
                  <label>Seating capacity (seats)</label>
                  <input
                    type="number"
                    min="1"
                    max="120"
                    required
                    value={formCapacity}
                    onChange={(e) => setFormCapacity(e.target.value)}
                  />
                </div>
              </div>

              <RouteStopEditor
                stops={formStops}
                polyline={formPolyline}
                onChange={(nextStops, nextLine) => {
                  setFormStops(nextStops);
                  setFormPolyline(nextLine);
                  if (!formDestination.trim() && nextStops.length > 0) {
                    setFormDestination(nextStops[nextStops.length - 1].name);
                  }
                }}
              />

              {!editingBus && (
                <div className="form-group">
                  <div className="flex items-center justify-between">
                    <label>HMAC-SHA256 QR secret</label>
                    <button
                      type="button"
                      className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center gap-1"
                      onClick={() => setFormQrSecret(generateRandomSecret(formBusId))}
                    >
                      <RotateCw size={12} strokeWidth={1.5} />
                      <span>Regenerate</span>
                    </button>
                  </div>
                  <input
                    type="text"
                    required
                    value={formQrSecret}
                    onChange={(e) => setFormQrSecret(e.target.value)}
                    className="font-mono text-xs"
                  />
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
                    : editingBus
                    ? 'Save changes'
                    : 'Register bus'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

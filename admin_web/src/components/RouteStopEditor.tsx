import { useState, useEffect, useId, useRef, type FC, type KeyboardEvent } from 'react';
import {
  MapContainer,
  TileLayer,
  Marker,
  Polyline,
  Popup,
  useMapEvents,
  useMap,
} from 'react-leaflet';
import L from 'leaflet';
import {
  Search,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  MapPin,
  LocateFixed,
  Route,
  Loader2,
} from 'lucide-react';
import {
  type RouteStop,
  type PlaceSuggestion,
  suggestPlaces,
  searchNominatimPlaces,
  reverseGeocodeStop,
  fetchOsrmRoadPolyline,
  fallbackStraightPolyline,
} from '../utils/routeUtils';

const DEFAULT_CENTER: [number, number] = [16.4632, 80.5064];
const MIN_SUGGEST_CHARS = 3;
const SUGGEST_DELAY_MS = 350;

type Coords = { lat: number; lng: number };

interface SearchResults {
  query: string;
  items: PlaceSuggestion[];
  message: string | null;
}

const EMPTY_RESULTS: SearchResults = { query: '', items: [], message: null };

function formatDistance(from: Coords, to: Coords): string {
  const meters = L.latLng(from.lat, from.lng).distanceTo([to.lat, to.lng]);
  return meters < 995
    ? `${Math.round(meters / 10) * 10} m`
    : `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`;
}

interface RouteStopEditorProps {
  stops: RouteStop[];
  polyline: Array<[number, number]>;
  onChange: (stops: RouteStop[], polyline: Array<[number, number]>) => void;
}

function makeNumberedStopIcon(order: number, isStart: boolean, isEnd: boolean) {
  const bg = isStart ? '#f2b705' : isEnd ? '#c42b3b' : '#edeff2';
  const fg = isStart ? '#1b2330' : '#1b2330';
  return new L.DivIcon({
    className: 'stop-pin-marker',
    html: `<div style="background:${bg};color:${fg};width:24px;height:24px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:11px;border:1.5px solid #1b2330;">${order}</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

const MapClickHandler: FC<{ onDropPin: (lat: number, lng: number) => void }> = ({
  onDropPin,
}) => {
  useMapEvents({
    click(e) {
      onDropPin(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
};

const MapRecenterHelper: FC<{ center: [number, number] | null }> = ({ center }) => {
  const map = useMap();
  useEffect(() => {
    if (center) {
      map.flyTo(center, Math.max(map.getZoom(), 14), { duration: 0.5 });
    }
  }, [center, map]);
  return null;
};

export const RouteStopEditor: FC<RouteStopEditorProps> = ({
  stops,
  polyline,
  onChange,
}) => {
  const [searchText, setSearchText] = useState('');
  const [results, setResults] = useState<SearchResults>(EMPTY_RESULTS);
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isSearching, setIsSearching] = useState(false);
  const [userLocation, setUserLocation] = useState<Coords | null>(null);
  const [locationStatus, setLocationStatus] = useState<
    'idle' | 'locating' | 'ready' | 'unavailable'
  >('idle');
  const requestRef = useRef<AbortController | null>(null);
  const listboxId = useId();
  const [isRouting, setIsRouting] = useState(false);
  const [focusPoint, setFocusPoint] = useState<[number, number] | null>(
    stops[0] ? [stops[0].lat, stops[0].lng] : null,
  );

  // Favour the admin's location, then the latest stop, then the campus
  const lastStop = stops[stops.length - 1];
  const nearLat = userLocation?.lat ?? lastStop?.lat ?? DEFAULT_CENTER[0];
  const nearLng = userLocation?.lng ?? lastStop?.lng ?? DEFAULT_CENTER[1];
  const query = searchText.trim();

  useEffect(() => {
    // Cancel anything still running for the previous text
    requestRef.current?.abort();
    if (query.length < MIN_SUGGEST_CHARS) return;
    const controller = new AbortController();
    requestRef.current = controller;
    const timer = window.setTimeout(async () => {
      if (controller.signal.aborted) return;
      let next: SearchResults;
      try {
        const items = await suggestPlaces(
          query,
          { lat: nearLat, lng: nearLng },
          controller.signal,
        );
        next = {
          query,
          items,
          message: items.length === 0 ? 'No suggestions. Press Enter for a full search.' : null,
        };
      } catch {
        next = {
          query,
          items: [],
          message: 'Suggestions unavailable. Press Enter for a full search.',
        };
      }
      // Ignore replies to text that has since changed
      if (controller.signal.aborted) return;
      setResults(next);
      setActiveIndex(-1);
    }, SUGGEST_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      requestRef.current?.abort();
    };
  }, [query, nearLat, nearLng]);

  // Asked for on first use of the search box, not when the form opens
  const requestUserLocation = () => {
    if (locationStatus === 'locating' || locationStatus === 'ready') return;
    if (!navigator.geolocation) {
      setLocationStatus('unavailable');
      return;
    }
    setLocationStatus('locating');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setUserLocation({ lat: coords.latitude, lng: coords.longitude });
        setLocationStatus('ready');
      },
      () => setLocationStatus('unavailable'),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  };

  const reindexAndSync = async (
    nextStops: RouteStop[],
    autoRoute: boolean,
  ) => {
    const normalized = nextStops.map((s, idx) => ({ ...s, order: idx + 1 }));
    if (normalized.length < 2 || !autoRoute) {
      onChange(normalized, fallbackStraightPolyline(normalized));
      return;
    }
    setIsRouting(true);
    try {
      const roadLine = await fetchOsrmRoadPolyline(normalized);
      onChange(normalized, roadLine);
    } finally {
      setIsRouting(false);
    }
  };

  const handleSearch = async () => {
    if (query.length < 2 || isSearching) return;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setIsSearching(true);
    setIsOpen(true);
    setActiveIndex(-1);
    try {
      const items = await searchNominatimPlaces(
        query,
        { lat: nearLat, lng: nearLng },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setResults({
          query,
          items,
          message:
            items.length === 0
              ? 'No places found. Try another name or click the map.'
              : null,
        });
      }
    } catch {
      if (!controller.signal.aborted) {
        setResults({
          query,
          items: [],
          message: 'Search failed. Try again or click the map.',
        });
      }
    } finally {
      setIsSearching(false);
    }
  };

  const handleSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const active = showDropdown ? results.items[activeIndex] : undefined;
      if (active) {
        handleAddStop(active.shortName, active.lat, active.lng);
      } else {
        handleSearch();
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      setActiveIndex(-1);
    } else if (
      (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
      results.items.length > 0 &&
      query.length >= 2
    ) {
      e.preventDefault();
      setIsOpen(true);
      const count = results.items.length;
      setActiveIndex((prev) =>
        e.key === 'ArrowDown' ? (prev + 1) % count : prev <= 0 ? count - 1 : prev - 1,
      );
    }
  };

  const handleAddStop = async (name: string, lat: number, lng: number) => {
    const next: RouteStop[] = [
      ...stops,
      { order: stops.length + 1, name, lat, lng },
    ];
    setFocusPoint([lat, lng]);
    setResults(EMPTY_RESULTS);
    setIsOpen(false);
    setActiveIndex(-1);
    setSearchText('');
    await reindexAndSync(next, next.length >= 2);
  };

  const handleMapDropPin = async (lat: number, lng: number) => {
    const fallbackName = `Stop ${stops.length + 1} (${lat.toFixed(4)}, ${lng.toFixed(4)})`;
    const optimisticStops: RouteStop[] = [
      ...stops,
      { order: stops.length + 1, name: fallbackName, lat, lng },
    ];
    setFocusPoint([lat, lng]);
    await reindexAndSync(optimisticStops, optimisticStops.length >= 2);

    const resolvedName = await reverseGeocodeStop(lat, lng);
    if (resolvedName) {
      const updated = optimisticStops.map((s, idx) =>
        idx === optimisticStops.length - 1 ? { ...s, name: resolvedName } : s,
      );
      onChange(
        updated,
        polyline.length >= 2 ? polyline : fallbackStraightPolyline(updated),
      );
    }
  };

  const handleMoveStop = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= stops.length) return;
    const copy = [...stops];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    await reindexAndSync(copy, copy.length >= 2);
  };

  const handleRemoveStop = async (index: number) => {
    const copy = stops.filter((_, idx) => idx !== index);
    await reindexAndSync(copy, copy.length >= 2);
  };

  const handleRenameStop = (index: number, name: string) => {
    const copy = stops.map((s, idx) => (idx === index ? { ...s, name } : s));
    onChange(copy, polyline);
  };

  const displayLine =
    polyline.length >= 2 ? polyline : fallbackStraightPolyline(stops);
  const initialCenter: [number, number] = stops[0]
    ? [stops[0].lat, stops[0].lng]
    : DEFAULT_CENTER;

  const isLoading =
    isSearching || (query.length >= MIN_SUGGEST_CHARS && results.query !== query);
  const statusMessage =
    results.query === query && !isLoading
      ? results.message
      : isLoading && results.items.length === 0
      ? 'Searching for places…'
      : null;
  const showDropdown =
    isOpen && query.length >= 2 && (results.items.length > 0 || statusMessage !== null);

  return (
    <div className="space-y-3 p-4 rounded-xl bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)]">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Route size={16} strokeWidth={1.5} className="text-[var(--text-secondary)]" />
          <span className="text-xs font-medium text-[var(--text-primary)] tabular-nums">
            Ordered route stops ({stops.length}) — reversed automatically on return trips
          </span>
        </div>
        {stops.length >= 2 && (
          <button
            type="button"
            disabled={isRouting}
            onClick={() => reindexAndSync(stops, true)}
            className="text-xs text-[var(--route)] hover:underline flex items-center gap-1.5"
          >
            {isRouting ? (
              <Loader2 size={13} strokeWidth={1.5} className="animate-spin" />
            ) : (
              <Route size={13} strokeWidth={1.5} />
            )}
            <span>{isRouting ? 'Plotting route' : 'Plot road route'}</span>
          </button>
        )}
      </div>

      <div
        className="relative"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setIsOpen(false);
        }}
      >
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search
              size={14}
              strokeWidth={1.5}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              type="text"
              value={searchText}
              onChange={(e) => {
                const next = e.target.value;
                setSearchText(next);
                setIsOpen(true);
                setActiveIndex(-1);
                if (next.trim().length < MIN_SUGGEST_CHARS) setResults(EMPTY_RESULTS);
              }}
              onFocus={() => {
                setIsOpen(true);
                requestUserLocation();
              }}
              onKeyDown={handleSearchKeyDown}
              role="combobox"
              aria-label="Search place or stop"
              aria-autocomplete="list"
              aria-expanded={showDropdown}
              aria-controls={listboxId}
              aria-activedescendant={
                showDropdown && activeIndex >= 0 ? `${listboxId}-${activeIndex}` : undefined
              }
              autoComplete="off"
              placeholder="Search place or stop"
              className="w-full h-9 pl-9 pr-3 text-xs bg-[var(--bg-raised)] border border-[rgba(27,35,48,0.1)] rounded-lg text-[var(--text-primary)]"
            />
          </div>
          <button
            type="button"
            onClick={handleSearch}
            disabled={isSearching}
            className="btn-secondary h-9 px-3 text-xs shrink-0"
          >
            {isLoading ? (
              <Loader2 size={14} strokeWidth={1.5} className="animate-spin" />
            ) : (
              <Plus size={14} strokeWidth={1.5} />
            )}
            <span>Add stop</span>
          </button>
        </div>

        {/* Sits above Leaflet's controls, which use z-index values up to 1000 */}
        {showDropdown && (
          <div className="absolute left-0 right-0 top-full mt-1.5 z-[1100] rounded-lg bg-[var(--bg-card)] border border-[rgba(27,35,48,0.14)] shadow-lg max-h-60 overflow-y-auto">
            {results.items.length > 0 && (
              <div
                id={listboxId}
                role="listbox"
                aria-label="Place suggestions"
                className="divide-y divide-[rgba(27,35,48,0.06)]"
              >
                {results.items.map((s, idx) => (
                  <button
                    key={`${s.lat}-${s.lng}-${idx}`}
                    id={`${listboxId}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    tabIndex={-1}
                    ref={(el) => {
                      if (el && idx === activeIndex) el.scrollIntoView({ block: 'nearest' });
                    }}
                    // Keep focus in the search box so the list stays open for the click
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleAddStop(s.shortName, s.lat, s.lng)}
                    className={`w-full text-left px-3 py-2 text-xs hover:bg-[var(--bg-raised)] flex items-center justify-between gap-3 ${
                      idx === activeIndex ? 'bg-[var(--bg-raised)]' : ''
                    }`}
                  >
                    <span className="text-[var(--text-primary)] truncate" title={s.displayName}>
                      {s.displayName}
                    </span>
                    <span className="flex items-center gap-2.5 shrink-0">
                      {userLocation && (
                        <span className="text-[var(--text-muted)] tabular-nums">
                          {formatDistance(userLocation, s)}
                        </span>
                      )}
                      <span className="text-[var(--route)]">Add</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
            {statusMessage && (
              <div role="status" className="px-3 py-2 text-xs text-[var(--text-muted)]">
                {statusMessage}
              </div>
            )}
          </div>
        )}
      </div>

      {locationStatus !== 'idle' && (
        <div className="text-xs text-[var(--text-muted)] flex items-center gap-1.5">
          <LocateFixed
            size={13}
            strokeWidth={1.5}
            className={locationStatus === 'ready' ? 'text-[var(--route)]' : ''}
          />
          <span>
            {locationStatus === 'ready'
              ? 'Suggesting places near your location'
              : locationStatus === 'locating'
              ? 'Finding your location…'
              : `Location unavailable. Suggesting places near ${
                  lastStop ? 'the last stop' : 'campus'
                }.`}
          </span>
        </div>
      )}

      <div className="rounded-lg overflow-hidden border border-[rgba(27,35,48,0.08)] h-56 relative">
        <MapContainer
          center={initialCenter}
          zoom={13}
          scrollWheelZoom={true}
          className="h-full w-full"
        >
          <TileLayer
            attribution="&copy; OpenStreetMap"
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapClickHandler onDropPin={handleMapDropPin} />
          <MapRecenterHelper center={focusPoint} />

          {displayLine.length >= 2 && (
            <Polyline
              positions={displayLine}
              pathOptions={{ color: '#2350c2', weight: 4, opacity: 0.85 }}
            />
          )}

          {stops.map((stop, idx) => (
            <Marker
              key={`${stop.order}-${stop.lat}-${stop.lng}`}
              position={[stop.lat, stop.lng]}
              icon={makeNumberedStopIcon(
                idx + 1,
                idx === 0,
                idx === stops.length - 1 && stops.length > 1,
              )}
            >
              <Popup>
                <div className="text-xs font-medium">
                  Stop {idx + 1}: {stop.name}
                </div>
              </Popup>
            </Marker>
          ))}
        </MapContainer>
        <div className="absolute bottom-2 left-2 z-[400] bg-[var(--bg-sunken)]/90 text-[var(--text-secondary)] text-xs px-2.5 py-1 rounded-md border border-[rgba(27,35,48,0.12)] pointer-events-none">
          Click anywhere on map to drop stop pin
        </div>
      </div>

      {stops.length > 0 ? (
        <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
          {stops.map((stop, idx) => (
            <div
              key={`${stop.order}-${idx}`}
              className="flex items-center gap-2 bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.06)] rounded-lg px-2.5 py-1.5"
            >
              <span className="w-5 h-5 rounded-md bg-[var(--bg-raised)] border border-[rgba(27,35,48,0.1)] text-xs font-mono text-[var(--text-primary)] flex items-center justify-center shrink-0">
                {idx + 1}
              </span>
              <input
                type="text"
                value={stop.name}
                onChange={(e) => handleRenameStop(idx, e.target.value)}
                className="flex-1 bg-transparent text-xs text-[var(--text-primary)] border-none focus:outline-none"
              />
              <span className="text-xs font-mono text-[var(--text-muted)] hidden sm:inline">
                {stop.lat.toFixed(3)}, {stop.lng.toFixed(3)}
              </span>
              <button
                type="button"
                onClick={() => handleMoveStop(idx, -1)}
                disabled={idx === 0}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                title="Move up"
              >
                <ArrowUp size={13} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => handleMoveStop(idx, 1)}
                disabled={idx === stops.length - 1}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                title="Move down"
              >
                <ArrowDown size={13} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => handleRemoveStop(idx)}
                className="p-1 text-[var(--text-muted)] hover:text-[var(--negative)]"
                title="Remove stop"
              >
                <Trash2 size={13} strokeWidth={1.5} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-[var(--text-muted)] flex items-center gap-2 py-1">
          <MapPin size={14} strokeWidth={1.5} />
          <span>Search a location or click the map to add ordered stops</span>
        </div>
      )}
    </div>
  );
};

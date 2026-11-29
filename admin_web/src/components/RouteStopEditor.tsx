import { useState, useEffect, type FC } from 'react';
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
  Route,
  Loader2,
} from 'lucide-react';
import {
  type RouteStop,
  type PlaceSuggestion,
  searchNominatimPlaces,
  reverseGeocodeStop,
  fetchOsrmRoadPolyline,
  fallbackStraightPolyline,
} from '../utils/routeUtils';

interface RouteStopEditorProps {
  stops: RouteStop[];
  polyline: Array<[number, number]>;
  onChange: (stops: RouteStop[], polyline: Array<[number, number]>) => void;
}

function makeNumberedStopIcon(order: number, isStart: boolean, isEnd: boolean) {
  const bg = isStart ? '#10b981' : isEnd ? '#e5484d' : '#1a1e28';
  const fg = isStart ? '#06281e' : '#eef0f5';
  return new L.DivIcon({
    className: 'stop-pin-marker',
    html: `<div style="background:${bg};color:${fg};width:24px;height:24px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:11px;border:1.5px solid #eef0f5;">${order}</div>`,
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
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isRouting, setIsRouting] = useState(false);
  const [focusPoint, setFocusPoint] = useState<[number, number] | null>(
    stops[0] ? [stops[0].lat, stops[0].lng] : null,
  );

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
    if (searchText.trim().length < 2) return;
    setIsSearching(true);
    try {
      const found = await searchNominatimPlaces(searchText);
      setSuggestions(found);
    } catch {
      setSuggestions([]);
    } finally {
      setIsSearching(false);
    }
  };

  const handleAddStop = async (name: string, lat: number, lng: number) => {
    const next: RouteStop[] = [
      ...stops,
      { order: stops.length + 1, name, lat, lng },
    ];
    setFocusPoint([lat, lng]);
    setSuggestions([]);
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
    : [16.4632, 80.5064];

  return (
    <div className="space-y-3 p-4 rounded-xl bg-[#0e1118] border border-[rgba(238,240,245,0.08)]">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Route size={16} strokeWidth={1.5} className="text-[#a3a9b8]" />
          <span className="text-xs font-medium text-[#eef0f5] tabular-nums">
            Ordered route stops ({stops.length}) — reversed automatically on return trips
          </span>
        </div>
        {stops.length >= 2 && (
          <button
            type="button"
            disabled={isRouting}
            onClick={() => reindexAndSync(stops, true)}
            className="text-xs text-[#10b981] hover:underline flex items-center gap-1.5"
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

      <div className="relative">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search
              size={14}
              strokeWidth={1.5}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-[#7a8296]"
            />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSearch();
                }
              }}
              placeholder="Search place or stop"
              className="w-full h-9 pl-9 pr-3 text-xs bg-[#1a1e28] border border-[rgba(238,240,245,0.1)] rounded-lg text-[#eef0f5]"
            />
          </div>
          <button
            type="button"
            onClick={handleSearch}
            disabled={isSearching}
            className="btn-secondary h-9 px-3 text-xs shrink-0"
          >
            {isSearching ? (
              <Loader2 size={14} strokeWidth={1.5} className="animate-spin" />
            ) : (
              <Plus size={14} strokeWidth={1.5} />
            )}
            <span>Add stop</span>
          </button>
        </div>

        {suggestions.length > 0 && (
          <div className="mt-1.5 rounded-lg bg-[#11141c] border border-[rgba(238,240,245,0.14)] divide-y divide-[rgba(238,240,245,0.06)] max-h-40 overflow-y-auto z-20">
            {suggestions.map((s, idx) => (
              <button
                key={`${s.lat}-${s.lng}-${idx}`}
                type="button"
                onClick={() => handleAddStop(s.shortName, s.lat, s.lng)}
                className="w-full text-left px-3 py-2 text-xs hover:bg-[#1a1e28] flex items-center justify-between gap-2"
              >
                <span className="text-[#eef0f5] truncate">{s.displayName}</span>
                <span className="text-xs text-[#10b981] shrink-0">Add</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-lg overflow-hidden border border-[rgba(238,240,245,0.08)] h-56 relative">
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
              pathOptions={{ color: '#10b981', weight: 4, opacity: 0.85 }}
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
        <div className="absolute bottom-2 left-2 z-[400] bg-[#0b0d14]/90 text-[#a3a9b8] text-xs px-2.5 py-1 rounded-md border border-[rgba(238,240,245,0.12)] pointer-events-none">
          Click anywhere on map to drop stop pin
        </div>
      </div>

      {stops.length > 0 ? (
        <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
          {stops.map((stop, idx) => (
            <div
              key={`${stop.order}-${idx}`}
              className="flex items-center gap-2 bg-[#161a24] border border-[rgba(238,240,245,0.06)] rounded-lg px-2.5 py-1.5"
            >
              <span className="w-5 h-5 rounded-md bg-[#1a1e28] border border-[rgba(238,240,245,0.1)] text-xs font-mono text-[#eef0f5] flex items-center justify-center shrink-0">
                {idx + 1}
              </span>
              <input
                type="text"
                value={stop.name}
                onChange={(e) => handleRenameStop(idx, e.target.value)}
                className="flex-1 bg-transparent text-xs text-[#eef0f5] border-none focus:outline-none"
              />
              <span className="text-xs font-mono text-[#7a8296] hidden sm:inline">
                {stop.lat.toFixed(3)}, {stop.lng.toFixed(3)}
              </span>
              <button
                type="button"
                onClick={() => handleMoveStop(idx, -1)}
                disabled={idx === 0}
                className="p-1 text-[#7a8296] hover:text-[#eef0f5]"
                title="Move up"
              >
                <ArrowUp size={13} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => handleMoveStop(idx, 1)}
                disabled={idx === stops.length - 1}
                className="p-1 text-[#7a8296] hover:text-[#eef0f5]"
                title="Move down"
              >
                <ArrowDown size={13} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => handleRemoveStop(idx)}
                className="p-1 text-[#7a8296] hover:text-[#e5484d]"
                title="Remove stop"
              >
                <Trash2 size={13} strokeWidth={1.5} />
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-xs text-[#7a8296] flex items-center gap-2 py-1">
          <MapPin size={14} strokeWidth={1.5} />
          <span>Search a location or click the map to add ordered stops</span>
        </div>
      )}
    </div>
  );
};

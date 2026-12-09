export interface RouteStop {
  order: number;
  name: string;
  lat: number;
  lng: number;
}

export interface SosReporterEntry {
  userId: string;
  loginId: string;
  fullName: string;
  category: string;
  triggeredAt: string;
  resolvedAt?: string;
}

export function parseStopsJson(raw?: string | null): RouteStop[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as Array<Partial<RouteStop>>;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (s) =>
          typeof s.lat === 'number' &&
          typeof s.lng === 'number' &&
          Number.isFinite(s.lat) &&
          Number.isFinite(s.lng),
      )
      .map((s, idx) => ({
        order: typeof s.order === 'number' ? s.order : idx + 1,
        name: String(s.name ?? `Stop ${idx + 1}`).trim() || `Stop ${idx + 1}`,
        lat: s.lat as number,
        lng: s.lng as number,
      }));
  } catch {
    return [];
  }
}

export interface StopRef {
  name: string;
  lat: number;
  lng: number;
}

/** Canonical JSON for a passenger's stop, so equal stops compare equal as strings. */
export function stopToJson(stop: StopRef): string {
  return JSON.stringify({ name: stop.name, lat: stop.lat, lng: stop.lng });
}

export function parseStopJson(raw?: string | null): StopRef | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as Partial<StopRef>;
    return typeof s.lat === 'number' && typeof s.lng === 'number'
      ? { name: String(s.name ?? '').trim() || 'Stop', lat: s.lat, lng: s.lng }
      : null;
  } catch {
    return null;
  }
}

export function parsePolylineJson(raw?: string | null): Array<[number, number]> {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (pt): pt is [number, number] =>
          Array.isArray(pt) &&
          pt.length >= 2 &&
          typeof pt[0] === 'number' &&
          typeof pt[1] === 'number',
      )
      .map((pt) => [pt[0], pt[1]]);
  } catch {
    return [];
  }
}

export function parseSosReporters(raw?: string | null): SosReporterEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as SosReporterEntry[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function fallbackStraightPolyline(stops: RouteStop[]): Array<[number, number]> {
  return stops.map((s) => [s.lat, s.lng]);
}

export async function fetchOsrmRoadPolyline(
  stops: RouteStop[],
): Promise<Array<[number, number]>> {
  if (stops.length < 2) return fallbackStraightPolyline(stops);
  const coords = stops.map((s) => `${s.lng},${s.lat}`).join(';');
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    const resp = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson`,
      { signal: controller.signal },
    );
    window.clearTimeout(timer);
    if (!resp.ok) return fallbackStraightPolyline(stops);
    const data = (await resp.json()) as {
      routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }>;
    };
    const ring = data.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(ring) || ring.length < 2) {
      return fallbackStraightPolyline(stops);
    }
    return ring.map(([lng, lat]) => [lat, lng]);
  } catch {
    return fallbackStraightPolyline(stops);
  }
}

export interface PlaceSuggestion {
  displayName: string;
  shortName: string;
  lat: number;
  lng: number;
}

/** Rounds to about 1 km: enough to rank nearby places without sharing an exact position. */
function toApproxCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Search-as-you-type suggestions that favour places near `near`.
 * Uses Photon because Nominatim's usage policy forbids autocomplete.
 */
export async function suggestPlaces(
  query: string,
  near: { lat: number; lng: number },
  signal?: AbortSignal,
): Promise<PlaceSuggestion[]> {
  const params = new URLSearchParams({
    q: query.trim(),
    limit: '6',
    lang: 'en',
    lat: String(toApproxCoord(near.lat)),
    lon: String(toApproxCoord(near.lng)),
    zoom: '12',
  });
  const resp = await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
  if (!resp.ok) throw new Error(`Place suggestions failed (${resp.status})`);
  const data = (await resp.json()) as {
    features?: Array<{
      geometry?: { coordinates?: [number, number] };
      properties?: Record<string, unknown>;
    }>;
  };

  return (data.features ?? []).flatMap((feature) => {
    const [lng, lat] = feature.geometry?.coordinates ?? [];
    if (
      typeof lat !== 'number' ||
      typeof lng !== 'number' ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lng)
    ) {
      return [];
    }
    const text = (key: string) => String(feature.properties?.[key] ?? '').trim();
    const street = [text('housenumber'), text('street')].filter(Boolean).join(' ');
    const parts = [
      text('name'),
      street,
      text('locality'),
      text('district'),
      text('city'),
      text('state'),
    ].filter((part, idx, all) => part !== '' && all.indexOf(part) === idx);
    if (parts.length === 0) return [];
    return [{ displayName: parts.join(', '), shortName: parts[0], lat, lng }];
  });
}

/** Full search, only for explicit submits. Results near `near` rank higher. */
export async function searchNominatimPlaces(
  query: string,
  near: { lat: number; lng: number },
  signal?: AbortSignal,
): Promise<PlaceSuggestion[]> {
  const clean = query.trim();
  if (clean.length < 2) return [];
  const lat = toApproxCoord(near.lat);
  const lng = toApproxCoord(near.lng);
  const params = new URLSearchParams({
    format: 'json',
    limit: '5',
    q: clean,
    viewbox: [lng - 0.5, lat + 0.5, lng + 0.5, lat - 0.5].map((v) => v.toFixed(2)).join(','),
  });
  const resp = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!resp.ok) throw new Error(`Place search failed (${resp.status})`);
  const rows = (await resp.json()) as Array<{
    display_name?: string;
    lat?: string;
    lon?: string;
  }>;
  return rows
    .map((r) => {
      const lat = Number.parseFloat(r.lat ?? '');
      const lng = Number.parseFloat(r.lon ?? '');
      const full = r.display_name ?? clean;
      const shortName = full.split(',').slice(0, 2).join(',').trim() || full;
      return { displayName: full, shortName, lat, lng };
    })
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
}

export async function reverseGeocodeStop(
  lat: number,
  lng: number,
): Promise<string | null> {
  try {
    const resp = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}&zoom=16`,
      { headers: { Accept: 'application/json' } },
    );
    if (!resp.ok) return null;
    const data = (await resp.json()) as { display_name?: string; name?: string };
    if (data.name) return data.name;
    if (data.display_name) {
      return data.display_name.split(',').slice(0, 2).join(',').trim();
    }
    return null;
  } catch {
    return null;
  }
}

export function isBusOverrideActive(allowUnpaidUntil?: string | null): boolean {
  if (!allowUnpaidUntil) return false;
  const ms = Date.parse(allowUnpaidUntil);
  return !Number.isNaN(ms) && ms > Date.now();
}

export function isUserFeeValid(user: {
  feePaid?: boolean | null;
  feeValidUntil?: string | null;
}): boolean {
  if (user.feePaid === false) return false;
  if (!user.feeValidUntil) return true;
  const ms = Date.parse(user.feeValidUntil);
  return !Number.isNaN(ms) && ms >= Date.now();
}

export function toLocalDateKey(iso?: string | null): string {
  const dt = iso ? new Date(iso) : new Date();
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** "08:42 AM" in the viewer's time zone, or "—". */
export function formatClock(iso?: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
}

/** Passengers on the bus right now; older records only have the total boarded. */
export function onBoardOf(
  loc?: { onBoardCount?: number | null; boardedCount?: number | null } | null,
): number {
  return loc?.onBoardCount ?? loc?.boardedCount ?? 0;
}

const ALIGHT_METHOD_LABELS: Record<string, string> = {
  scan: 'Scanned off',
  trip_end: 'At trip end',
  missed_scan: 'Missed scan-off',
  transfer: 'Changed bus',
  driver: 'Marked off by driver',
  admin: 'Marked off by admin',
  breakdown: 'Breakdown',
};

export function formatAlightMethod(method?: string | null): string {
  return method ? ALIGHT_METHOD_LABELS[method] ?? method : '';
}

export function formatSosCategoryLabel(cat?: string | null): string {
  if (cat === 'accident') return 'Accident';
  if (cat === 'mechanical') return 'Mechanical';
  if (cat === 'admin_alert') return 'Admin Alert';
  return 'Medical Emergency';
}

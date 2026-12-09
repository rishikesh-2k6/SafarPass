import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Amplify } from 'aws-amplify';
import { generateClient } from 'aws-amplify/data';
import { getAmplifyDataClientConfig } from '@aws-amplify/backend/function/runtime';
import type { Schema } from '../../data/resource';

type AppSyncEvent = {
  typeName?: string;
  fieldName?: string;
  info?: { fieldName?: string };
  arguments?: Record<string, unknown>;
};

type SessionPayload = {
  sub: string;
  loginId: string;
  role: 'driver' | 'student' | 'parent';
  busId: string;
  studentId?: string;
  iat: number;
  exp: number;
};

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 24 * 60 * 60;
const MAX_QR_AGE_SECONDS = 30;
const MAX_BOARDING_DISTANCE_METERS = 50.0;
const DEFAULT_CAMPUS_LAT = 16.4632;
const DEFAULT_CAMPUS_LNG = 80.5064;
// Driven-path recording: ignore GPS jitter below this, and treat bigger jumps as signal loss
const MIN_PATH_STEP_METERS = 15;
const MAX_PATH_STEP_METERS = 5000;
const MAX_PATH_POINTS = 3000;
// A scan within this radius of a route stop is labelled with that stop's name
const STOP_MATCH_METERS = 150;
// Blocks an accidental second scan from ending a ride that just started
const MIN_RIDE_SECONDS = 120;

type DataClient = ReturnType<typeof generateClient<Schema>>;
type ModelName = 'Trip' | 'BusLocation' | 'AttendanceLog' | 'UserProfile' | 'Bus';

let clientPromise: Promise<DataClient> | null = null;
let cachedSigningKey: string | null = null;
// Field lists per model, from the deployed schema, used to build full selection sets
let modelFields: Record<string, string[]> = {};

async function getClient() {
  if (!clientPromise) {
    clientPromise = (async () => {
      type EnvArg = Parameters<typeof getAmplifyDataClientConfig>[0];
      const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(
        process.env as unknown as EnvArg,
      );
      setModelIntrospection(
        (resourceConfig as { API?: { GraphQL?: { modelIntrospection?: unknown } } }).API?.GraphQL
          ?.modelIntrospection,
      );
      Amplify.configure(resourceConfig, libraryOptions);
      return generateClient<Schema>();
    })();
  }
  return clientPromise;
}

export function setModelIntrospection(introspection: unknown) {
  const models =
    (introspection as {
      models?: Record<string, { fields?: Record<string, { name: string; type: unknown }> }>;
    })?.models ?? {};
  modelFields = Object.fromEntries(
    Object.entries(models).map(([name, model]) => [
      name,
      // Scalar fields only; relations are objects
      Object.values(model.fields ?? {})
        .filter((f) => typeof f.type === 'string')
        .map((f) => f.name),
    ]),
  );
}

const MAX_CONDITIONAL_ATTEMPTS = 30;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type CondResult<T> = { ok: true; data: T } | { ok: false; conflict: boolean; message: string };

function toCondResult<T>(errors: Array<{ message?: string; errorType?: string }>): CondResult<T> {
  const conflict = errors.some(
    (e) =>
      /ConditionalCheckFailed/i.test(e.errorType ?? '') ||
      /conditional request failed/i.test(e.message ?? ''),
  );
  return { ok: false, conflict, message: errors.map((e) => e.message).join('; ') };
}

/** Condition that matches the stored value, including "never set". */
function condEq(field: string, value: unknown) {
  return value === null || value === undefined
    ? { [field]: { attributeExists: false } }
    : { [field]: { eq: value } };
}

/**
 * Update that only applies if `condition` still holds when DynamoDB writes it.
 * Returns every field so live subscriptions receive complete records.
 */
async function updateIf<T>(
  client: DataClient,
  model: ModelName,
  input: Record<string, unknown>,
  condition: Record<string, unknown>,
): Promise<CondResult<T>> {
  const fields = modelFields[model];
  if (!fields?.length) {
    return { ok: false, conflict: false, message: `Schema fields unavailable for ${model}` };
  }
  const query = `mutation CondUpdate($input: Update${model}Input!, $condition: Model${model}ConditionInput) {
    update${model}(input: $input, condition: $condition) { ${fields.join(' ')} }
  }`;
  try {
    const res = (await client.graphql({ query, variables: { input, condition } })) as {
      data?: Record<string, T>;
      errors?: Array<{ message?: string; errorType?: string }>;
    };
    if (res.errors?.length) return toCondResult<T>(res.errors);
    return { ok: true, data: res.data?.[`update${model}`] as T };
  } catch (err) {
    const errors = (err as { errors?: Array<{ message?: string; errorType?: string }> })?.errors;
    return toCondResult<T>(errors ?? [{ message: String((err as Error)?.message ?? err) }]);
  }
}

/**
 * Applies `change` to the latest record, retrying when another request wrote first.
 * `change` returns the fields to write and the condition proving nothing changed meanwhile,
 * or null to stop.
 */
async function updateWithRetry<R, T>(
  client: DataClient,
  model: ModelName,
  read: () => Promise<R | null>,
  change: (
    current: R,
  ) => { input: Record<string, unknown>; condition: Record<string, unknown> } | null,
): Promise<T | null> {
  for (let attempt = 0; attempt < MAX_CONDITIONAL_ATTEMPTS; attempt++) {
    const current = await read();
    if (!current) return null;
    const next = change(current);
    if (!next) return null;
    const res = await updateIf<T>(client, model, next.input, next.condition);
    if (res.ok) return res.data;
    if (!res.conflict) {
      console.error(`Conditional ${model} update failed:`, res.message);
      return null;
    }
    // Growing random back-off so a burst of simultaneous scans spreads out
    await sleep(Math.random() * Math.min(250, 10 * 2 ** attempt));
  }
  console.error(`Conditional ${model} update gave up after repeated conflicts`);
  return null;
}

/** Adds to the bus counters without losing concurrent changes. */
async function adjustBusCounts(
  client: DataClient,
  busId: string,
  tripId: string,
  delta: { onBoard?: number; boarded?: number },
) {
  type Loc = Schema['BusLocation']['type'];
  return updateWithRetry<Loc, Loc>(
    client,
    'BusLocation',
    async () => (await client.models.BusLocation.get({ busId })).data,
    (loc) =>
      loc.tripId !== tripId
        ? null
        : {
            input: {
              busId,
              onBoardCount: Math.max(0, (loc.onBoardCount ?? 0) + (delta.onBoard ?? 0)),
              boardedCount: Math.max(0, (loc.boardedCount ?? 0) + (delta.boarded ?? 0)),
            },
            condition: {
              and: [
                condEq('tripId', loc.tripId),
                condEq('onBoardCount', loc.onBoardCount),
                condEq('boardedCount', loc.boardedCount),
              ],
            },
          },
  );
}

type Page<T> = { data: T[] | null; nextToken?: string | null };

/** Reads every page; single-page reads silently stop at the service's page size. */
async function listAll<T>(fetchPage: (nextToken?: string) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let token: string | undefined;
  for (let page = 0; page < 100; page++) {
    const res = await fetchPage(token);
    items.push(...(res.data ?? []));
    token = res.nextToken ?? undefined;
    if (!token) break;
  }
  return items;
}

const listTripsForBus = (client: DataClient, busId: string) =>
  listAll((nextToken) => client.models.Trip.listTripByBusId({ busId }, { nextToken }));

const listLogsForStudent = (client: DataClient, studentId: string) =>
  listAll((nextToken) =>
    client.models.AttendanceLog.listAttendanceLogByStudentId({ studentId }, { nextToken }),
  );

const listLogsForTrip = (client: DataClient, tripId: string) =>
  listAll((nextToken) =>
    client.models.AttendanceLog.listAttendanceLogByTripId({ tripId }, { nextToken }),
  );

const isOpenTrip = (t: { status?: string | null } | null | undefined) =>
  t?.status === 'active' || t?.status === 'sos';

/** The bus's active trip, found from its live location record instead of scanning history. */
async function getActiveTrip(client: DataClient, busId: string) {
  const { data: loc } = await client.models.BusLocation.get({ busId });
  if (loc?.tripId) {
    const { data: trip } = await client.models.Trip.get({ id: loc.tripId });
    if (trip?.busId === busId && isOpenTrip(trip)) return trip;
  }
  return null;
}

/** Deterministic ride id: a second create for the same ride fails instead of duplicating. */
function rideId(tripId: string, studentLoginId: string, seq = 1): string {
  return `ride_${tripId}_${studentLoginId}_${seq}`;
}

function isConflictError(errors: Array<{ message?: string; errorType?: string }> | undefined) {
  if (!errors?.length) return false;
  const result = toCondResult(errors);
  return !result.ok && result.conflict;
}

async function getSigningKey(
  client: ReturnType<typeof generateClient<Schema>>,
): Promise<string> {
  if (cachedSigningKey) return cachedSigningKey;

  const { data: existing } = await client.models.SystemSecret.get({
    keyId: 'SESSION_SIGNING_KEY',
  });
  if (existing?.secretValue) {
    cachedSigningKey = existing.secretValue;
    return existing.secretValue;
  }

  const generated = randomBytes(32).toString('hex');
  try {
    await client.models.SystemSecret.create({
      keyId: 'SESSION_SIGNING_KEY',
      secretValue: generated,
    });
    cachedSigningKey = generated;
    return generated;
  } catch {
    const { data: raceWinner } = await client.models.SystemSecret.get({
      keyId: 'SESSION_SIGNING_KEY',
    });
    const resolvedKey = raceWinner?.secretValue || generated;
    cachedSigningKey = resolvedKey;
    return resolvedKey;
  }
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function hashPinNode(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const computedHex = createHash('sha256')
    .update(`${salt}:${pin.trim()}`)
    .digest('hex');
  return `v1$${salt}$${computedHex}`;
}

function verifyPinHash(pin: string, storedHash: string): boolean {
  if (!storedHash.startsWith('v1$')) {
    return false;
  }
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  const computedHex = createHash('sha256')
    .update(`${salt}:${pin}`)
    .digest('hex');
  return safeEqualHex(computedHex, expectedHex);
}

function signSessionToken(payload: SessionPayload, signingKey: string): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHmac('sha256', signingKey)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

function verifySessionToken(
  token: string | undefined,
  signingKey: string,
): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, sig] = parts;

  const expectedSig = createHmac('sha256', signingKey)
    .update(encodedPayload)
    .digest('base64url');
  if (!safeEqualHex(sig, expectedSig)) return null;

  try {
    const decoded = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as SessionPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!decoded.exp || decoded.exp < nowSec) return null;
    if (!decoded.sub || !decoded.loginId || !decoded.role) return null;
    return decoded;
  } catch {
    return null;
  }
}

function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function toIstDateKey(isoOrNow?: string | null): string {
  const ms = isoOrNow ? Date.parse(isoOrNow) : Date.now();
  const safeMs = Number.isNaN(ms) ? Date.now() : ms;
  // Offset +05:30 IST so morning campus trips match local calendar day
  return new Date(safeMs + 19800000).toISOString().slice(0, 10);
}

function normalizeTripDirection(raw: unknown): 'to_campus' | 'to_home' {
  const clean = String(raw ?? '').trim().toLowerCase();
  return clean === 'to_home' ? 'to_home' : 'to_campus';
}

function normalizeSosCategory(raw: unknown): 'medical' | 'accident' | 'mechanical' {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (clean === 'accident' || clean === 'mechanical') return clean;
  return 'medical';
}

function sosCategoryLabel(cat: string): string {
  if (cat === 'accident') return 'Accident Alert';
  if (cat === 'mechanical') return 'Mechanical Breakdown';
  return 'Medical Emergency';
}

function isFeeCurrentlyValid(
  profile: { feePaid?: boolean | null; feeValidUntil?: string | null },
  bus?: { allowUnpaidUntil?: string | null } | null,
): { isPermanentValid: boolean; isBusOverrideActive: boolean; canBoard: boolean } {
  const hasFeePaid = profile.feePaid !== false;
  const validUntilMs = profile.feeValidUntil ? Date.parse(profile.feeValidUntil) : Number.NaN;
  const notExpired =
    !profile.feeValidUntil || (!Number.isNaN(validUntilMs) && validUntilMs >= Date.now());
  const isPermanentValid = hasFeePaid && notExpired;

  const overrideMs = bus?.allowUnpaidUntil ? Date.parse(bus.allowUnpaidUntil) : Number.NaN;
  const isBusOverrideActive = !Number.isNaN(overrideMs) && overrideMs > Date.now();

  return {
    isPermanentValid,
    isBusOverrideActive,
    canBoard: isPermanentValid || isBusOverrideActive,
  };
}

function buildDirectionalRoute(
  bus: { stopsJson?: string | null; routePolylineJson?: string | null } | null | undefined,
  direction: 'to_campus' | 'to_home',
): { stopsJson: string | null; routePolylineJson: string | null; terminalName: string | null } {
  let stopsJson: string | null = bus?.stopsJson ?? null;
  let routePolylineJson: string | null = bus?.routePolylineJson ?? null;
  let terminalName: string | null = null;

  if (stopsJson) {
    try {
      const parsed = JSON.parse(stopsJson) as Array<{
        order?: number;
        name?: string;
        lat?: number;
        lng?: number;
      }>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        const ordered = direction === 'to_home' ? [...parsed].reverse() : [...parsed];
        const reindexed = ordered.map((s, idx) => ({ ...s, order: idx + 1 }));
        stopsJson = JSON.stringify(reindexed);
        terminalName = reindexed[reindexed.length - 1]?.name ?? null;
      }
    } catch {
      // keep raw stopsJson
    }
  }

  if (routePolylineJson && direction === 'to_home') {
    try {
      const pts = JSON.parse(routePolylineJson) as unknown[];
      if (Array.isArray(pts) && pts.length > 0) {
        routePolylineJson = JSON.stringify([...pts].reverse());
      }
    } catch {
      // keep raw routePolylineJson
    }
  }

  return { stopsJson, routePolylineJson, terminalName };
}

type PathPoint = [number, number];

function parsePath(raw: string | null | undefined): PathPoint[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter(
          (p): p is PathPoint =>
            Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number',
        )
      : [];
  } catch {
    return [];
  }
}

/** Appends a point (about 1 m precision), halving older points to stay under the size cap. */
function appendPathPoint(path: PathPoint[], lat: number, lng: number): PathPoint[] {
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  let next = [...path, [round(lat), round(lng)] as PathPoint];
  if (next.length > MAX_PATH_POINTS) {
    const last = next[next.length - 1];
    next = next.filter((_, idx) => idx % 2 === 0);
    if (next[next.length - 1] !== last) next.push(last);
  }
  return next;
}

/** Name of the nearest route stop within STOP_MATCH_METERS, or null when off-route. */
function nearestStopName(stopsJson: string | null | undefined, lat: number, lng: number) {
  let best: { name: string; meters: number } | null = null;
  try {
    const stops = JSON.parse(stopsJson ?? '[]') as Array<{ name?: string; lat?: number; lng?: number }>;
    for (const s of Array.isArray(stops) ? stops : []) {
      if (typeof s.lat !== 'number' || typeof s.lng !== 'number') continue;
      const meters = haversineMeters(lat, lng, s.lat, s.lng);
      if (meters <= STOP_MATCH_METERS && (!best || meters < best.meters)) {
        best = { name: String(s.name ?? '').trim() || 'Stop', meters };
      }
    }
  } catch {
    // malformed stops: treat as off-route
  }
  return best?.name ?? null;
}

function isValidCoordinate(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

async function handleMobileLogin(
  client: ReturnType<typeof generateClient<Schema>>,
  args: Record<string, unknown>,
) {
  const loginId = String(args.loginId ?? '').trim();
  const pin = String(args.pin ?? '').trim();
  const role = String(args.role ?? '').trim().toLowerCase();

  if (!loginId || !pin || !['driver', 'student', 'parent'].includes(role)) {
    return { success: false, message: 'Login ID, PIN, and valid role are required.' };
  }

  let { data: profiles } = await client.models.UserProfile.listUserProfileByLoginId({
    loginId,
  });
  if (!profiles || profiles.length === 0) {
    // Fallback for mobile auto-capitalization mismatches against stored loginId
    const targetLower = loginId.toLowerCase();
    const allProfiles = await listAll((nextToken) =>
      client.models.UserProfile.list({ limit: 1000, nextToken }),
    );
    profiles = allProfiles.filter(
      (p) => p.loginId.trim().toLowerCase() === targetLower,
    );
  }

  const user = profiles?.find((p) => p.role === role) ?? profiles?.[0];
  if (!user || user.role !== role) {
    return { success: false, message: 'Invalid login ID or role.' };
  }

  if (user.lockedUntil) {
    const lockedMs = Date.parse(user.lockedUntil);
    if (!Number.isNaN(lockedMs) && lockedMs > Date.now()) {
      const remainingSec = Math.ceil((lockedMs - Date.now()) / 1000);
      return {
        success: false,
        message: `Account temporarily locked due to failed attempts. Try again in ${remainingSec}s.`,
      };
    }
  }

  if (!verifyPinHash(pin, user.pinHash)) {
    const nextAttempts = (user.failedAttempts ?? 0) + 1;
    const lockedUntil =
      nextAttempts >= MAX_FAILED_ATTEMPTS
        ? new Date(Date.now() + LOCKOUT_MS).toISOString()
        : null;
    await client.models.UserProfile.update({
      userId: user.userId,
      failedAttempts: nextAttempts >= MAX_FAILED_ATTEMPTS ? 0 : nextAttempts,
      lockedUntil,
    });
    return {
      success: false,
      message: lockedUntil
        ? 'Too many failed PIN attempts. Account locked for 5 minutes.'
        : 'Invalid PIN. Please check your credentials.',
    };
  }

  if ((user.failedAttempts ?? 0) > 0 || user.lockedUntil) {
    await client.models.UserProfile.update({
      userId: user.userId,
      failedAttempts: 0,
      lockedUntil: null,
    });
  }

  let effectiveBusId = (user.assignedBusId ?? '').trim();
  let wardProfile: {
    loginId: string;
    fullName: string;
    assignedBusId: string;
    feePaid: boolean;
    feeValidUntil: string | null;
    pickupStopJson: string | null;
    dropStopJson: string | null;
  } | null = null;

  let wardUserRecord: { feePaid?: boolean | null; feeValidUntil?: string | null } | null = null;
  if (role === 'parent' && user.parentOfStudentId) {
    let { data: wardMatches } = await client.models.UserProfile.listUserProfileByLoginId({
      loginId: user.parentOfStudentId,
    });
    if (!wardMatches || wardMatches.length === 0) {
      const targetLower = user.parentOfStudentId.trim().toLowerCase();
      const allProfiles = await listAll((nextToken) =>
        client.models.UserProfile.list({ limit: 1000, nextToken }),
      );
      wardMatches = allProfiles.filter(
        (p) => p.loginId.trim().toLowerCase() === targetLower,
      );
    }
    const ward = wardMatches?.[0];
    if (ward) {
      effectiveBusId = (ward.assignedBusId ?? '').trim() || effectiveBusId;
      wardUserRecord = ward;
      wardProfile = {
        loginId: ward.loginId,
        fullName: ward.fullName,
        assignedBusId: effectiveBusId,
        feePaid: ward.feePaid ?? true,
        feeValidUntil: ward.feeValidUntil ?? null,
        pickupStopJson: ward.pickupStopJson ?? null,
        dropStopJson: ward.dropStopJson ?? null,
      };
    }
  }

  if (!effectiveBusId) {
    return {
      success: false,
      message: 'No bus is assigned to this account. Contact your transport coordinator.',
    };
  }

  const { data: bus } = await client.models.Bus.get({ busId: effectiveBusId });
  const userFee = isFeeCurrentlyValid(user, bus);
  if (wardProfile && wardUserRecord) {
    wardProfile.feePaid = isFeeCurrentlyValid(wardUserRecord, bus).isPermanentValid;
  }

  const signingKey = await getSigningKey(client);
  const nowSec = Math.floor(Date.now() / 1000);

  const sessionToken = signSessionToken(
    {
      sub: user.userId,
      loginId: user.loginId,
      role: role as 'driver' | 'student' | 'parent',
      busId: effectiveBusId,
      studentId: wardProfile?.loginId ?? (role === 'student' ? user.loginId : undefined),
      iat: nowSec,
      exp: nowSec + SESSION_TTL_SECONDS,
    },
    signingKey,
  );

  return {
    success: true,
    message: 'Authenticated successfully.',
    sessionToken,
    user: {
      userId: user.userId,
      loginId: user.loginId,
      fullName: user.fullName,
      role: user.role,
      phone: user.phone ?? null,
      assignedBusId: effectiveBusId,
      parentOfStudentId: user.parentOfStudentId ?? null,
      feePaid: userFee.isPermanentValid,
      feeValidUntil: user.feeValidUntil ?? null,
      feeReceiptId: user.feeReceiptId ?? null,
      busOverrideActive: userFee.isBusOverrideActive,
      // Null until the in-app privacy notice has been acknowledged
      privacyNoticeAt: user.privacyNoticeAt ?? null,
      // Their stops, for arrival times on the live map
      pickupStopJson: user.pickupStopJson ?? null,
      dropStopJson: user.dropStopJson ?? null,
    },
    bus: bus
      ? {
          busId: bus.busId,
          routeName: bus.routeName,
          destination: bus.destination ?? null,
          stopsJson: bus.stopsJson ?? null,
          routePolylineJson: bus.routePolylineJson ?? null,
          allowUnpaidUntil: bus.allowUnpaidUntil ?? null,
          capacity: bus.capacity ?? 45,
          // Only drivers need the bus HMAC key locally to mint rotating QR codes
          qrSecret: role === 'driver' ? bus.qrSecret : null,
        }
      : null,
    ward: wardProfile,
  };
}

async function handleDriverTripAction(
  client: ReturnType<typeof generateClient<Schema>>,
  args: Record<string, unknown>,
) {
  const signingKey = await getSigningKey(client);
  const session = verifySessionToken(args.sessionToken as string | undefined, signingKey);
  if (!session || session.role !== 'driver') {
    return { success: false, message: 'Unauthorized driver session.' };
  }

  const action = String(args.action ?? '').trim().toLowerCase();
  const busId = session.busId;
  const driverId = session.loginId;

  if (action === 'start') {
    // Close any stale open trips for this bus so orphaned trips cannot linger
    const openTrips = (await listTripsForBus(client, busId)).filter(isOpenTrip);
    const nowIso = new Date().toISOString();
    await Promise.all(
      openTrips.map((t) =>
        client.models.Trip.update({
          id: t.id,
          status: 'completed',
          endedAt: nowIso,
        }),
      ),
    );

    const rawDest = typeof args.destination === 'string' ? args.destination.trim() : '';
    const tripDirection = normalizeTripDirection(args.tripDirection);
    const { data: busRecord } = await client.models.Bus.get({ busId });
    const directionalRoute = buildDirectionalRoute(busRecord, tripDirection);
    const resolvedDestination =
      rawDest || busRecord?.destination || directionalRoute.terminalName || null;

    if (rawDest && busRecord) {
      await client.models.Bus.update({ busId, destination: rawDest });
    }

    const hasStartFix = isValidCoordinate(args.lat, args.lng);
    const { data: createdTrip, errors } = await client.models.Trip.create({
      busId,
      driverId,
      status: 'active',
      destination: resolvedDestination,
      tripDirection,
      distanceKm: 0,
      pathJson: hasStartFix
        ? JSON.stringify(appendPathPoint([], args.lat as number, args.lng as number))
        : null,
      startedAt: nowIso,
    });
    if (errors?.length || !createdTrip) {
      return { success: false, message: 'Failed to create trip record.' };
    }

    const lat = isValidCoordinate(args.lat, args.lng)
      ? (args.lat as number)
      : DEFAULT_CAMPUS_LAT;
    const lng = isValidCoordinate(args.lat, args.lng)
      ? (args.lng as number)
      : DEFAULT_CAMPUS_LNG;

    const locPayload = {
      busId,
      tripId: createdTrip.id,
      lat,
      lng,
      speed: 0,
      heading: 0,
      boardedCount: 0,
      onBoardCount: 0,
      destination: resolvedDestination,
      tripDirection,
      stopsJson: directionalRoute.stopsJson,
      routePolylineJson: directionalRoute.routePolylineJson,
      tripStatus: 'active',
      sosCategory: null,
      sosTriggerSource: null,
      sosReporterCount: 0,
      buzzerAlertId: null,
      buzzerTarget: null,
      buzzerMessage: null,
      buzzerTriggeredAt: null,
    };

    const { data: existingLoc } = await client.models.BusLocation.get({ busId });
    const locWrite = existingLoc
      ? await client.models.BusLocation.update(locPayload)
      : await client.models.BusLocation.create(locPayload);
    if (locWrite.errors?.length) {
      return {
        success: false,
        message: `Failed to publish live bus location: ${locWrite.errors[0].message}`,
      };
    }

    return {
      success: true,
      tripId: createdTrip.id,
      status: 'active',
      destination: resolvedDestination,
      tripDirection,
      stopsJson: directionalRoute.stopsJson,
      routePolylineJson: directionalRoute.routePolylineJson,
      startedAt: nowIso,
      boardedCount: 0,
    };
  }

  if (action === 'roster') {
    return driverRoster(client, busId, String(args.tripId ?? '').trim() || null);
  }

  const tripId = String(args.tripId ?? '').trim();
  if (!tripId) {
    return { success: false, message: 'tripId is required.' };
  }

  const { data: trip } = await client.models.Trip.get({ id: tripId });
  if (!trip || trip.busId !== busId) {
    return { success: false, message: 'Trip not found for assigned bus.' };
  }

  if (action === 'mark_on' || action === 'mark_off') {
    if (!isOpenTrip(trip)) {
      return { success: false, message: 'This trip has already ended.' };
    }
    return driverMarkPassenger(client, {
      busId,
      tripId,
      studentLoginId: String(args.studentLoginId ?? '').trim(),
      on: action === 'mark_on',
    });
  }

  if (action === 'location') {
    if (trip.status === 'completed') {
      return {
        success: false,
        tripStatus: 'completed',
        message: 'Trip was ended by dispatch.',
      };
    }
    if (!isValidCoordinate(args.lat, args.lng)) {
      return { success: false, message: 'Invalid GPS coordinates.' };
    }
    const newLat = args.lat as number;
    const newLng = args.lng as number;
    const rawSpeed = typeof args.speed === 'number' && Number.isFinite(args.speed) ? args.speed : 0;
    const speed = Math.min(Math.max(rawSpeed, 0), 150);
    const heading =
      typeof args.heading === 'number' && Number.isFinite(args.heading)
        ? ((args.heading % 360) + 360) % 360
        : 0;

    const { data: priorLoc } = await client.models.BusLocation.get({ busId });

    let { data: updatedLoc, errors: locErrs } = await client.models.BusLocation.update({
      busId,
      tripId,
      lat: newLat,
      lng: newLng,
      speed,
      heading,
      tripStatus: trip.status,
    });

    if (locErrs?.length || !updatedLoc) {
      const created = await client.models.BusLocation.create({
        busId,
        tripId,
        lat: newLat,
        lng: newLng,
        speed,
        heading,
        boardedCount: priorLoc?.boardedCount ?? 0,
        destination: trip.destination ?? null,
        tripDirection: trip.tripDirection ?? null,
        tripStatus: trip.status,
      });
      updatedLoc = created.data;
    }

    // Measure from the last recorded point, not the last ping, so slow driving still adds up
    const path = parsePath(trip.pathJson);
    const lastPoint = path[path.length - 1];
    const stepMeters = lastPoint
      ? haversineMeters(lastPoint[0], lastPoint[1], newLat, newLng)
      : 0;
    if (!lastPoint || stepMeters >= MIN_PATH_STEP_METERS) {
      const countsTowardDistance = lastPoint && stepMeters <= MAX_PATH_STEP_METERS;
      const prevKm = trip.distanceKm ?? 0;
      await client.models.Trip.update({
        id: tripId,
        pathJson: JSON.stringify(appendPathPoint(path, newLat, newLng)),
        ...(countsTowardDistance && {
          distanceKm: Math.round((prevKm + stepMeters / 1000) * 1000) / 1000,
        }),
      });
    }

    return {
      success: true,
      tripStatus: trip.status,
      destination: updatedLoc?.destination ?? trip.destination ?? null,
      boardedCount: updatedLoc?.boardedCount ?? 0,
      onBoardCount: updatedLoc?.onBoardCount ?? 0,
      buzzerAlertId: updatedLoc?.buzzerAlertId ?? null,
      buzzerTarget: updatedLoc?.buzzerTarget ?? null,
      buzzerMessage: updatedLoc?.buzzerMessage ?? null,
      buzzerTriggeredAt: updatedLoc?.buzzerTriggeredAt ?? null,
    };
  }

  if (action === 'destination') {
    if (trip.status === 'completed') {
      return { success: false, message: 'Cannot update destination on a completed trip.' };
    }
    const nextDest = String(args.destination ?? '').trim();
    if (!nextDest) {
      return { success: false, message: 'Destination cannot be empty.' };
    }
    await client.models.Trip.update({ id: tripId, destination: nextDest });
    await client.models.Bus.update({ busId, destination: nextDest });
    const { data: existingLoc } = await client.models.BusLocation.get({ busId });
    if (existingLoc) {
      await client.models.BusLocation.update({ busId, destination: nextDest });
    }
    return {
      success: true,
      tripStatus: trip.status,
      destination: nextDest,
    };
  }

  if (action === 'sos') {
    if (trip.status === 'completed') {
      return { success: false, message: 'Cannot trigger SOS on a completed trip.' };
    }
    const sosCategory = normalizeSosCategory(args.sosCategory);
    const buzzerAlertId = `buz_${randomBytes(6).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const msg = `Driver triggered ${sosCategoryLabel(sosCategory)} on ${busId}.`;

    await client.models.Trip.update({
      id: tripId,
      status: 'sos',
      sosCategory,
      sosTriggerSource: 'driver',
      buzzerAlertId,
      buzzerTriggeredAt: nowIso,
    });
    const { data: existingLoc } = await client.models.BusLocation.get({ busId });
    if (existingLoc) {
      await client.models.BusLocation.update({
        busId,
        tripStatus: 'sos',
        sosCategory,
        sosTriggerSource: 'driver',
        buzzerAlertId,
        buzzerTarget: 'passengers',
        buzzerMessage: msg,
        buzzerTriggeredAt: nowIso,
      });
    }
    return { success: true, tripStatus: 'sos', sosCategory, buzzerAlertId };
  }

  if (action === 'end') {
    const endedAt = new Date().toISOString();
    const endReason = args.endReason === 'breakdown' ? 'breakdown' : null;
    await client.models.Trip.update({
      id: tripId,
      status: 'completed',
      endedAt,
      endReason,
    });
    const { data: existingLoc } = await client.models.BusLocation.get({ busId });
    if (existingLoc && existingLoc.tripId === tripId) {
      // Anyone still on board is dropped where the trip ended. On trips home everyone
      // should scan off, so a missing scan is flagged for follow-up.
      const rides = await listLogsForTrip(client, tripId);
      const { data: endBus } = await client.models.Bus.get({ busId });
      // Breakdown: everyone leaves here and boards the replacement bus, so it is not a missed scan
      const method = endReason
        ? 'breakdown'
        : trip.tripDirection === 'to_home'
        ? 'missed_scan'
        : 'trip_end';
      await Promise.all(
        rides
          .filter((r) => !r.alightedAt)
          .map((r) =>
            closeRide(client, r.id, {
              at: endedAt,
              lat: existingLoc.lat,
              lng: existingLoc.lng,
              stopName: nearestStopName(endBus?.stopsJson, existingLoc.lat, existingLoc.lng),
              method,
            }),
          ),
      );
      // Recount from the ride records, which are the source of truth for the counters
      await client.models.BusLocation.update({
        busId,
        speed: 0,
        tripStatus: 'completed',
        boardedCount: rides.length,
        onBoardCount: 0,
      });
    }
    return {
      success: true,
      tripStatus: 'completed',
      startedAt: trip.startedAt ?? null,
      endedAt,
    };
  }

  return { success: false, message: 'Unsupported trip action.' };
}

async function findStudentByLoginId(client: DataClient, loginId: string) {
  const { data } = await client.models.UserProfile.listUserProfileByLoginId({ loginId });
  return (data ?? []).find((u) => u.role === 'student') ?? null;
}

type RosterEntry = {
  loginId: string;
  fullName: string;
  pickupStop: string | null;
  dropStop: string | null;
  status: 'waiting' | 'on_board' | 'got_off';
  isGuest: boolean;
  boardedAt: string | null;
  boardStopName: string | null;
  alightedAt: string | null;
  alightStopName: string | null;
  alightMethod: string | null;
};

/** Passengers assigned to the bus, plus guests riding this trip, with their status. */
async function driverRoster(client: DataClient, busId: string, tripId: string | null) {
  const assigned = (
    await listAll((nextToken) =>
      client.models.UserProfile.list({
        filter: { assignedBusId: { eq: busId } },
        limit: 1000,
        nextToken,
      }),
    )
  ).filter((u) => u.role === 'student');
  const rides = tripId ? await listLogsForTrip(client, tripId) : [];
  const latest = new Map<string, RideRecord>();
  for (const r of [...rides].sort((a, b) => (a.scannedAt ?? '').localeCompare(b.scannedAt ?? ''))) {
    latest.set(r.studentId, r);
  }
  const stopName = (raw?: string | null) => {
    try {
      return raw ? (JSON.parse(raw) as { name?: string }).name ?? null : null;
    } catch {
      return null;
    }
  };
  const entry = (
    loginId: string,
    fullName: string,
    ride: RideRecord | undefined,
    profile?: { pickupStopJson?: string | null; dropStopJson?: string | null },
  ): RosterEntry => ({
    loginId,
    fullName,
    pickupStop: stopName(profile?.pickupStopJson),
    dropStop: stopName(profile?.dropStopJson),
    status: !ride ? 'waiting' : ride.alightedAt ? 'got_off' : 'on_board',
    isGuest: Boolean(ride?.isGuest),
    boardedAt: ride?.scannedAt ?? null,
    boardStopName: ride?.boardStopName ?? null,
    alightedAt: ride?.alightedAt ?? null,
    alightStopName: ride?.alightStopName ?? null,
    alightMethod: ride?.alightMethod ?? null,
  });

  const assignedIds = new Set(assigned.map((u) => u.loginId));
  const passengers = [
    ...assigned.map((u) => entry(u.loginId, u.fullName, latest.get(u.loginId), u)),
    ...[...latest.values()]
      .filter((r) => !assignedIds.has(r.studentId))
      .map((r) => entry(r.studentId, r.studentName, r)),
  ].sort((a, b) => a.fullName.localeCompare(b.fullName));

  return { success: true, tripId, passengers };
}

/** Driver marks a passenger on or off (dead phone, no data, or forgot to scan). */
async function driverMarkPassenger(
  client: DataClient,
  p: { busId: string; tripId: string; studentLoginId: string; on: boolean },
) {
  const student = p.studentLoginId ? await findStudentByLoginId(client, p.studentLoginId) : null;
  if (!student) return { success: false, message: 'Passenger not found.' };

  const [{ data: bus }, { data: loc }, myRides] = await Promise.all([
    client.models.Bus.get({ busId: p.busId }),
    client.models.BusLocation.get({ busId: p.busId }),
    listLogsForStudent(client, student.loginId),
  ]);
  if (!bus) return { success: false, message: 'Bus not registered in fleet.' };
  const lat = loc?.tripId === p.tripId ? loc.lat : null;
  const lng = loc?.tripId === p.tripId ? loc.lng : null;
  const nowIso = new Date().toISOString();
  const openHere = myRides.find((r) => r.tripId === p.tripId && !r.alightedAt);

  if (!p.on) {
    if (!openHere) return { success: false, message: `${student.fullName} is not on board.` };
    const stopName = lat !== null && lng !== null ? nearestStopName(bus.stopsJson, lat, lng) : null;
    if (await closeRide(client, openHere.id, { at: nowIso, lat, lng, stopName, method: 'driver' })) {
      await adjustBusCounts(client, p.busId, p.tripId, { onBoard: -1 });
    }
    return {
      success: true,
      message: `${student.fullName} marked off${stopName ? ` at ${stopName}` : ''}.`,
    };
  }

  if (openHere) return { success: false, message: `${student.fullName} is already on board.` };
  const feeCheck = isFeeCurrentlyValid(student, bus);
  if (!feeCheck.canBoard) {
    return { success: false, message: `${student.fullName}'s transit fee is pending or expired.` };
  }
  const boarding = await boardRide(client, {
    student,
    bus,
    tripId: p.tripId,
    lat,
    lng,
    nowIso,
    boardMethod: 'driver',
    unpaidOverride: !feeCheck.isPermanentValid && feeCheck.isBusOverrideActive,
    myRides,
  });
  if (!boarding.ok) return { success: false, message: boarding.message };
  return {
    success: true,
    message: `${student.fullName} marked on board${boarding.isGuest ? ' (guest)' : ''}.`,
    onBoardCount: boarding.onBoard,
    overCapacity: boarding.onBoard > boarding.capacity,
  };
}

async function handleVerifyStudentBoarding(
  client: ReturnType<typeof generateClient<Schema>>,
  args: Record<string, unknown>,
) {
  const signingKey = await getSigningKey(client);
  const session = verifySessionToken(args.sessionToken as string | undefined, signingKey);
  if (!session || session.role !== 'student') {
    return { success: false, message: 'Unauthorized student session.' };
  }

  const { data: student } = await client.models.UserProfile.get({ userId: session.sub });
  if (!student) {
    return { success: false, message: 'Student profile not found.' };
  }
  const qrPayload = String(args.qrPayload ?? '').trim();
  const parts = qrPayload.split('|');
  if (parts.length !== 4) {
    return {
      success: false,
      message: 'Invalid QR format. Expected busId|tripId|timestamp|signature.',
    };
  }

  const [qrBusId, qrTripId, qrTimestampStr, qrSignature] = parts;

  const { data: bus } = await client.models.Bus.get({ busId: qrBusId });
  if (!bus) {
    return { success: false, message: 'Bus not registered in fleet.' };
  }

  const rawData = `${qrBusId}|${qrTripId}|${qrTimestampStr}`;
  const expectedSig = createHmac('sha256', bus.qrSecret).update(rawData).digest('hex');
  if (!safeEqualHex(qrSignature, expectedSig)) {
    return {
      success: false,
      message: 'Anti-Proxy Check Failed: Invalid QR signature.',
    };
  }

  const qrTimestamp = Number.parseInt(qrTimestampStr, 10);
  if (Number.isNaN(qrTimestamp)) {
    return { success: false, message: 'Anti-Proxy Check Failed: Malformed QR timestamp.' };
  }

  const nowEpoch = Math.floor(Date.now() / 1000);
  const ageSeconds = nowEpoch - qrTimestamp;
  if (ageSeconds > MAX_QR_AGE_SECONDS || ageSeconds < -5) {
    return {
      success: false,
      message: `QR code expired (${ageSeconds}s old). Scan the bus QR again.`,
    };
  }

  const { data: trip } = await client.models.Trip.get({ id: qrTripId });
  if (!trip || trip.busId !== qrBusId || !isOpenTrip(trip)) {
    return { success: false, message: 'Trip is not active or has already ended.' };
  }

  // Proximity is always enforced, for getting on and off; the legacy bypassGpsCheck is ignored
  const { data: busLoc } = await client.models.BusLocation.get({ busId: qrBusId });
  const scanLat: number | null = isValidCoordinate(args.scanLat, args.scanLng)
    ? (args.scanLat as number)
    : null;
  const scanLng: number | null = isValidCoordinate(args.scanLat, args.scanLng)
    ? (args.scanLng as number)
    : null;
  if (scanLat === null || scanLng === null) {
    return {
      success: false,
      message: 'Location Error: Valid student GPS coordinates are required to scan.',
    };
  }
  if (!busLoc) {
    return { success: false, message: 'Live bus GPS location unavailable.' };
  }
  const distance = haversineMeters(scanLat, scanLng, busLoc.lat, busLoc.lng);
  if (distance > MAX_BOARDING_DISTANCE_METERS) {
    return {
      success: false,
      message: `Anti-Proxy Check Failed: You are ${distance.toFixed(1)}m from the bus (> 50m radius).`,
    };
  }

  const nowIso = new Date().toISOString();
  const stopHere = nearestStopName(bus.stopsJson, scanLat, scanLng);
  const myRides = await listLogsForStudent(client, student.loginId);
  const openRides = myRides.filter((r) => !r.alightedAt);
  const rideHere = openRides.find((r) => r.tripId === qrTripId);

  // Already on this bus: this scan gets them off
  if (rideHere) {
    const rideSeconds = (Date.now() - Date.parse(rideHere.scannedAt ?? nowIso)) / 1000;
    if (rideSeconds < MIN_RIDE_SECONDS) {
      return {
        success: false,
        action: 'too_soon',
        message: 'You boarded less than 2 minutes ago. Scan again when you get off.',
      };
    }
    if (args.confirmAlight !== true) {
      return {
        success: false,
        action: 'confirm_alight',
        needsConfirmation: true,
        stopName: stopHere,
        busId: qrBusId,
        message: stopHere ? `Get off here? Near ${stopHere}.` : 'Get off here?',
      };
    }
    const closed = await closeRide(client, rideHere.id, {
      at: nowIso,
      lat: scanLat,
      lng: scanLng,
      stopName: stopHere,
      method: 'scan',
    });
    if (closed) {
      await adjustBusCounts(client, qrBusId, qrTripId, { onBoard: -1 });
    }
    return {
      success: true,
      action: 'alighted',
      message: stopHere ? `Got off at ${stopHere}.` : 'Got off. Drop-off recorded.',
      tripId: qrTripId,
      busId: qrBusId,
      studentId: student.loginId,
      studentName: student.fullName,
      boardedAt: rideHere.scannedAt ?? null,
      boardStopName: rideHere.boardStopName ?? null,
      alightedAt: nowIso,
      stopName: stopHere,
    };
  }

  // A confirmed "get off" never boards: a repeated confirmation (double tap or network retry)
  // arrives after the first one already ended the ride
  if (args.confirmAlight === true) {
    const lastHere = myRides
      .filter((r) => r.tripId === qrTripId && r.alightedAt)
      .sort((x, y) => (y.alightedAt ?? '').localeCompare(x.alightedAt ?? ''))[0];
    return {
      success: true,
      action: 'alighted',
      message: 'Drop-off already recorded.',
      tripId: qrTripId,
      busId: qrBusId,
      studentId: student.loginId,
      studentName: student.fullName,
      boardedAt: lastHere?.scannedAt ?? null,
      alightedAt: lastHere?.alightedAt ?? nowIso,
      stopName: lastHere?.alightStopName ?? stopHere,
    };
  }

  // Boarding: fee rules apply only when getting on
  const feeCheck = isFeeCurrentlyValid(student, bus);
  if (!feeCheck.canBoard) {
    return {
      success: false,
      message:
        'Boarding Denied: Transit fee pending or expired. Clear dues or request Admin grace approval.',
    };
  }

  const boarding = await boardRide(client, {
    student,
    bus,
    tripId: qrTripId,
    lat: scanLat,
    lng: scanLng,
    nowIso,
    boardMethod: 'scan',
    unpaidOverride: !feeCheck.isPermanentValid && feeCheck.isBusOverrideActive,
    myRides,
  });
  if (!boarding.ok) return { success: false, message: boarding.message };
  const { isGuest, onBoard, capacity } = boarding;

  return {
    success: true,
    action: 'boarded',
    message: isGuest
      ? `Boarded ${qrBusId} as a guest (your bus is ${student.assignedBusId}).`
      : 'Boarding Verified! Attendance logged securely.',
    tripId: qrTripId,
    busId: qrBusId,
    studentId: student.loginId,
    studentName: student.fullName,
    boardedAt: nowIso,
    stopName: stopHere,
    isGuest,
    onBoardCount: onBoard,
    capacity,
    overCapacity: onBoard > capacity,
  };
}

type RideClose = {
  at: string;
  lat: number | null;
  lng: number | null;
  stopName: string | null;
  method: string;
};

/** Ends a ride once; returns false if it was already closed by another request. */
async function closeRide(client: DataClient, rideRecordId: string, close: RideClose) {
  const res = await updateIf<{ id: string }>(
    client,
    'AttendanceLog',
    {
      id: rideRecordId,
      alightedAt: close.at,
      alightLat: close.lat,
      alightLng: close.lng,
      alightStopName: close.stopName,
      alightMethod: close.method,
    },
    { alightedAt: { attributeExists: false } },
  );
  if (!res.ok && !res.conflict) console.error('closeRide failed:', res.message);
  return res.ok;
}

type RideRecord = Schema['AttendanceLog']['type'];

type BoardOutcome =
  | { ok: true; isGuest: boolean; stopName: string | null; onBoard: number; capacity: number }
  | { ok: false; message: string };

/**
 * Starts a ride on a trip: closes any ride still open on another bus (as a transfer, or as
 * ended if that trip is over), creates the ride once, and updates the bus counters.
 * Used by QR scans and by the driver's manual "Mark on board".
 */
async function boardRide(
  client: DataClient,
  p: {
    student: Schema['UserProfile']['type'];
    bus: Schema['Bus']['type'];
    tripId: string;
    lat: number | null;
    lng: number | null;
    nowIso: string;
    boardMethod: 'scan' | 'driver';
    unpaidOverride: boolean;
    myRides: RideRecord[];
  },
): Promise<BoardOutcome> {
  const { student, bus, tripId, lat, lng, nowIso } = p;
  const stopName = lat !== null && lng !== null ? nearestStopName(bus.stopsJson, lat, lng) : null;

  for (const other of p.myRides.filter((r) => !r.alightedAt && r.tripId !== tripId)) {
    const { data: otherTrip } = await client.models.Trip.get({ id: other.tripId });
    if (isOpenTrip(otherTrip)) {
      const { data: otherBus } = await client.models.Bus.get({ busId: other.busId });
      if (
        await closeRide(client, other.id, {
          at: nowIso,
          lat,
          lng,
          stopName:
            lat !== null && lng !== null ? nearestStopName(otherBus?.stopsJson, lat, lng) : null,
          method: 'transfer',
        })
      ) {
        await adjustBusCounts(client, other.busId, other.tripId, { onBoard: -1 });
      }
    } else {
      await closeRide(client, other.id, {
        at: otherTrip?.endedAt ?? nowIso,
        lat: null,
        lng: null,
        stopName: null,
        method: 'trip_end',
      });
    }
  }

  const isGuest = Boolean(student.assignedBusId) && student.assignedBusId !== bus.busId;
  const seq = p.myRides.filter((r) => r.tripId === tripId).length + 1;
  const { data: created, errors } = await client.models.AttendanceLog.create({
    id: rideId(tripId, student.loginId, seq),
    tripId,
    busId: bus.busId,
    studentId: student.loginId,
    studentName: student.fullName,
    scanLat: lat,
    scanLng: lng,
    scannedAt: nowIso,
    boardStopName: stopName,
    boardMethod: p.boardMethod,
    unpaidOverride: p.unpaidOverride,
    markedByAdmin: false,
    isGuest,
    assignedBusId: student.assignedBusId ?? null,
  });
  if (isConflictError(errors)) {
    // A simultaneous request already created this ride
    return { ok: false, message: `Duplicate Boarding: Already boarded for Trip ${tripId}.` };
  }
  if (errors?.length || !created) {
    return { ok: false, message: `Failed to record boarding: ${errors?.[0]?.message ?? 'Database error.'}` };
  }

  const loc = await adjustBusCounts(client, bus.busId, tripId, { onBoard: 1, boarded: 1 });
  return {
    ok: true,
    isGuest,
    stopName,
    onBoard: loc?.onBoardCount ?? 0,
    capacity: bus.capacity ?? 45,
  };
}

function rideSummary(r: RideRecord, trip?: { tripDirection?: string | null; status?: string | null } | null) {
  return {
    rideId: r.id,
    tripId: r.tripId,
    busId: r.busId,
    tripDirection: trip?.tripDirection ?? null,
    tripStatus: trip?.status ?? null,
    boardedAt: r.scannedAt ?? null,
    boardStopName: r.boardStopName ?? null,
    alightedAt: r.alightedAt ?? null,
    alightStopName: r.alightStopName ?? null,
    alightMethod: r.alightMethod ?? null,
    isGuest: Boolean(r.isGuest),
    markedByAdmin: Boolean(r.markedByAdmin),
  };
}

/** Today's rides for a passenger on any bus, newest first, with their trips. */
async function ridesToday(client: DataClient, studentLoginId: string) {
  const todayKey = toIstDateKey();
  const rides = (await listLogsForStudent(client, studentLoginId))
    .filter((r) => r.scannedAt && toIstDateKey(r.scannedAt) === todayKey)
    .sort((a, b) => (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''));
  const trips = new Map<string, Schema['Trip']['type'] | null>();
  await Promise.all(
    [...new Set(rides.map((r) => r.tripId))].map(async (id) => {
      trips.set(id, (await client.models.Trip.get({ id })).data);
    }),
  );
  return rides.map((r) => ({ ride: r, trip: trips.get(r.tripId) ?? null }));
}

async function handlePassengerRideStatus(client: DataClient, args: Record<string, unknown>) {
  const signingKey = await getSigningKey(client);
  const session = verifySessionToken(args.sessionToken as string | undefined, signingKey);
  if (!session || session.role !== 'student') {
    return { success: false, message: 'Unauthorized passenger session.' };
  }
  const today = await ridesToday(client, session.loginId);
  const current = today.find(({ ride, trip }) => !ride.alightedAt && isOpenTrip(trip));
  return {
    success: true,
    currentRide: current ? rideSummary(current.ride, current.trip) : null,
    todayRides: today.map(({ ride, trip }) => rideSummary(ride, trip)),
  };
}

async function handleGetParentWardStatus(
  client: ReturnType<typeof generateClient<Schema>>,
  args: Record<string, unknown>,
) {
  const signingKey = await getSigningKey(client);
  const session = verifySessionToken(args.sessionToken as string | undefined, signingKey);
  if (!session || session.role !== 'parent') {
    return { success: false, message: 'Unauthorized parent session.' };
  }

  const { data: parent } = await client.models.UserProfile.get({ userId: session.sub });
  if (!parent || !parent.parentOfStudentId) {
    return { success: false, message: 'No linked student found for this parent.' };
  }

  const { data: wardMatches } = await client.models.UserProfile.listUserProfileByLoginId({
    loginId: parent.parentOfStudentId,
  });
  const ward = wardMatches?.[0];
  if (!ward) {
    return { success: false, message: 'Linked student profile not found.' };
  }

  const assignedBusId = (ward.assignedBusId ?? '').trim();
  if (!assignedBusId) {
    return { success: false, message: 'Linked student has no assigned bus.' };
  }
  const [logs, busTrips, { data: busRecord }, activeTrip] = await Promise.all([
    listLogsForStudent(client, ward.loginId),
    listTripsForBus(client, assignedBusId),
    client.models.Bus.get({ busId: assignedBusId }),
    getActiveTrip(client, assignedBusId),
  ]);

  const wardFee = isFeeCurrentlyValid(ward, busRecord);

  const todayKey = toIstDateKey();
  const sortedLogs = [...logs].sort((a, b) =>
    (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''),
  );
  const relevantLog =
    (activeTrip ? sortedLogs.find((l) => l.tripId === activeTrip.id) : undefined) ??
    sortedLogs.find((l) => l.scannedAt && toIstDateKey(l.scannedAt) === todayKey);

  const todayTrips = [...busTrips]
    .filter((t) => {
      const refIso = t.startedAt ?? t.endedAt;
      return refIso ? toIstDateKey(refIso) === todayKey : false;
    })
    .sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));

  // Rides on any bus today, so a ward who took another bus still shows as boarded
  const wardRidesToday = await ridesToday(client, ward.loginId);
  const currentRide = wardRidesToday.find(({ ride, trip }) => !ride.alightedAt && isOpenTrip(trip));

  const buildLegSummary = (
    trip: (typeof todayTrips)[number] | undefined,
    direction: 'to_campus' | 'to_home',
  ) => {
    const legRide = wardRidesToday.find(
      ({ trip: rideTrip }) => (rideTrip?.tripDirection ?? 'to_campus') === direction,
    )?.ride;
    const rideFields = {
      wardBoarded: Boolean(legRide),
      boardedAt: legRide?.scannedAt ?? null,
      boardStopName: legRide?.boardStopName ?? null,
      alightedAt: legRide?.alightedAt ?? null,
      alightStopName: legRide?.alightStopName ?? null,
      alightMethod: legRide?.alightMethod ?? null,
      rideBusId: legRide?.busId ?? null,
      isGuest: Boolean(legRide?.isGuest),
    };
    if (!trip) {
      return {
        tripId: null,
        direction,
        status: 'not_started',
        destination: null,
        startedAt: null,
        endedAt: null,
        ...rideFields,
      };
    }
    return {
      tripId: trip.id,
      direction,
      status: trip.status,
      destination: trip.destination ?? null,
      startedAt: trip.startedAt ?? null,
      endedAt: trip.endedAt ?? null,
      ...rideFields,
    };
  };

  const explicitCampusTrips = todayTrips.filter((t) => t.tripDirection === 'to_campus');
  const explicitHomeTrips = todayTrips.filter((t) => t.tripDirection === 'to_home');
  const legacyTrips = todayTrips.filter(
    (t) => t.tripDirection !== 'to_campus' && t.tripDirection !== 'to_home',
  );

  const campusTripRecord =
    explicitCampusTrips[explicitCampusTrips.length - 1] ?? legacyTrips[0];
  const homeTripRecord =
    explicitHomeTrips[explicitHomeTrips.length - 1] ??
    (legacyTrips.length > 1 ? legacyTrips[legacyTrips.length - 1] : undefined);

  return {
    success: true,
    wardName: ward.fullName,
    wardLoginId: ward.loginId,
    assignedBusId,
    feePaid: wardFee.isPermanentValid,
    boarded: Boolean(relevantLog),
    boardedAt: relevantLog?.scannedAt ?? null,
    boardedBusId: relevantLog?.busId ?? null,
    activeTripStatus: activeTrip?.status ?? 'idle',
    activeTripDirection: activeTrip?.tripDirection ?? null,
    activeDriverId: activeTrip?.driverId ?? null,
    // Bus the ward is on right now (may differ from the assigned bus), for live tracking
    currentBusId: currentRide?.ride.busId ?? assignedBusId,
    currentRide: currentRide ? rideSummary(currentRide.ride, currentRide.trip) : null,
    campusTrip: buildLegSummary(campusTripRecord, 'to_campus'),
    homeTrip: buildLegSummary(homeTripRecord, 'to_home'),
  };
}

async function handlePassengerSosAction(
  client: ReturnType<typeof generateClient<Schema>>,
  args: Record<string, unknown>,
) {
  const signingKey = await getSigningKey(client);
  const session = verifySessionToken(args.sessionToken as string | undefined, signingKey);
  if (!session || session.role !== 'student') {
    return { success: false, message: 'Unauthorized passenger session.' };
  }

  const category = normalizeSosCategory(args.category);
  // SOS goes to the bus the passenger is riding now, which may not be their assigned bus
  const current = (await ridesToday(client, session.loginId)).find(
    ({ ride, trip }) => !ride.alightedAt && isOpenTrip(trip),
  );
  if (!current?.trip) {
    return {
      success: false,
      message: 'Scan the bus QR when you board to enable SOS for that trip.',
    };
  }
  const activeTrip = current.trip;
  const busId = activeTrip.busId;

  const { data: profile } = await client.models.UserProfile.get({ userId: session.sub });
  type Reporter = {
    userId: string;
    loginId: string;
    fullName: string;
    category: string;
    triggeredAt: string;
    resolvedAt?: string;
  };
  const parseReporters = (raw?: string | null): Reporter[] => {
    try {
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const { data: busLoc } = await client.models.BusLocation.get({ busId });
  const onBoard = busLoc?.onBoardCount ?? busLoc?.boardedCount ?? 0;
  const nowIso = new Date().toISOString();
  let outcome = { escalated: false, openVoteCount: 0, effectiveBoarded: 1, threshold: 1 };

  // Votes go through a conditional update, so simultaneous votes are never lost
  type TripT = Schema['Trip']['type'];
  const saved = await updateWithRetry<TripT, TripT>(
    client,
    'Trip',
    async () => (await client.models.Trip.get({ id: activeTrip.id })).data,
    (trip) => {
      if (!isOpenTrip(trip)) return null;
      const reporters = parseReporters(trip.sosReporterIdsJson);
      // Votes stamped resolvedAt belong to an earlier incident: kept for history, never counted
      const existingIdx = reporters.findIndex((r) => r.userId === session.sub && !r.resolvedAt);
      const entry: Reporter = {
        userId: session.sub,
        loginId: session.loginId,
        fullName: profile?.fullName ?? session.loginId,
        category,
        triggeredAt: nowIso,
      };
      if (existingIdx >= 0) reporters[existingIdx] = entry;
      else reporters.push(entry);

      const openVoteCount = reporters.filter((r) => !r.resolvedAt).length;
      const effectiveBoarded = Math.max(onBoard, openVoteCount, 1);
      const threshold = Math.floor(effectiveBoarded / 2) + 1;
      // Escalate once per incident; later votes just add to the count
      const escalated = openVoteCount >= threshold && trip.status !== 'sos';
      outcome = { escalated, openVoteCount, effectiveBoarded, threshold };
      return {
        input: {
          id: trip.id,
          sosReporterIdsJson: JSON.stringify(reporters),
          ...(escalated && {
            status: 'sos',
            sosCategory: category,
            sosTriggerSource: 'passengers_majority',
          }),
        },
        condition: condEq('sosReporterIdsJson', trip.sosReporterIdsJson),
      };
    },
  );
  if (!saved) {
    return { success: false, message: 'Could not record your SOS. Please try again.' };
  }

  const { escalated, openVoteCount, effectiveBoarded, threshold } = outcome;
  if (escalated) {
    const buzzerAlertId = `buz_${randomBytes(6).toString('hex')}`;
    const msg = `${openVoteCount}/${effectiveBoarded} passengers reported ${sosCategoryLabel(category)} on ${busId}.`;
    await client.models.Trip.update({
      id: activeTrip.id,
      buzzerAlertId,
      buzzerTriggeredAt: nowIso,
    });
    if (busLoc) {
      await client.models.BusLocation.update({
        busId,
        tripStatus: 'sos',
        sosCategory: category,
        sosTriggerSource: 'passengers_majority',
        sosReporterCount: openVoteCount,
        buzzerAlertId,
        buzzerTarget: 'driver',
        buzzerMessage: msg,
        buzzerTriggeredAt: nowIso,
      });
    }
    return {
      success: true,
      escalated: true,
      reporterCount: openVoteCount,
      boardedCount: effectiveBoarded,
      threshold,
      message: `Majority SOS triggered (${openVoteCount}/${effectiveBoarded}). Driver buzzer & Admin alert sent!`,
    };
  }

  if (busLoc) {
    await client.models.BusLocation.update({ busId, sosReporterCount: openVoteCount });
  }
  return {
    success: true,
    escalated: false,
    reporterCount: openVoteCount,
    boardedCount: effectiveBoarded,
    threshold,
    message: `SOS vote recorded (${openVoteCount}/${effectiveBoarded}). Driver & Admin alert escalates at ${threshold}+.`,
  };
}

async function handleAcknowledgePrivacyNotice(client: DataClient, args: Record<string, unknown>) {
  const signingKey = await getSigningKey(client);
  const session = verifySessionToken(args.sessionToken as string | undefined, signingKey);
  if (!session) return { success: false, message: 'Unauthorized session.' };
  const privacyNoticeAt = new Date().toISOString();
  const { errors } = await client.models.UserProfile.update({ userId: session.sub, privacyNoticeAt });
  if (errors?.length) return { success: false, message: errors[0].message };
  return { success: true, privacyNoticeAt };
}

async function handleChangeMobilePin(
  client: ReturnType<typeof generateClient<Schema>>,
  args: Record<string, unknown>,
) {
  const signingKey = await getSigningKey(client);
  const session = verifySessionToken(args.sessionToken as string | undefined, signingKey);
  if (!session) {
    return { success: false, message: 'Unauthorized session. Please sign in again.' };
  }

  const currentPin = String(args.currentPin ?? '').trim();
  const newPin = String(args.newPin ?? '').trim();
  if (!/^\d{4,6}$/.test(newPin)) {
    return { success: false, message: 'New PIN must be 4 to 6 numeric digits.' };
  }
  if (currentPin === newPin) {
    return { success: false, message: 'New PIN must be different from current PIN.' };
  }

  const { data: user } = await client.models.UserProfile.get({ userId: session.sub });
  if (!user) {
    return { success: false, message: 'User profile not found.' };
  }
  if (!verifyPinHash(currentPin, user.pinHash)) {
    return { success: false, message: 'Current PIN is incorrect.' };
  }

  await client.models.UserProfile.update({
    userId: user.userId,
    pinHash: hashPinNode(newPin),
    failedAttempts: 0,
    lockedUntil: null,
  });

  return {
    success: true,
    message: 'Security PIN updated successfully.',
  };
}

export const handler = async (event: AppSyncEvent) => {
  const client = await getClient();
  const fieldName = event.fieldName ?? event.info?.fieldName;
  const args = event.arguments ?? {};

  switch (fieldName) {
    case 'mobileLogin':
      return JSON.stringify(await handleMobileLogin(client, args));
    case 'driverTripAction':
      return JSON.stringify(await handleDriverTripAction(client, args));
    case 'verifyStudentBoarding':
      return JSON.stringify(await handleVerifyStudentBoarding(client, args));
    case 'acknowledgePrivacyNotice':
      return JSON.stringify(await handleAcknowledgePrivacyNotice(client, args));
    case 'passengerRideStatus':
      return JSON.stringify(await handlePassengerRideStatus(client, args));
    case 'getParentWardStatus':
      return JSON.stringify(await handleGetParentWardStatus(client, args));
    case 'passengerSosAction':
      return JSON.stringify(await handlePassengerSosAction(client, args));
    case 'changeMobilePin':
      return JSON.stringify(await handleChangeMobilePin(client, args));
    default:
      return JSON.stringify({ success: false, message: `Unknown operation: ${fieldName}` });
  }
};

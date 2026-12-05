import * as XLSX from 'xlsx';
import type { Schema } from '../../amplify/data/resource';
import { generateSecurePin } from './crypto';

type UserProfileType = Schema['UserProfile']['type'];

/** Values supplied by the file; an omitted key leaves the stored value unchanged. */
export interface FeeImportChanges {
  fullName?: string;
  phone?: string;
  assignedBusId?: string;
  feePaid?: boolean;
  feeReceiptId?: string;
  feeValidUntil?: string;
}

export type FeeUpsertPayload =
  | { kind: 'update'; userId: string; changes: FeeImportChanges }
  | {
      kind: 'create';
      loginId: string;
      pinHash: string;
      values: FeeImportChanges & {
        fullName: string;
        assignedBusId: string;
        feePaid: boolean;
      };
    };

/** Row as previewed: `changes` is what gets written, the rest is the resulting record. */
export interface ParsedFeeRow {
  loginId: string;
  fullName: string;
  assignedBusId: string;
  feePaid?: boolean;
  feeValidUntil: string | null;
  changes: FeeImportChanges;
  action: 'update' | 'create' | 'invalid';
  existingUser?: UserProfileType;
  resolvedPin?: string;
  error?: string;
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Returns undefined for values that are not clearly paid or unpaid. */
function parseFeeStatus(raw: string): boolean | undefined {
  const s = raw.toLowerCase();
  if (['paid', 'true', '1', 'yes'].includes(s)) return true;
  if (['unpaid', 'pending', 'false', '0', 'no', 'due'].includes(s)) return false;
  return undefined;
}

function parseValidUntilIso(raw: unknown): string | null {
  if (typeof raw === 'number') {
    const dt = XLSX.SSF.parse_date_code(raw);
    return dt
      ? new Date(Date.UTC(dt.y, dt.m - 1, dt.d, 23, 59, 59)).toISOString()
      : null;
  }
  const str = String(raw).trim();
  const parsed = Date.parse(str.length === 10 ? `${str}T23:59:59Z` : str);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

export function parseFeeRow(
  rawObj: Record<string, unknown>,
  users: UserProfileType[],
  defaultBusId: string,
): ParsedFeeRow {
  const byNorm = new Map<string, unknown>();
  Object.entries(rawObj).forEach(([k, v]) => {
    byNorm.set(normalizeHeader(k), v);
  });

  // First non-blank value among the accepted header names
  const pick = (...headers: string[]): unknown =>
    headers.map((h) => byNorm.get(h)).find((v) => v != null && String(v).trim() !== '');
  const pickText = (...headers: string[]): string => String(pick(...headers) ?? '').trim();

  const loginId = pickText('loginid', 'id', 'rollno', 'passengerid', 'studentid');
  const fullName = pickText('fullname', 'name', 'passengername');
  const phone = pickText('phone', 'phonenumber', 'mobile').replace(/\D/g, '');
  const assignedBusId = pickText('assignedbus', 'busid', 'bus').toUpperCase();
  const feeStatusText = pickText('feestatus', 'feepaid', 'status');
  const feePaid = parseFeeStatus(feeStatusText);
  const validUntilRaw = pick('validuntil', 'feevaliduntil', 'expiry');
  const feeValidUntil =
    validUntilRaw === undefined ? null : parseValidUntilIso(validUntilRaw);
  const feeReceiptId = pickText('receiptno', 'receipt', 'feereceiptid');
  const explicitPin = pickText('pin', 'password').replace(/\D/g, '').slice(0, 6);

  const changes: FeeImportChanges = {
    ...(fullName && { fullName }),
    ...(phone && { phone }),
    ...(assignedBusId && { assignedBusId }),
    ...(feePaid !== undefined && { feePaid }),
    ...(feeReceiptId && { feeReceiptId }),
    ...(feeValidUntil && { feeValidUntil }),
  };

  const invalid = (error: string): ParsedFeeRow => ({
    loginId: loginId || '(missing)',
    fullName,
    assignedBusId,
    feePaid,
    feeValidUntil,
    changes: {},
    action: 'invalid',
    error,
  });

  if (!loginId) return invalid('Missing Login ID');
  if (feeStatusText && feePaid === undefined) {
    return invalid(`Unrecognised fee status "${feeStatusText}"`);
  }
  if (validUntilRaw !== undefined && !feeValidUntil) {
    return invalid(`Unrecognised date "${String(validUntilRaw)}"`);
  }

  const matches = users.filter((u) => u.loginId.toLowerCase() === loginId.toLowerCase());
  const existing = matches.find((u) => u.role === 'student');

  if (existing) {
    return {
      loginId: existing.loginId,
      fullName: fullName || existing.fullName,
      assignedBusId: assignedBusId || existing.assignedBusId || '',
      feePaid: feePaid ?? existing.feePaid ?? true,
      feeValidUntil: feeValidUntil ?? existing.feeValidUntil ?? null,
      changes,
      action: 'update',
      existingUser: existing,
    };
  }

  if (matches.length > 0) return invalid(`Login ID belongs to a ${matches[0].role}`);
  if (!fullName) return invalid('New passenger requires Full Name');
  if (feePaid === undefined) return invalid('New passenger requires Fee Status');

  const resolvedBusId = assignedBusId || defaultBusId;
  if (!resolvedBusId) return invalid('Assigned Bus required');

  // First 6 digits of Phone Number as initial PIN when no PIN is explicitly provided
  const resolvedPin = /^\d{4,6}$/.test(explicitPin)
    ? explicitPin
    : phone.length >= 6
    ? phone.slice(0, 6)
    : generateSecurePin();

  return {
    loginId,
    fullName,
    assignedBusId: resolvedBusId,
    feePaid,
    feeValidUntil,
    changes,
    resolvedPin,
    action: 'create',
  };
}

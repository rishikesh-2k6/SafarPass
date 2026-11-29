import { useState, type FC, type ChangeEvent } from 'react';
import * as XLSX from 'xlsx';
import type { Schema } from '../../amplify/data/resource';
import { hashPin, generateSecurePin, sanitizeCsvCell } from '../utils/crypto';
import {
  X,
  Upload,
  FileSpreadsheet,
  CheckCircle,
  AlertTriangle,
  Download,
} from 'lucide-react';

type UserProfileType = Schema['UserProfile']['type'];
type BusType = Schema['Bus']['type'];

interface FeeBulkImportModalProps {
  users: UserProfileType[];
  buses: BusType[];
  onUpsertUser: (payload: {
    existingUserId?: string;
    loginId: string;
    fullName: string;
    phone?: string;
    assignedBusId?: string;
    feePaid: boolean;
    feeReceiptId?: string;
    feeValidUntil?: string | null;
    pinHash?: string;
  }) => Promise<void>;
  onClose: () => void;
  onSuccess: (summary: string) => void;
}

interface ParsedFeeRow {
  loginId: string;
  fullName: string;
  phone: string;
  assignedBusId: string;
  feePaid: boolean;
  feeValidUntil: string | null;
  feeReceiptId: string;
  explicitPin: string;
  action: 'update' | 'create' | 'invalid';
  existingUser?: UserProfileType;
  resolvedPin?: string;
  error?: string;
}

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function parseFeeBoolean(raw: unknown): boolean {
  const s = String(raw ?? '').trim().toLowerCase();
  if (['unpaid', 'pending', 'false', '0', 'no', 'due'].includes(s)) return false;
  return true;
}

function parseValidUntilIso(raw: unknown): string | null {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'number') {
    const dt = XLSX.SSF.parse_date_code(raw);
    if (dt) {
      const iso = new Date(Date.UTC(dt.y, dt.m - 1, dt.d, 23, 59, 59)).toISOString();
      return iso;
    }
  }
  const str = String(raw).trim();
  if (!str) return null;
  const parsed = Date.parse(str.length === 10 ? `${str}T23:59:59Z` : str);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

export const FeeBulkImportModal: FC<FeeBulkImportModalProps> = ({
  users,
  buses,
  onUpsertUser,
  onClose,
  onSuccess,
}) => {
  const [rows, setRows] = useState<ParsedFeeRow[]>([]);
  const [fileName, setFileName] = useState<string>('');
  const [isApplying, setIsApplying] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState<
    Array<{ loginId: string; fullName: string; pin: string; busId: string }>
  >([]);

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setCreatedCredentials([]);

    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const rawJson = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
      defval: '',
    });

    const defaultBusId = buses[0]?.busId || 'BUS_01';

    const parsed: ParsedFeeRow[] = rawJson.map((rawObj) => {
      const byNorm = new Map<string, unknown>();
      Object.entries(rawObj).forEach(([k, v]) => {
        byNorm.set(normalizeHeader(k), v);
      });

      const loginId = String(
        byNorm.get('loginid') ??
          byNorm.get('id') ??
          byNorm.get('rollno') ??
          byNorm.get('passengerid') ??
          byNorm.get('studentid') ??
          '',
      ).trim();

      const fullName = String(
        byNorm.get('fullname') ?? byNorm.get('name') ?? byNorm.get('passengername') ?? '',
      ).trim();

      const phone = String(
        byNorm.get('phone') ?? byNorm.get('phonenumber') ?? byNorm.get('mobile') ?? '',
      )
        .replace(/\D/g, '')
        .trim();

      const assignedBusId = String(
        byNorm.get('assignedbus') ?? byNorm.get('busid') ?? byNorm.get('bus') ?? defaultBusId,
      )
        .trim()
        .toUpperCase();

      const feePaid = parseFeeBoolean(
        byNorm.get('feestatus') ?? byNorm.get('feepaid') ?? byNorm.get('status') ?? 'PAID',
      );

      const feeValidUntil = parseValidUntilIso(
        byNorm.get('validuntil') ?? byNorm.get('feevaliduntil') ?? byNorm.get('expiry'),
      );

      const feeReceiptId = String(
        byNorm.get('receiptno') ?? byNorm.get('receipt') ?? byNorm.get('feereceiptid') ?? '',
      ).trim();

      const explicitPin = String(byNorm.get('pin') ?? byNorm.get('password') ?? '')
        .replace(/\D/g, '')
        .slice(0, 6);

      if (!loginId) {
        return {
          loginId: '(missing)',
          fullName,
          phone,
          assignedBusId,
          feePaid,
          feeValidUntil,
          feeReceiptId,
          explicitPin,
          action: 'invalid',
          error: 'Missing Login ID',
        };
      }

      const existing = users.find(
        (u) => u.loginId.toLowerCase() === loginId.toLowerCase(),
      );

      if (existing) {
        return {
          loginId: existing.loginId,
          fullName: fullName || existing.fullName,
          phone: phone || existing.phone || '',
          assignedBusId: assignedBusId || existing.assignedBusId || defaultBusId,
          feePaid,
          feeValidUntil,
          feeReceiptId,
          explicitPin,
          action: 'update',
          existingUser: existing,
        };
      }

      if (!fullName) {
        return {
          loginId,
          fullName: '',
          phone,
          assignedBusId,
          feePaid,
          feeValidUntil,
          feeReceiptId,
          explicitPin,
          action: 'invalid',
          error: 'New passenger requires Full Name',
        };
      }

      // First 6 digits of Phone Number as initial PIN when no PIN is explicitly provided
      const phonePin = phone.length >= 6 ? phone.slice(0, 6) : '';
      const resolvedPin =
        /^\d{4,6}$/.test(explicitPin)
          ? explicitPin
          : /^\d{6}$/.test(phonePin)
          ? phonePin
          : generateSecurePin();

      return {
        loginId,
        fullName,
        phone,
        assignedBusId: assignedBusId || defaultBusId,
        feePaid,
        feeValidUntil,
        feeReceiptId,
        explicitPin,
        resolvedPin,
        action: 'create',
      };
    });

    setRows(parsed);
  };

  const validRows = rows.filter((r) => r.action !== 'invalid');
  const updateCount = rows.filter((r) => r.action === 'update').length;
  const createCount = rows.filter((r) => r.action === 'create').length;
  const invalidCount = rows.filter((r) => r.action === 'invalid').length;

  const handleApplyImport = async () => {
    if (validRows.length === 0) return;
    setIsApplying(true);
    const issued: Array<{
      loginId: string;
      fullName: string;
      pin: string;
      busId: string;
    }> = [];

    try {
      for (const row of validRows) {
        if (row.action === 'update' && row.existingUser) {
          await onUpsertUser({
            existingUserId: row.existingUser.userId,
            loginId: row.existingUser.loginId,
            fullName: row.fullName,
            phone: row.phone || undefined,
            assignedBusId: row.assignedBusId || undefined,
            feePaid: row.feePaid,
            feeReceiptId: row.feeReceiptId || undefined,
            feeValidUntil: row.feeValidUntil,
          });
        } else if (row.action === 'create' && row.resolvedPin) {
          const pinHash = await hashPin(row.resolvedPin);
          await onUpsertUser({
            loginId: row.loginId,
            fullName: row.fullName,
            phone: row.phone || undefined,
            assignedBusId: row.assignedBusId,
            feePaid: row.feePaid,
            feeReceiptId: row.feeReceiptId || undefined,
            feeValidUntil: row.feeValidUntil,
            pinHash,
          });
          issued.push({
            loginId: row.loginId,
            fullName: row.fullName,
            pin: row.resolvedPin,
            busId: row.assignedBusId,
          });
        }
      }

      if (issued.length > 0) {
        setCreatedCredentials(issued);
      }
      onSuccess(
        `Fee import applied: ${updateCount} updated, ${createCount} new passengers added.`,
      );
      if (issued.length === 0) {
        onClose();
      }
    } catch (err) {
      console.error('Fee import failed:', err);
      alert('Failed while applying fee updates. Check console for details.');
    } finally {
      setIsApplying(false);
    }
  };

  const handleDownloadNewCreds = () => {
    const csvLines = [
      ['Login ID', 'Full Name', 'Initial PIN', 'Assigned Bus'].map(sanitizeCsvCell).join(','),
      ...createdCredentials.map((c) =>
        [
          sanitizeCsvCell(c.loginId),
          sanitizeCsvCell(c.fullName),
          sanitizeCsvCell(c.pin),
          sanitizeCsvCell(c.busId),
        ].join(','),
      ),
    ].join('\n');
    const blob = new Blob([csvLines], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `VahanSync_New_Passengers_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-card" style={{ maxWidth: '760px' }}>
        <div className="modal-header">
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={18} strokeWidth={1.5} className="text-[#10b981]" />
            <h3 className="modal-title">Automated fee import (CSV &amp; Excel)</h3>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} title="Close">
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          <div className="p-4 rounded-[12px] bg-[#161a24] border border-[rgba(238,240,245,0.08)] space-y-3">
            <p className="text-[12px] text-[#a3a9b8] leading-relaxed">
              Upload a <code className="font-mono text-[#eef0f5]">.csv</code> or{' '}
              <code className="font-mono text-[#eef0f5]">.xlsx</code> file with the columns below.
              Existing passengers keep their accounts while updating fee status and validity date;
              new passengers receive an initial PIN from the first 6 digits of their phone number.
            </p>
            <div className="overflow-x-auto rounded-[8px] border border-[rgba(238,240,245,0.08)]">
              <table className="w-full text-[11px] text-left border-collapse">
                <thead>
                  <tr className="bg-[#11141c] text-[#7a8296] font-medium">
                    <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Login ID</th>
                    <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Full name</th>
                    <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Phone</th>
                    <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Assigned bus</th>
                    <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Fee status</th>
                    <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Valid until</th>
                    <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Receipt no</th>
                  </tr>
                </thead>
                <tbody className="text-[#eef0f5] font-mono tabular-nums bg-[#0b0d14]">
                  <tr>
                    <td className="p-2 border-b border-[rgba(238,240,245,0.06)]">AIE24141</td>
                    <td className="p-2 border-b border-[rgba(238,240,245,0.06)] font-sans">Jaya</td>
                    <td className="p-2 border-b border-[rgba(238,240,245,0.06)]">9876543210</td>
                    <td className="p-2 border-b border-[rgba(238,240,245,0.06)]">BUS_01</td>
                    <td className="p-2 border-b border-[rgba(238,240,245,0.06)] text-[#4cc38a]">PAID</td>
                    <td className="p-2 border-b border-[rgba(238,240,245,0.06)]">2027-05-31</td>
                    <td className="p-2 border-b border-[rgba(238,240,245,0.06)]">REC-104</td>
                  </tr>
                  <tr>
                    <td className="p-2">student_02</td>
                    <td className="p-2 font-sans">Sneha Reddy</td>
                    <td className="p-2">9123456789</td>
                    <td className="p-2">BUS_01</td>
                    <td className="p-2 text-[#e5a93b]">UNPAID</td>
                    <td className="p-2" />
                    <td className="p-2" />
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <label className="flex flex-col items-center justify-center p-5 border border-dashed border-[rgba(238,240,245,0.16)] rounded-[12px] bg-[#161a24] hover:border-[#10b981]/60 cursor-pointer transition-colors">
            <Upload size={20} strokeWidth={1.5} className="text-[#10b981] mb-2" />
            <span className="text-[13px] font-medium text-[#eef0f5]">
              {fileName ? `Selected: ${fileName}` : 'Choose .csv or .xlsx fee file'}
            </span>
            <span className="text-[12px] text-[#7a8296] mt-1">
              Non-destructive sync — unlisted passengers remain unchanged
            </span>
            <input
              type="file"
              accept=".csv,.xlsx,.xls"
              onChange={handleFileChange}
              className="hidden"
            />
          </label>

          {rows.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[12px] tabular-nums">
                <span className="px-2.5 py-1 rounded-[6px] bg-[#1a1e28] text-[#eef0f5] border border-[rgba(238,240,245,0.1)] font-medium">
                  {updateCount} existing updates
                </span>
                <span className="px-2.5 py-1 rounded-[6px] bg-[#4cc38a]/12 text-[#4cc38a] border border-[#4cc38a]/25 font-medium">
                  {createCount} new passengers
                </span>
                {invalidCount > 0 && (
                  <span className="px-2.5 py-1 rounded-[6px] bg-[#e5484d]/12 text-[#e5484d] border border-[#e5484d]/25 font-medium">
                    {invalidCount} skipped
                  </span>
                )}
              </div>

              <div className="max-h-48 overflow-y-auto rounded-[10px] border border-[rgba(238,240,245,0.08)]">
                <table className="w-full text-[12px] text-left border-collapse">
                  <thead className="bg-[#11141c] text-[#7a8296] font-medium sticky top-0">
                    <tr>
                      <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Action</th>
                      <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Login ID</th>
                      <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Name</th>
                      <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Bus</th>
                      <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Fee</th>
                      <th className="p-2 border-b border-[rgba(238,240,245,0.08)]">Valid until</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgba(238,240,245,0.06)] bg-[#0b0d14]">
                    {rows.slice(0, 60).map((r, i) => (
                      <tr key={`${r.loginId}-${i}`}>
                        <td className="p-2 font-medium text-[11px]">
                          {r.action === 'update' ? (
                            <span className="text-[#a3a9b8]">Update</span>
                          ) : r.action === 'create' ? (
                            <span className="text-[#4cc38a] font-mono tabular-nums">
                              New · PIN {r.resolvedPin}
                            </span>
                          ) : (
                            <span className="text-[#e5484d]">{r.error || 'Skip'}</span>
                          )}
                        </td>
                        <td className="p-2 font-mono text-[12px] text-[#eef0f5]">{r.loginId}</td>
                        <td className="p-2 text-[#eef0f5]">{r.fullName || '—'}</td>
                        <td className="p-2 font-mono text-[12px] text-[#a3a9b8]">
                          {r.assignedBusId}
                        </td>
                        <td className="p-2 text-[#a3a9b8]">{r.feePaid ? 'Paid' : 'Unpaid'}</td>
                        <td className="p-2 font-mono text-[11px] tabular-nums text-[#7a8296]">
                          {r.feeValidUntil ? r.feeValidUntil.slice(0, 10) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {createdCredentials.length > 0 && (
            <div className="p-3.5 rounded-[10px] bg-[#4cc38a]/10 border border-[#4cc38a]/25 flex items-center justify-between gap-3">
              <div className="text-[12px] text-[#eef0f5] flex items-center gap-2">
                <CheckCircle size={16} strokeWidth={1.5} className="text-[#4cc38a] shrink-0" />
                <span>
                  Created <strong className="font-medium tabular-nums">{createdCredentials.length}</strong>{' '}
                  new passengers with initial PINs from the first 6 digits of their phone.
                </span>
              </div>
              <button
                type="button"
                onClick={handleDownloadNewCreds}
                className="btn-primary h-[32px] text-[12px] px-3 shrink-0"
              >
                <Download size={14} strokeWidth={1.5} />
                <span>Download PINs CSV</span>
              </button>
            </div>
          )}

          {invalidCount > 0 && rows.length > 0 && (
            <div className="text-[12px] text-[#e5a93b] flex items-center gap-1.5">
              <AlertTriangle size={14} strokeWidth={1.5} />
              <span>Skipped rows had a missing login ID or missing full name.</span>
            </div>
          )}

          <div className="modal-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Close
            </button>
            <button
              type="button"
              onClick={handleApplyImport}
              disabled={isApplying || validRows.length === 0 || createdCredentials.length > 0}
              className="btn-primary"
            >
              {isApplying
                ? 'Syncing'
                : `Apply fee update (${validRows.length} rows)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

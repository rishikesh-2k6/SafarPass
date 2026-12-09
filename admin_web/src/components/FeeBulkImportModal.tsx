import { useState, type FC, type ChangeEvent } from 'react';
import * as XLSX from 'xlsx';
import type { Schema } from '../../amplify/data/resource';
import { hashPin, sanitizeCsvCell } from '../utils/crypto';
import {
  parseFeeRow,
  type FeeUpsertPayload,
  type ParsedFeeRow,
} from '../utils/feeImport';
import { isUserFeeValid } from '../utils/routeUtils';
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
  onUpsertUser: (payload: FeeUpsertPayload) => Promise<void>;
  onClose: () => void;
  onSuccess: (summary: string) => void;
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

    const defaultBusId = buses[0]?.busId || '';

    const parsed = rawJson.map((rawObj) => parseFeeRow(rawObj, users, defaultBusId));

    setRows(parsed);
  };

  const validRows = rows.filter((r) => r.action !== 'invalid');
  // Skipped rows first so their reasons stay visible in the 60-row preview
  const previewRows = [...rows.filter((r) => r.action === 'invalid'), ...validRows].slice(0, 60);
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
            kind: 'update',
            userId: row.existingUser.userId,
            changes: row.changes,
          });
        } else if (
          row.action === 'create' &&
          row.resolvedPin &&
          row.feePaid !== undefined
        ) {
          const pinHash = await hashPin(row.resolvedPin);
          await onUpsertUser({
            kind: 'create',
            loginId: row.loginId,
            pinHash,
            values: {
              ...row.changes,
              fullName: row.fullName,
              assignedBusId: row.assignedBusId,
              feePaid: row.feePaid,
            },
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
            <FileSpreadsheet size={18} strokeWidth={1.5} className="text-[var(--route)]" />
            <h3 className="modal-title">Automated fee import (CSV &amp; Excel)</h3>
          </div>
          <button type="button" className="modal-close-btn" onClick={onClose} title="Close">
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          <div className="p-4 rounded-[12px] bg-[var(--bg-subtle)] border border-[rgba(27,35,48,0.08)] space-y-3">
            <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
              Upload a <code className="font-mono text-[var(--text-primary)]">.csv</code> or{' '}
              <code className="font-mono text-[var(--text-primary)]">.xlsx</code> file with the columns below.
              Existing passengers keep their accounts while updating fee status and validity date;
              new passengers receive an initial PIN from the first 6 digits of their phone number.
              Blank cells and missing columns leave existing values unchanged. New passengers need a
              full name and fee status. Use PAID or UNPAID; rows with an unclear status or date are
              skipped.
            </p>
            <div className="overflow-x-auto rounded-[8px] border border-[rgba(27,35,48,0.08)]">
              <table className="w-full text-[11px] text-left border-collapse">
                <thead>
                  <tr className="bg-[var(--bg-card)] text-[var(--text-muted)] font-medium">
                    <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Login ID</th>
                    <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Full name</th>
                    <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Phone</th>
                    <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Assigned bus</th>
                    <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Fee status</th>
                    <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Valid until</th>
                    <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Receipt no</th>
                  </tr>
                </thead>
                <tbody className="text-[var(--text-primary)] font-mono tabular-nums bg-[var(--bg-sunken)]">
                  <tr>
                    <td className="p-2 border-b border-[rgba(27,35,48,0.06)]">AIE24141</td>
                    <td className="p-2 border-b border-[rgba(27,35,48,0.06)] font-sans">Jaya</td>
                    <td className="p-2 border-b border-[rgba(27,35,48,0.06)]">9876543210</td>
                    <td className="p-2 border-b border-[rgba(27,35,48,0.06)]">BUS_01</td>
                    <td className="p-2 border-b border-[rgba(27,35,48,0.06)] text-[var(--positive)]">PAID</td>
                    <td className="p-2 border-b border-[rgba(27,35,48,0.06)]">2027-05-31</td>
                    <td className="p-2 border-b border-[rgba(27,35,48,0.06)]">REC-104</td>
                  </tr>
                  <tr>
                    <td className="p-2">student_02</td>
                    <td className="p-2 font-sans">Sneha Reddy</td>
                    <td className="p-2">9123456789</td>
                    <td className="p-2">BUS_01</td>
                    <td className="p-2 text-[var(--warning)]">UNPAID</td>
                    <td className="p-2" />
                    <td className="p-2" />
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <label className="flex flex-col items-center justify-center p-5 border border-dashed border-[rgba(27,35,48,0.16)] rounded-[12px] bg-[var(--bg-subtle)] hover:border-[var(--route)]/60 cursor-pointer transition-colors">
            <Upload size={20} strokeWidth={1.5} className="text-[var(--route)] mb-2" />
            <span className="text-[13px] font-medium text-[var(--text-primary)]">
              {fileName ? `Selected: ${fileName}` : 'Choose .csv or .xlsx fee file'}
            </span>
            <span className="text-[12px] text-[var(--text-muted)] mt-1">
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
                <span className="px-2.5 py-1 rounded-[6px] bg-[var(--bg-raised)] text-[var(--text-primary)] border border-[rgba(27,35,48,0.1)] font-medium">
                  {updateCount} existing updates
                </span>
                <span className="px-2.5 py-1 rounded-[6px] bg-[var(--positive)]/12 text-[var(--positive)] border border-[var(--positive)]/25 font-medium">
                  {createCount} new passengers
                </span>
                {invalidCount > 0 && (
                  <span className="px-2.5 py-1 rounded-[6px] bg-[var(--negative)]/12 text-[var(--negative)] border border-[var(--negative)]/25 font-medium">
                    {invalidCount} skipped
                  </span>
                )}
              </div>

              <div className="max-h-48 overflow-y-auto rounded-[10px] border border-[rgba(27,35,48,0.08)]">
                <table className="w-full text-[12px] text-left border-collapse">
                  <thead className="bg-[var(--bg-card)] text-[var(--text-muted)] font-medium sticky top-0">
                    <tr>
                      <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Action</th>
                      <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Login ID</th>
                      <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Name</th>
                      <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Bus</th>
                      <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Fee</th>
                      <th className="p-2 border-b border-[rgba(27,35,48,0.08)]">Valid until</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgba(27,35,48,0.06)] bg-[var(--bg-sunken)]">
                    {previewRows.map((r, i) => (
                      <tr key={`${r.loginId}-${i}`}>
                        <td className="p-2 font-medium text-[11px]">
                          {r.action === 'update' ? (
                            <span className="text-[var(--text-secondary)]">Update</span>
                          ) : r.action === 'create' ? (
                            <span className="text-[var(--positive)] font-mono tabular-nums">
                              New · PIN {r.resolvedPin}
                            </span>
                          ) : (
                            <span className="text-[var(--negative)]">{r.error || 'Skip'}</span>
                          )}
                        </td>
                        <td className="p-2 font-mono text-[12px] text-[var(--text-primary)]">{r.loginId}</td>
                        <td className="p-2 text-[var(--text-primary)]">{r.fullName || '—'}</td>
                        <td className="p-2 font-mono text-[12px] text-[var(--text-secondary)]">
                          {r.assignedBusId || '—'}
                        </td>
                        <td className="p-2 text-[var(--text-secondary)]">
                          {r.feePaid === undefined
                            ? '—'
                            : !r.feePaid
                            ? 'Unpaid'
                            : isUserFeeValid(r)
                            ? 'Paid'
                            : 'Paid (expired)'}
                        </td>
                        <td className="p-2 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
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
            <div className="p-3.5 rounded-[10px] bg-[var(--positive)]/10 border border-[var(--positive)]/25 flex items-center justify-between gap-3">
              <div className="text-[12px] text-[var(--text-primary)] flex items-center gap-2">
                <CheckCircle size={16} strokeWidth={1.5} className="text-[var(--positive)] shrink-0" />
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
            <div className="text-[12px] text-[var(--warning)] flex items-center gap-1.5">
              <AlertTriangle size={14} strokeWidth={1.5} />
              <span>Skipped rows will not be imported. See the reason in the Action column.</span>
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

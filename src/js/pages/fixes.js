import { api } from '../api/client.js';
import { toast } from '../ui/toast.js';
import { state } from '../state/store.js';
import { escapeHtml } from '../utils/formatters.js';
import {
  recordAuditEvent,
  getAuditEvents,
  clearAuditEvents,
  exportAuditLogCsv,
  exportAuditLogJson
} from '../utils/audit-log.js';
import { confirmSqliteWrite, getOriginalBackupNoticeHtml } from '../ui/write-confirm.js';

export function renderAuditHistory() {
  const histEl = document.getElementById('fix-history');
  if (!histEl) return;
  const events = getAuditEvents(state.currentDb);
  if (!events.length) {
    histEl.innerHTML = `
      <div class="empty" style="padding: 28px">
        <div class="empty-icon" style="font-size: 36px">
          <i class="fa-solid fa-clipboard-check"></i>
        </div>
        <div class="empty-title">No changes logged for this database yet</div>
      </div>
    `;
    return;
  }

  histEl.innerHTML = events.map((ev) => {
    const sample = (ev.records || []).slice(0, 5);
    const sampleHtml = sample.length
      ? `<div style="margin-top:6px;font-size:11px;color:var(--text3);font-family:JetBrains Mono,monospace">
          ${sample.map((r) => `#${escapeHtml(String(r.rowIdx))} ${escapeHtml(r.field)}: "${escapeHtml(String(r.oldValue))}" → "${escapeHtml(String(r.newValue))}"`).join('<br>')}
          ${ev.records.length > 5 ? `<br>…and ${(ev.records.length - 5).toLocaleString()} more record(s)` : ''}
        </div>`
      : '';
    return `
      <div style="background:var(--bg2);border:1px solid var(--border);border-radius:8px;padding:12px 16px;display:flex;align-items:flex-start;gap:12px;">
        <span style="color:var(--green);font-size:16px;margin-top:2px"><i class="fa-solid fa-check"></i></span>
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;font-size:13.5px">${escapeHtml(ev.description)}</div>
          <div style="font-size:12px;color:var(--text3)">${escapeHtml(String(ev.affectedCount))} row(s) affected · ${escapeHtml(new Date(ev.timestamp).toLocaleString())}</div>
          ${sampleHtml}
        </div>
        <span style="font-family:JetBrains Mono,monospace;font-size:11.5px;color:var(--accent2);white-space:nowrap">${escapeHtml(ev.action)}</span>
      </div>
    `;
  }).join('');
}

export async function bulkFix(op) {
  if (!state.currentDb) return toast('Open a database first', 'warn');

  const preview = await api('/api/bulk-fix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: op, dryRun: true })
  });
  if (preview.error) return toast(preview.error, 'error');
  if (!preview.affectedCount) {
    return toast(`${preview.description}: 0 records need updating`, 'info');
  }

  const title = document.getElementById('confirm-title');
  const body = document.getElementById('confirm-body');
  const okBtn = document.getElementById('confirm-ok-btn');
  if (title) title.textContent = `Dry-Run Preview: ${preview.description}`;
  if (okBtn) okBtn.textContent = `Apply Fix (${preview.affectedCount})`;

  const sampleRows = (preview.sampleChanges || []).slice(0, 25).map((r) => `
    <tr>
      <td class="mono" style="font-size:11px">#${escapeHtml(String(r.rowIdx))}</td>
      <td class="mono" style="font-size:11px">${escapeHtml(r.field)}</td>
      <td class="mono" style="font-size:11px;color:var(--red)">${escapeHtml(r.oldValue)}</td>
      <td class="mono" style="font-size:11px;color:var(--green)">${escapeHtml(r.newValue)}</td>
    </tr>
  `).join('');

  if (body) {
    body.innerHTML = `
      <div style="font-size:13px;margin-bottom:10px">
        <strong>${preview.affectedCount.toLocaleString()}</strong> record(s) will be updated by <strong>${escapeHtml(preview.description)}</strong>.
      </div>
      <div style="max-height:220px;overflow:auto;border:1px solid var(--border);border-radius:6px">
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead>
            <tr style="background:var(--bg2);text-align:left">
              <th style="padding:6px">ROW_IDX</th>
              <th style="padding:6px">Field</th>
              <th style="padding:6px">Old Value</th>
              <th style="padding:6px">New Value</th>
            </tr>
          </thead>
          <tbody>${sampleRows}</tbody>
        </table>
      </div>
      <div style="font-size:11.5px;color:var(--text3);margin-top:8px">
        No database changes have been made yet. All changes will be recorded in the Audit Log.
      </div>
      ${getOriginalBackupNoticeHtml()}
    `;
  }

  state.confirmAction = async () => {
    const data = await api('/api/bulk-fix', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: op, dryRun: false })
    });
    if (data.error) return toast(data.error, 'error');
    if (data.backupFilename) state.sessionBackupCreated = true;

    recordAuditEvent({
      action: `bulk_fix:${op}`,
      description: data.description,
      affectedCount: data.changes || 0,
      records: data.auditRecords || []
    });
    renderAuditHistory();
    const bkpNote = data.backupFilename ? ` (backup: ${data.backupFilename})` : '';
    toast(`${data.description}: ${data.changes} rows updated${bkpNote}`, 'success');

    if (typeof window.loadStats === 'function') {
      window.loadStats();
    }
  };

  const confirmModal = document.getElementById('confirm-modal');
  if (confirmModal) confirmModal.classList.add('open');
}

export function exportAuditCsv() {
  const count = exportAuditLogCsv(state.currentDb);
  if (!count) return toast('No audit log entries to export', 'info');
  toast(`Exported ${count} audit event(s) to CSV`, 'success');
}

export function exportAuditJson() {
  const count = exportAuditLogJson(state.currentDb);
  if (!count) return toast('No audit log entries to export', 'info');
  toast(`Exported ${count} audit event(s) to JSON`, 'success');
}

export function clearAuditLog() {
  clearAuditEvents(state.currentDb);
  renderAuditHistory();
  toast('Audit log cleared for this database', 'info');
}

export async function fixCasingAndRefresh() {
  const confirmed = await confirmSqliteWrite({
    title: 'Normalize SPEC_NUM Casing',
    description: 'Convert all mixed-case <code>SPEC_NUM</code> values to <strong>UPPERCASE</strong>?',
    confirmLabel: 'Apply Fix'
  });
  if (!confirmed) return;

  const data = await api('/api/bulk-fix', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'upper_spec_num', dryRun: false })
  });
  if (data.error) return toast(data.error, 'error');
  if (data.backupFilename) state.sessionBackupCreated = true;
  if (data.changes === 0) {
    toast('All SPEC_NUMs are already uppercase', 'info');
  } else {
    recordAuditEvent({
      action: 'bulk_fix:upper_spec_num',
      description: data.description || 'SPEC_NUM → UPPERCASE',
      affectedCount: data.changes || 0,
      records: data.auditRecords || []
    });
    renderAuditHistory();
    const bkpNote = data.backupFilename ? ` (backup: ${data.backupFilename})` : '';
    toast(`Normalized ${data.changes} SPEC_NUM(s) to UPPERCASE${bkpNote}`, 'success');
  }
  const casingBanner = document.getElementById('casing-banner');
  if (casingBanner) {
    casingBanner.style.display = 'none';
  }
  if (typeof window.loadStats === 'function') {
    window.loadStats();
  }
  if (typeof window.loadDuplicates === 'function') {
    window.loadDuplicates(state.dupsPage || 1);
  }
}

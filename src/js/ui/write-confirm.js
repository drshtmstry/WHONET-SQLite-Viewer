import { state } from '../state/store.js';
import { escapeHtml } from '../utils/formatters.js';

let pendingResolve = null;

export function getOriginalBackupNoticeHtml() {
  const dbName = state.currentDb || 'database.sqlite';
  const baseName = dbName.replace(/\.sqlite3?$/i, '');
  if (state.sessionBackupCreated) {
    return `<div style="margin-top:10px;padding:8px 10px;background:var(--bg2);border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--text2)">
      <i class="fa-solid fa-shield-halved" style="color:var(--green)"></i>
      An original backup for <strong>${escapeHtml(dbName)}</strong> was already created in this session.
    </div>`;
  }
  return `<div style="margin-top:10px;padding:8px 10px;background:var(--bg2);border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--text2)">
    <i class="fa-solid fa-shield-halved" style="color:var(--accent)"></i>
    Before this first write in this session, a validated backup named
    <code class="mono">${escapeHtml(baseName)}_original_YYYYMMDD_HHmmss.sqlite</code>
    will be saved in the same folder automatically.
  </div>`;
}

export function resolvePendingWriteConfirm(result) {
  if (pendingResolve) {
    const fn = pendingResolve;
    pendingResolve = null;
    fn(Boolean(result));
  }
}

export function confirmSqliteWrite({
  title = 'Confirm SQLite Write',
  description = 'This will write changes to the SQLite database.',
  detailsHtml = '',
  confirmLabel = 'Confirm & Write'
} = {}) {
  const modal = document.getElementById('confirm-modal');
  const titleEl = document.getElementById('confirm-title');
  const bodyEl = document.getElementById('confirm-body');
  const okBtn = document.getElementById('confirm-ok-btn');

  if (!modal || !bodyEl) {
    return Promise.resolve(true);
  }

  // Cancel any stale pending promise before starting a new one
  resolvePendingWriteConfirm(false);

  if (titleEl) titleEl.textContent = title;
  if (okBtn) okBtn.textContent = confirmLabel;

  const dbName = state.currentDb || 'Active database';
  bodyEl.innerHTML = `
    <div style="font-size:13px;line-height:1.5">
      <div style="margin-bottom:8px">
        <strong>Database:</strong> <span class="mono">${escapeHtml(dbName)}</span>
      </div>
      <div>${description}</div>
      ${detailsHtml}
      ${getOriginalBackupNoticeHtml()}
    </div>
  `;

  return new Promise((resolve) => {
    pendingResolve = resolve;
    state.confirmAction = () => {
      resolvePendingWriteConfirm(true);
    };
    modal.classList.add('open');
  });
}

export function isMutatingSql(sql) {
  const stripped = String(sql || '')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  if (!stripped) return false;
  const firstWord = stripped.split(/\s+/)[0].toUpperCase();
  const readOnly = new Set(['SELECT', 'PRAGMA', 'EXPLAIN', 'VALUES']);
  if (readOnly.has(firstWord)) {
    // PRAGMA with '=' is a write
    if (firstWord === 'PRAGMA' && stripped.includes('=')) return true;
    return false;
  }
  if (firstWord === 'WITH') {
    return /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(stripped);
  }
  return true;
}

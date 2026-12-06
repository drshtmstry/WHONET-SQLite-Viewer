import { state } from '../state/store.js';
import { api, API_BASE } from '../api/client.js';
import { toast } from './toast.js';
import { escapeHtml } from '../utils/formatters.js';
import { exportSqliteDatabase } from '../db/wasm.js';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function openBackupModal() {
  const modal = document.getElementById('backup-modal');
  if (!modal) return;
  modal.classList.add('open');
  await refreshBackupsList();
}

export function closeBackupModal() {
  const modal = document.getElementById('backup-modal');
  if (modal) modal.classList.remove('open');
}

export async function refreshBackupsList() {
  const statusEl = document.getElementById('backup-mode-note');
  const listEl = document.getElementById('backup-list-container');
  if (!listEl) return;

  if (state.isWasmMode) {
    if (statusEl) {
      statusEl.innerHTML =
        '<i class="fa-solid fa-shield-halved" style="color:var(--green)"></i> <strong>Browser WASM Mode:</strong> Exporting runs <code>PRAGMA quick_check</code> on the serialized SQLite bytes before writing to disk or downloading.';
    }
    listEl.innerHTML = state.currentDb
      ? `<div style="padding:12px;color:var(--text2);font-size:13px">Active in-memory database: <strong>${escapeHtml(state.currentDb)}</strong>. Click <strong>Create Validated Backup</strong> to run <code>PRAGMA quick_check</code> and download a verified <code>.sqlite</code> snapshot.</div>`
      : '<div class="empty" style="padding:20px"><div class="empty-title">No database loaded</div></div>';
    return;
  }

  if (statusEl) {
    statusEl.innerHTML =
      '<i class="fa-solid fa-shield-halved" style="color:var(--green)"></i> <strong>Database-Safe Online Backup:</strong> Uses SQLite’s online <code>backup()</code> API (safe for WAL mode &amp; open WHONET/BacLink connections) and verifies every archive read-only with <code>PRAGMA quick_check</code>.';
  }

  listEl.innerHTML = '<div class="loading"><div class="spinner"></div>Loading backups…</div>';
  const data = await api('/api/backups');
  if (data.error) {
    listEl.innerHTML = `<div style="color:var(--red);padding:12px">${escapeHtml(data.error)}</div>`;
    return;
  }

  const backups = data.backups || [];
  if (!backups.length) {
    listEl.innerHTML = '<div class="empty" style="padding:20px"><div class="empty-title">No backups created yet</div></div>';
    return;
  }

  listEl.innerHTML = `
    <div style="font-size:11.5px;color:var(--text3);margin-bottom:8px">Folder: <span class="mono">${escapeHtml(data.directory || '')}</span></div>
    <div style="display:flex;flex-direction:column;gap:8px;max-height:260px;overflow-y:auto">
      ${backups.map((b) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;background:var(--bg2);border:1px solid var(--border);border-radius:8px">
          <div style="min-width:0;flex:1">
            <div class="mono" style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(b.filename)}">${escapeHtml(b.filename)}</div>
            <div style="font-size:11px;color:var(--text3)">${escapeHtml(formatBytes(b.sizeBytes))} · ${escapeHtml(new Date(b.createdAt).toLocaleString())}</div>
          </div>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <a class="btn btn-ghost btn-sm" href="${API_BASE}/api/backup/download?file=${encodeURIComponent(b.filename)}" download="${escapeHtml(b.filename)}" title="Download validated backup">
              <i class="fa-solid fa-download"></i>
            </a>
            <button type="button" class="btn btn-primary btn-sm" onclick="restoreBackupFile('${escapeHtml(b.filename).replace(/'/g, "\\'")}')" title="Validate with PRAGMA quick_check and restore">
              <i class="fa-solid fa-rotate-left"></i> Restore
            </button>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

export async function createSafeBackup() {
  if (!state.currentDb) return toast('Open a database first', 'warn');
  if (state.isWasmMode) {
    exportSqliteDatabase();
    return;
  }
  const btn = document.getElementById('btn-create-backup');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Backing up &amp; checking…';
  }
  try {
    const data = await api('/api/backup', { method: 'POST' });
    if (data.error) return toast(data.error, 'error');
    toast(`Backup verified (PRAGMA quick_check: ${data.quickCheck}, ${data.pages} pages): ${data.filename}`, 'success');
    await refreshBackupsList();
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-shield-halved"></i> Create Validated Backup';
    }
  }
}

export async function restoreBackupFile(filename) {
  if (!state.currentDb) return toast('Open an active database first', 'warn');
  if (!confirm(`Restore "${filename}" into "${state.currentDb}"?\n\nA pre-restore safety backup of the current database will be created automatically, and PRAGMA quick_check will validate both before and after restore.`)) {
    return;
  }
  const data = await api('/api/restore-backup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename })
  });
  if (data.error) return toast(data.error, 'error');
  toast(`Restored ${data.restored} (PRAGMA quick_check: ${data.quickCheck})`, 'success');
  await refreshBackupsList();
  if (typeof window.loadStats === 'function') window.loadStats();
  if (typeof window.loadIsolates === 'function') window.loadIsolates(1);
}

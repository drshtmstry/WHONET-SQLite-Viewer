/**
 * In-Browser SQLite WebAssembly Engine & File Access API Integration
 */
import { state, markModified, resetModified, setRuntimeBadge } from '../state/store.js';
import { toast } from '../ui/toast.js';
import { normaliseIsolatesSchema } from './query-core.js';
import { confirmSqliteWrite } from '../ui/write-confirm.js';

export async function getSqlJs() {
  if (state.sqlJsInstance) return state.sqlJsInstance;
  if (typeof window.initSqlJs !== 'function') {
    throw new Error('sql.js library not loaded in browser');
  }
  const SQL = await window.initSqlJs({
    locateFile: file => `vendor/${file}`
  });
  state.sqlJsInstance = SQL;
  return SQL;
}

function registerFunctions(db) {
  if (!db) return;
  try {
    const fn = (str) => {
      if (str === null || str === undefined) return '';
      return String(str).toLowerCase().replace(/\d+/g, (m) => m.padStart(12, '0'));
    };
    db.create_function('NATURAL_KEY', fn);
    db.create_function('natural_key', fn);
    db.create_function('Natural_key', fn);
    db._hasNaturalKey = true;
  } catch (e) {
    console.warn('Could not register NATURAL_KEY in wasmDb:', e.message);
  }
}

export function ensureWasmFunctions() {
  if (!state.wasmDb) return;

  // In sql.js, calling db.export() flushes the database by closing and re-opening
  // a brand new SQLite connection, which wipes out all registered UDFs.
  // Intercept export() so functions are immediately re-registered on the new handle.
  if (!state.wasmDb._exportIntercepted && typeof state.wasmDb.export === 'function') {
    const origExport = state.wasmDb.export.bind(state.wasmDb);
    state.wasmDb.export = function (...args) {
      const result = origExport(...args);
      state.wasmDb._hasNaturalKey = false;
      registerFunctions(state.wasmDb);
      return result;
    };
    state.wasmDb._exportIntercepted = true;
  }

  if (state.wasmDb._hasNaturalKey) return;
  registerFunctions(state.wasmDb);
}

export function wasmSelect(sql, params = []) {
  if (!state.wasmDb) throw new Error('No client-side SQLite database loaded');
  ensureWasmFunctions();
  const stmt = state.wasmDb.prepare(sql);
  if (params && params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

export function wasmRun(sql, params = []) {
  if (!state.wasmDb) throw new Error('No client-side SQLite database loaded');
  ensureWasmFunctions();
  state.wasmDb.run(sql, params);
  const changes = state.wasmDb.getRowsModified();
  if (changes > 0) {
    markModified();
  }
  return { changes };
}

export function normaliseSchema() {
  if (!state.wasmDb) return;
  // Guard: only run once per loaded database to avoid a PRAGMA query on every API call
  if (state._schemaNormalised) return;
  try {
    normaliseIsolatesSchema({
      getCols: () => wasmSelect("PRAGMA table_info(Isolates)").map((r) => r.name),
      getUserTables: () =>
        wasmSelect("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name),
      exec: (sql) => state.wasmDb.run(sql)
    });
    state._schemaNormalised = true;
  } catch (e) {
    console.warn('normaliseSchema:', e.message);
  }
}

async function syncLastFileMtime(handle) {
  if (!handle || typeof handle.getFile !== 'function') return;
  try {
    const file = await handle.getFile();
    if (file?.lastModified) state._lastFileMtime = file.lastModified;
  } catch (_) {}
}

export async function autoSaveToHandle() {
  if (!state.wasmDb || !state.activeFileHandle || typeof state.activeFileHandle.createWritable !== 'function') return;
  try {
    const perm = await state.activeFileHandle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return;
    const binaryArray = state.wasmDb.export();
    ensureWasmFunctions();
    const writable = await state.activeFileHandle.createWritable();
    await writable.write(binaryArray);
    await writable.close();
    await syncLastFileMtime(state.activeFileHandle);
    resetModified();
    
    const badge = document.getElementById('runtime-badge');
    if (badge) {
      const prev = badge.innerHTML;
      badge.innerHTML = '<i class="fa-solid fa-circle-check"></i> Auto-saved';
      setTimeout(() => { badge.innerHTML = prev; }, 1500);
    }
  } catch (err) {
    console.warn('Auto-save failed, falling back to manual save:', err.message);
  }
}

function triggerAutoSave() {
  if (state.activeFileHandle && typeof state.activeFileHandle.createWritable === 'function') {
    state.activeFileHandle.queryPermission({ mode: 'readwrite' }).then(perm => {
      if (perm === 'granted') {
        const saveBtn = document.getElementById('btn-save-file');
        if (saveBtn) saveBtn.style.display = 'none';
        autoSaveToHandle();
      }
    }).catch(() => {});
  }
}

export function formatCompactTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function formatOriginalBackupName(dbName) {
  const baseName = String(dbName || 'WHONET_DATA.sqlite').replace(/\.sqlite3?$/i, '');
  const stamp = formatCompactTimestamp();
  return `${baseName}_original_${stamp}.sqlite`;
}

async function createOriginalFileBackup(bytes, dbName) {
  if (!bytes || !bytes.length) return null;
  const backupName = formatOriginalBackupName(dbName);
  const qc = validateWasmBytesQuickCheck(bytes);
  if (!qc.ok) {
    throw new Error(`Original backup integrity check failed (PRAGMA quick_check): ${qc.details.join('; ')}`);
  }

  if (state.dirHandle && typeof state.dirHandle.getFileHandle === 'function') {
    try {
      let targetDir = state.dirHandle;
      if (typeof state.dirHandle.getDirectoryHandle === 'function') {
        try {
          targetDir = await state.dirHandle.getDirectoryHandle('Data', { create: false });
        } catch (_) {
          // Selected folder is already the Data folder itself
          targetDir = state.dirHandle;
        }
      }
      const bkpHandle = await targetDir.getFileHandle(backupName, { create: true });
      const writable = await bkpHandle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return { filename: backupName, location: 'same folder' };
    } catch (err) {
      console.warn('Could not write backup into same folder, falling back to download:', err.message);
    }
  }

  const blob = new Blob([bytes], { type: 'application/x-sqlite3' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = backupName;
  a.click();
  URL.revokeObjectURL(url);
  return { filename: backupName, location: 'download' };
}

export async function saveToFileHandle() {
  if (!state.wasmDb) return;
  const confirmed = await confirmSqliteWrite({
    title: 'Save Changes to SQLite File',
    description: `This will write your in-browser edits back to <strong>${state.currentDb || 'the selected SQLite file'}</strong>.`,
    confirmLabel: 'Save to File'
  });
  if (!confirmed) return;

  const saveBtn = document.getElementById('btn-save-file');
  try {
    let handle = state.activeFileHandle;
    if (handle && typeof handle.createWritable === 'function' && typeof handle.queryPermission === 'function') {
      let perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && typeof handle.requestPermission === 'function') {
        perm = await handle.requestPermission({ mode: 'readwrite' });
      }
      if (perm !== 'granted') {
        handle = null;
      }
    }
    if (!handle || typeof handle.createWritable !== 'function') {
      if ('showSaveFilePicker' in window) {
        handle = await window.showSaveFilePicker({
          suggestedName: state.currentDb || 'WHONET_DATA.sqlite',
          types: [{
            description: 'SQLite Database',
            accept: { 'application/x-sqlite3': ['.sqlite'] }
          }]
        });
        state.activeFileHandle = handle;
      } else {
        return exportSqliteDatabase();
      }
    }

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving…';
    }

    let backupInfo = null;
    if (!state.sessionBackupCreated) {
      let originalBytes = state.originalDbBytes;
      if (!originalBytes && typeof handle.getFile === 'function') {
        try {
          const origFile = await handle.getFile();
          originalBytes = new Uint8Array(await origFile.arrayBuffer());
        } catch (_) {}
      }
      if (originalBytes) {
        backupInfo = await createOriginalFileBackup(originalBytes, handle.name || state.currentDb);
        state.sessionBackupCreated = true;
      }
    }

    const binaryArray = state.wasmDb.export();
    ensureWasmFunctions();
    const qc = validateWasmBytesQuickCheck(binaryArray);
    if (!qc.ok) {
      throw new Error(`Database integrity check failed (PRAGMA quick_check): ${qc.details.join('; ')}`);
    }
    const writable = await handle.createWritable();
    await writable.write(binaryArray);
    await writable.close();
    await syncLastFileMtime(handle);

    resetModified();
    const bkpMsg = backupInfo
      ? ` (original backed up: ${backupInfo.filename})`
      : '';
    toast(`Successfully saved changes directly to ${handle.name || state.currentDb}${bkpMsg}`, 'success');

    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = '<i class="fa-solid fa-check"></i> Saved';
      setTimeout(() => {
        if (!state.isModified && saveBtn) {
          saveBtn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Save to File';
        }
      }, 2500);
    }
  } catch (err) {
    if (err.name !== 'AbortError') {
      toast(`Save failed: ${err.message}`, 'error');
    }
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Save to File';
    }
  }
}

export function validateWasmBytesQuickCheck(binaryArray) {
  if (!state.sqlJsInstance || !binaryArray) return { ok: true, details: ['ok'] };
  let tempDb = null;
  try {
    tempDb = new state.sqlJsInstance.Database(binaryArray);
    const res = tempDb.exec('PRAGMA quick_check');
    const val = res?.[0]?.values?.[0]?.[0];
    const ok = val === 'ok';
    return { ok, details: [String(val ?? 'unknown')] };
  } catch (err) {
    return { ok: false, details: [err.message] };
  } finally {
    if (tempDb) {
      try { tempDb.close(); } catch (_) {}
    }
  }
}

export function exportSqliteDatabase() {
  if (!state.wasmDb) return;
  const binaryArray = state.wasmDb.export();
  ensureWasmFunctions();
  const qc = validateWasmBytesQuickCheck(binaryArray);
  if (!qc.ok) {
    toast(`Export aborted — PRAGMA quick_check failed: ${qc.details.join('; ')}`, 'error');
    return;
  }
  const blob = new Blob([binaryArray], { type: 'application/x-sqlite3' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = state.currentDb || 'WHONET_DATA.sqlite';
  a.click();
  URL.revokeObjectURL(url);
  resetModified();
  toast('Database validated (PRAGMA quick_check: ok) & downloaded', 'success');
}

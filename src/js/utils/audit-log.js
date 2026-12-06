import { state } from '../state/store.js';
import { csvCell } from './formatters.js';

const STORAGE_PREFIX = 'whonet-audit-log:';
const MAX_EVENTS_PER_DB = 200;
const MAX_RECORDS_PER_EVENT = 2000;

function getStorageKey(dbName) {
  return `${STORAGE_PREFIX}${dbName || '_default'}`;
}

function loadFromStorage(dbName) {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(getStorageKey(dbName));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveToStorage(dbName, events) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(getStorageKey(dbName), JSON.stringify(events));
  } catch (_) {
    // Ignore storage quota errors cleanly
  }
}

/**
 * Records a structured mutation event in the audit log for the active database.
 */
export function recordAuditEvent({
  database = state.currentDb,
  action,
  description,
  affectedCount = 0,
  records = []
}) {
  const dbKey = database || state.currentDb || '_default';
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    database: dbKey,
    action: String(action || 'edit'),
    description: String(description || ''),
    affectedCount: Number(affectedCount) || 0,
    records: Array.isArray(records) ? records.slice(0, MAX_RECORDS_PER_EVENT) : [],
    truncated: Array.isArray(records) && records.length > MAX_RECORDS_PER_EVENT
  };

  if (!Array.isArray(state.auditLog)) state.auditLog = [];
  state.auditLog.unshift(entry);
  if (state.auditLog.length > MAX_EVENTS_PER_DB) {
    state.auditLog = state.auditLog.slice(0, MAX_EVENTS_PER_DB);
  }

  const persisted = loadFromStorage(dbKey);
  persisted.unshift(entry);
  saveToStorage(dbKey, persisted.slice(0, MAX_EVENTS_PER_DB));

  return entry;
}

/**
 * Loads audit events for a database (syncing from localStorage if available).
 */
export function getAuditEvents(database = state.currentDb) {
  const dbKey = database || '_default';
  const persisted = loadFromStorage(dbKey);
  if (persisted.length) {
    state.auditLog = persisted;
    return persisted;
  }
  return Array.isArray(state.auditLog)
    ? state.auditLog.filter((e) => !database || e.database === database)
    : [];
}

export function clearAuditEvents(database = state.currentDb) {
  const dbKey = database || '_default';
  state.auditLog = [];
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(getStorageKey(dbKey));
    } catch (_) {}
  }
}

/**
 * Builds a formula-injection-safe CSV string from audit log events.
 */
export function buildAuditCsv(events = []) {
  const header = [
    'Timestamp',
    'Database',
    'Action',
    'Description',
    'Affected_Count',
    'ROW_IDX',
    'Field',
    'Old_Value',
    'New_Value'
  ].join(',');

  const lines = [header];
  for (const ev of events) {
    const recs = Array.isArray(ev.records) && ev.records.length ? ev.records : [null];
    for (const r of recs) {
      lines.push(
        [
          csvCell(ev.timestamp),
          csvCell(ev.database),
          csvCell(ev.action),
          csvCell(ev.description),
          csvCell(ev.affectedCount),
          csvCell(r ? r.rowIdx ?? '' : ''),
          csvCell(r ? r.field ?? '' : ''),
          csvCell(r ? r.oldValue ?? '' : ''),
          csvCell(r ? r.newValue ?? '' : '')
        ].join(',')
      );
    }
  }
  return lines.join('\r\n');
}

export function buildAuditJson(events = []) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      eventCount: events.length,
      events
    },
    null,
    2
  );
}

function triggerTextDownload(filename, content, mimeType) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function exportAuditLogCsv(database = state.currentDb) {
  const events = getAuditEvents(database);
  const csv = buildAuditCsv(events);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = (database || 'whonet').replace(/\.sqlite3?$/i, '');
  triggerTextDownload(`${base}_audit_log_${stamp}.csv`, csv, 'text/csv;charset=utf-8');
  return events.length;
}

export function exportAuditLogJson(database = state.currentDb) {
  const events = getAuditEvents(database);
  const json = buildAuditJson(events);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = (database || 'whonet').replace(/\.sqlite3?$/i, '');
  triggerTextDownload(`${base}_audit_log_${stamp}.json`, json, 'application/json;charset=utf-8');
  return events.length;
}

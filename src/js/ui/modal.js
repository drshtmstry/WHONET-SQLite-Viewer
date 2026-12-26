import { api } from '../api/client.js';
import { toast } from './toast.js';
import { escapeHtml } from '../utils/formatters.js';
import { getOrganismName } from '../utils/organisms.js';
import { getSpecimenName } from '../utils/specimens.js';
import { state } from '../state/store.js';
import { recordAuditEvent } from '../utils/audit-log.js';
import {
  confirmSqliteWrite,
  getOriginalBackupNoticeHtml,
  resolvePendingWriteConfirm
} from './write-confirm.js';

export const EDITABLE = [
  'SPEC_NUM', 'PATIENT_ID', 'SPEC_DATE', 'SPEC_TYPE', 'ORGANISM',
  'FULL_NAME', 'SEX', 'AGE', 'WARD', 'DEPARTMENT', 'INSTITUT',
  'DATE_ADMIS', 'DATE_DATA', 'COMMENT', 'ESBL', 'CARBAPENEM',
  'MRSA', 'URINECOUNT', 'SEROTYPE', 'BETA_LACT', 'INDUC_CLI'
];

let refreshListeners = [];

export function onDataMutated(callback) {
  if (typeof callback === 'function') {
    refreshListeners.push(callback);
  }
}

export function notifyDataMutated(hint) {
  for (const fn of refreshListeners) {
    try { fn(hint); } catch (e) { console.error('Data mutation callback error:', e); }
  }
}

// ── Detail Modal ──
export async function viewDetail(rowIdx) {
  const numIdx = parseInt(rowIdx, 10);
  if (isNaN(numIdx)) return toast('Invalid row index', 'error');
  const data = await api(`/api/isolate/${numIdx}`);
  if (data.error) return toast(data.error, 'error');
  const r = data.row;

  const modalTitle = document.getElementById('modal-title');
  if (modalTitle) {
    modalTitle.textContent = `Isolate #${r.ROW_IDX} — ${r.SPEC_NUM || 'No Specimen #'}`;
  }

  const fields = [
    ['SPEC_NUM', 'Specimen Number'], ['PATIENT_ID', 'Patient ID'], ['SPEC_DATE', 'Specimen Date'], ['SPEC_TYPE', 'Specimen Type'],
    ['ORGANISM', 'Organism'], ['FULL_NAME', 'Full Name'], ['SEX', 'Sex'], ['AGE', 'Age'],
    ['WARD', 'Ward'], ['DEPARTMENT', 'Department'], ['INSTITUT', 'Institution'],
    ['DATE_ADMIS', 'Admission Date'], ['DATE_DATA', 'Entry Date'],
    ['ESBL', 'ESBL'], ['CARBAPENEM', 'Carbapenem'], ['MRSA', 'MRSA'],
    ['URINECOUNT', 'Urine Count'], ['SEROTYPE', 'Serotype'], ['BETA_LACT', 'Beta-Lactamase'],
    ['INDUC_CLI', 'Inducible Clinda'], ['COMMENT', 'Comment']
  ];

  const modalBody = document.getElementById('modal-body');
  if (modalBody) {
    modalBody.innerHTML = `
      <div class="detail-grid">
        ${fields.map(([key, label]) => {
          const editable = EDITABLE.includes(key);
          const rawVal = r[key];
          let valDisplay = (rawVal !== null && rawVal !== undefined && rawVal !== '')
            ? escapeHtml(rawVal)
            : '<span style="color:var(--text3)">—</span>';
          if (key === 'ORGANISM' && rawVal) {
            const orgName = getOrganismName(rawVal);
            if (orgName) {
              valDisplay = `${escapeHtml(rawVal)} <span style="font-size:12px;color:var(--text3);font-weight:normal">(${escapeHtml(orgName)})</span>`;
            }
          }
          if (key === 'SPEC_TYPE' && rawVal) {
            const specName = getSpecimenName(rawVal);
            if (specName) {
              valDisplay = `${escapeHtml(rawVal)} <span style="font-size:12px;color:var(--text3);font-weight:normal">(${escapeHtml(specName)})</span>`;
            }
          }
          const rawStr = rawVal !== null && rawVal !== undefined ? String(rawVal) : '';
          return `<div class="detail-field ${editable ? 'editable' : ''}">
            <label>${escapeHtml(label)}</label>
            ${editable
              ? `<div class="field-val" id="fv-${numIdx}-${key}" data-raw="${escapeHtml(rawStr)}" onclick="startEdit(${numIdx},'${key}')">${valDisplay}</div>`
              : `<div class="field-val">${valDisplay}</div>`}
          </div>`;
        }).join('')}
      </div>
      <div style="margin-top:16px;padding-top:16px;border-top:1px solid var(--border);display:flex;gap:10px;justify-content:flex-end;">
        <button class="btn btn-ghost btn-sm" onclick="closeModal();openEditModal(${parseInt(r.ROW_IDX, 10)})">
          <i class="fa-solid fa-pen-to-square"></i> Edit All Fields
        </button>
        <button class="btn btn-danger btn-sm" onclick="confirmDeleteRow(${parseInt(r.ROW_IDX, 10)}, ${escapeHtml(JSON.stringify(r.SPEC_NUM || ''))});closeModal()">
          Delete This Record
        </button>
      </div>
    `;
  }

  const detailModal = document.getElementById('detail-modal');
  if (detailModal) detailModal.classList.add('open');
}

export function closeModal() {
  const detailModal = document.getElementById('detail-modal');
  if (detailModal) detailModal.classList.remove('open');
}

export function startEdit(rowIdx, field) {
  const el = document.getElementById(`fv-${rowIdx}-${field}`);
  if (!el) return;
  // Read raw unformatted value from data-raw so display annotations (e.g. organism name) are never saved
  const current = el.dataset.raw !== undefined
    ? el.dataset.raw
    : (el.textContent.trim() === '—' ? '' : el.textContent.trim());

  const input = document.createElement('input');
  input.className = 'field-input';
  input.id = `fi-${rowIdx}-${field}`;
  input.value = current;
  // Use event listeners instead of inline handlers to avoid XSS from raw DB values
  input.addEventListener('blur', () => saveEdit(rowIdx, field));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveEdit(rowIdx, field); }
    if (e.key === 'Escape') cancelEdit(rowIdx, field, current);
  });

  el.replaceChildren(input);
  input.focus();
}

export async function saveEdit(rowIdx, field) {
  const inp = document.getElementById(`fi-${rowIdx}-${field}`);
  if (!inp || inp.dataset.pendingConfirm === '1') return;
  inp.dataset.pendingConfirm = '1';
  const value = inp.value;
  const el = document.getElementById(`fv-${rowIdx}-${field}`);
  const original = el?.dataset.raw !== undefined ? el.dataset.raw : '';

  if (value === original) {
    if (el) el.innerHTML = original ? escapeHtml(original) : '<span style="color:var(--text3)">—</span>';
    return;
  }

  const confirmed = await confirmSqliteWrite({
    title: 'Confirm Field Edit',
    description: `Update <strong>${escapeHtml(field)}</strong> on isolate <strong>#${rowIdx}</strong> from <code>${escapeHtml(original || '—')}</code> to <code>${escapeHtml(value || '—')}</code>?`,
    confirmLabel: 'Save Change'
  });
  if (!confirmed) {
    if (el) el.innerHTML = original ? escapeHtml(original) : '<span style="color:var(--text3)">—</span>';
    return;
  }

  const data = await api('/api/update-field', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ row_idx: rowIdx, field, value })
  });
  if (data.error) {
    toast(data.error, 'error');
    if (el) el.innerHTML = original ? escapeHtml(original) : '<span style="color:var(--text3)">—</span>';
  } else {
    if (data.backupFilename) state.sessionBackupCreated = true;
    recordAuditEvent({
      action: 'update_field',
      description: `Edited ${field} on #${rowIdx}`,
      affectedCount: data.changes || 0,
      records: data.auditRecords || []
    });
    if (el) {
      el.dataset.raw = value;
      el.innerHTML = value ? escapeHtml(value) : '<span style="color:var(--text3)">—</span>';
    }
    const bkpNote = data.backupFilename ? ` (backup: ${data.backupFilename})` : '';
    toast(`${field} updated${bkpNote}`, 'success');
    notifyDataMutated('single-field');
  }
}

export function cancelEdit(rowIdx, field, original) {
  const el = document.getElementById(`fv-${rowIdx}-${field}`);
  if (!el) return;
  if (original) {
    el.textContent = original;
  } else {
    el.innerHTML = '<span style="color:var(--text3)">—</span>';
  }
}

// ── Edit Modal for Corrections ──
export async function openEditModal(rowIdx) {
  const data = await api(`/api/isolate/${rowIdx}`);
  if (data.error) return toast(data.error, 'error');
  const r = data.row;

  const title = document.getElementById('edit-modal-title');
  if (title) {
    title.innerHTML = `<i class="fa-solid fa-pen-to-square"></i> Edit Isolate #${r.ROW_IDX} — ${escapeHtml(r.SPEC_NUM || 'No Specimen #')}`;
  }

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };

  setVal('edit-row-idx', r.ROW_IDX);
  setVal('edit-spec-num', r.SPEC_NUM || '');
  setVal('edit-patient-id', r.PATIENT_ID || '');
  setVal('edit-full-name', r.FULL_NAME || '');
  setVal('edit-spec-date', r.SPEC_DATE ? r.SPEC_DATE.split(' ')[0] : '');
  setVal('edit-spec-type', r.SPEC_TYPE || '');
  setVal('edit-organism', r.ORGANISM || '');
  setVal('edit-ward', r.WARD || '');
  setVal('edit-department', r.DEPARTMENT || '');
  setVal('edit-sex', (r.SEX || '').toLowerCase());
  setVal('edit-age', r.AGE || '');
  setVal('edit-comment', r.COMMENT || '');

  const editModal = document.getElementById('edit-modal');
  if (editModal) editModal.classList.add('open');
}

export function closeEditModal() {
  const editModal = document.getElementById('edit-modal');
  if (editModal) editModal.classList.remove('open');
}

export async function saveEditModal(e) {
  if (e && e.preventDefault) e.preventDefault();
  const rowIdxEl = document.getElementById('edit-row-idx');
  const rowIdx = rowIdxEl && rowIdxEl.value !== '' ? parseInt(rowIdxEl.value, 10) : NaN;
  if (isNaN(rowIdx)) return;

  const confirmed = await confirmSqliteWrite({
    title: `Confirm Update Isolate #${rowIdx}`,
    description: `Save edits to isolate <strong>#${rowIdx}</strong>?`,
    confirmLabel: 'Save Changes'
  });
  if (!confirmed) return;

  const saveBtn = document.getElementById('edit-save-btn');
  if (saveBtn) saveBtn.disabled = true;

  const getVal = (id) => {
    const el = document.getElementById(id);
    return el ? el.value.trim() : '';
  };

  const fields = {
    SPEC_NUM: getVal('edit-spec-num'),
    PATIENT_ID: getVal('edit-patient-id'),
    FULL_NAME: getVal('edit-full-name'),
    SPEC_DATE: getVal('edit-spec-date'),
    SPEC_TYPE: getVal('edit-spec-type'),
    ORGANISM: getVal('edit-organism'),
    WARD: getVal('edit-ward'),
    DEPARTMENT: getVal('edit-department'),
    SEX: getVal('edit-sex'),
    AGE: getVal('edit-age'),
    COMMENT: getVal('edit-comment')
  };

  const data = await api('/api/update-row', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ row_idx: rowIdx, fields })
  });

  if (saveBtn) saveBtn.disabled = false;

  if (data.error) {
    return toast(data.error, 'error');
  }

  if (data.backupFilename) state.sessionBackupCreated = true;
  recordAuditEvent({
    action: 'update_row',
    description: `Edited isolate #${rowIdx}`,
    affectedCount: data.changes || 0,
    records: data.auditRecords || []
  });
  const bkpNote = data.backupFilename ? ` (backup: ${data.backupFilename})` : '';
  toast(`Isolate #${rowIdx} successfully updated${bkpNote}`, 'success');
  closeEditModal();
  notifyDataMutated('full-row');
}

// ── Confirm Modal ──
export function confirmDeleteRow(rowIdx, specNum) {
  const numericRowIdx = parseInt(rowIdx, 10);
  const title = document.getElementById('confirm-title');
  const body = document.getElementById('confirm-body');
  if (title) title.textContent = 'Delete Record';
  const displaySpec = specNum ? escapeHtml(String(specNum)) : '—';
  if (body) {
    body.innerHTML = `
      <div class="confirm-danger"><i class="fa-solid fa-triangle-exclamation"></i> This will permanently delete isolate <strong>#${numericRowIdx}</strong> (Specimen: <strong>${displaySpec}</strong>).<br><br>This action cannot be undone.</div>
      ${getOriginalBackupNoticeHtml()}
    `;
  }
  state.confirmAction = async () => {
    const data = await api('/api/delete-row', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ row_idx: numericRowIdx })
    });
    if (data.error) return toast(data.error, 'error');
    if (data.backupFilename) state.sessionBackupCreated = true;
    recordAuditEvent({
      action: 'delete_row',
      description: `Deleted isolate #${numericRowIdx}`,
      affectedCount: data.changes || 0,
      records: data.auditRecords || []
    });
    const bkpNote = data.backupFilename ? ` (backup: ${data.backupFilename})` : '';
    toast(`Row #${numericRowIdx} deleted${bkpNote}`, 'success');
    notifyDataMutated('delete-row');
  };
  const confirmModal = document.getElementById('confirm-modal');
  if (confirmModal) confirmModal.classList.add('open');
}

export function confirmDeleteDupGroup(specNum) {
  const title = document.getElementById('confirm-title');
  const body = document.getElementById('confirm-body');
  if (title) title.textContent = 'Keep Only First Record';
  if (body) {
    body.innerHTML = `
      <div class="confirm-danger"><i class="fa-solid fa-triangle-exclamation"></i> This will delete all <strong>duplicate records</strong> for Specimen # <strong>${escapeHtml(specNum)}</strong>, keeping only the first (lowest ROW_IDX).<br><br>This action cannot be undone.</div>
      ${getOriginalBackupNoticeHtml()}
    `;
  }
  state.confirmAction = async () => {
    const data = await api('/api/delete-duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spec_num: specNum })
    });
    if (data.error) return toast(data.error, 'error');
    if (data.backupFilename) state.sessionBackupCreated = true;
    recordAuditEvent({
      action: 'deduplicate_group',
      description: `Keep first record for Specimen # ${specNum}`,
      affectedCount: data.changes || 0,
      records: data.deletedRecords || []
    });
    const bkpNote = data.backupFilename ? ` (backup: ${data.backupFilename})` : '';
    toast(`Deleted ${data.changes} duplicate(s) for ${specNum}${bkpNote}`, 'success');
    notifyDataMutated('delete-duplicates');
  };
  const confirmModal = document.getElementById('confirm-modal');
  if (confirmModal) confirmModal.classList.add('open');
}

export function confirmDeleteSelectedDups() {
  const selectedCheckboxes = Array.from(document.querySelectorAll('.dup-row-check:checked'));
  const rowIndices = selectedCheckboxes.map(cb => parseInt(cb.value, 10)).filter(n => !isNaN(n));
  if (!rowIndices.length) {
    return toast('No isolates selected for deletion', 'warn');
  }

  const title = document.getElementById('confirm-title');
  const body = document.getElementById('confirm-body');
  if (title) title.textContent = `Delete ${rowIndices.length} Selected Record(s)`;
  if (body) {
    body.innerHTML = `
      <div class="confirm-danger">
        <i class="fa-solid fa-triangle-exclamation"></i> This will permanently delete <strong>${rowIndices.length}</strong> selected isolate(s) from the database.<br><br>
        This action cannot be undone. Are you sure you want to proceed?
      </div>
      ${getOriginalBackupNoticeHtml()}
    `;
  }
  state.confirmAction = async () => {
    const data = await api('/api/delete-rows', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ row_indices: rowIndices })
    });
    if (data.error) return toast(data.error, 'error');
    if (data.backupFilename) state.sessionBackupCreated = true;
    recordAuditEvent({
      action: 'delete_rows',
      description: `Batch deleted ${rowIndices.length} selected isolate(s)`,
      affectedCount: data.changes || 0,
      records: data.auditRecords || []
    });
    const bkpNote = data.backupFilename ? ` (backup: ${data.backupFilename})` : '';
    toast(`Deleted ${data.changes ?? rowIndices.length} isolate(s)${bkpNote}`, 'success');
    notifyDataMutated('delete-rows');
  };
  const confirmModal = document.getElementById('confirm-modal');
  if (confirmModal) confirmModal.classList.add('open');
}

export function closeConfirm() {
  const confirmModal = document.getElementById('confirm-modal');
  if (confirmModal) confirmModal.classList.remove('open');
  state.confirmAction = null;
  resolvePendingWriteConfirm(false);
}

export async function executeConfirm() {
  const confirmBtn = document.getElementById('confirm-ok-btn');
  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Processing…';
  }
  try {
    if (state.confirmAction) await state.confirmAction();
  } catch (err) {
    toast(`Action failed: ${err.message}`, 'error');
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      confirmBtn.innerHTML = 'Confirm';
    }
    closeConfirm();
  }
}

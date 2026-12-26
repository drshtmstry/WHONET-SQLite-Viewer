import { state } from "../state/store.js";
import { api } from "../api/client.js";
import { toast } from "../ui/toast.js";
import { renderSortHeader, renderPagination } from "../ui/table.js";
import { fmtDate, formatAgeSex, debounce, escapeHtml, csvCell } from "../utils/formatters.js";
import { renderOrgBadge } from "../utils/organisms.js";
import { recordAuditEvent } from "../utils/audit-log.js";
import { notifyDataMutated } from "../ui/modal.js";
import { getOriginalBackupNoticeHtml } from "../ui/write-confirm.js";

function getCompositeGroupKey(row, fields = state.dupCompositeFields) {
  return (fields || ["PATIENT_ID", "SPEC_DATE", "ORGANISM", "SPEC_TYPE"])
    .map((f) => String(row[f] ?? "").trim().toUpperCase())
    .join(" | ");
}

export function setDupMode(mode) {
  if (state.dupMode === mode) return;
  state.dupMode = mode;
  document
    .getElementById("mode-btn-spec")
    ?.classList.toggle("active", mode === "spec");
  document
    .getElementById("mode-btn-patient")
    ?.classList.toggle("active", mode === "patient");
  document
    .getElementById("mode-btn-composite")
    ?.classList.toggle("active", mode === "composite");

  const compBar = document.getElementById("dup-composite-bar");
  if (compBar) compBar.style.display = mode === "composite" ? "flex" : "none";

  const searchInput = document.getElementById("dup-search");
  if (searchInput) {
    searchInput.placeholder =
      mode === "composite"
        ? "Search composite clusters (Patient, Organism, Specimen…)…"
        : mode === "patient"
        ? "Search by Patient ID or Name…"
        : "Search by Specimen # or Name…";
    searchInput.value = "";
  }

  if (state.stats) {
    const activeCount =
      mode === "patient"
        ? state.stats.dupPtRows || 0
        : state.stats.dupRows || 0;
    const badge = document.getElementById("dup-badge");
    if (badge && mode !== "composite") badge.textContent = activeCount;
  }

  loadDuplicates(1);
}

export function toggleCompositeField(field, checked) {
  const current = Array.isArray(state.dupCompositeFields) ? [...state.dupCompositeFields] : [];
  if (checked && !current.includes(field)) {
    current.push(field);
  } else if (!checked) {
    if (current.length <= 1) {
      toast("Select at least one field for the composite rule", "warn");
      const cb = document.querySelector(`input[data-comp-field="${field}"]`);
      if (cb) cb.checked = true;
      return;
    }
    const idx = current.indexOf(field);
    if (idx !== -1) current.splice(idx, 1);
  }
  state.dupCompositeFields = current;
  loadDuplicates(1);
}

export function sortDuplicates(column) {
  if (state.dupSortCol === column) {
    state.dupSortDir = state.dupSortDir === "asc" ? "desc" : "asc";
  } else {
    state.dupSortCol = column;
    state.dupSortDir = "asc";
  }
  loadDuplicates(1);
}

export function groupRows(rows, mode = state.dupMode) {
  const groups = {};
  for (const r of rows) {
    let key;
    if (mode === "composite") {
      key = getCompositeGroupKey(r, state.dupCompositeFields) || "(BLANK)";
    } else {
      const val = mode === "patient" ? r.PATIENT_ID || "" : r.SPEC_NUM || "";
      key = val.trim().toUpperCase() || "(BLANK)";
    }
    if (!groups[key]) groups[key] = [];
    groups[key].push(r);
  }
  return groups;
}

export async function loadDuplicates(page = 1) {
  const numPage = parseInt(page, 10) || 1;
  const dupBody = document.getElementById("dup-table-body");
  const countEl = document.getElementById("dup-count");
  const casingBanner = document.getElementById("casing-banner");
  if (!state.currentDb) {
    if (casingBanner) casingBanner.style.display = "none";
    if (countEl) countEl.textContent = "Open a database to view duplicates";
    if (dupBody) dupBody.innerHTML = '<div class="empty"><div class="empty-title">No database loaded</div></div>';
    return;
  }

  state.dupsPage = numPage;
  const datasetVersion = state.datasetVersion;
  const databaseName = state.currentDb;
  const search = encodeURIComponent(
    document.getElementById("dup-search")?.value || "",
  );
  const mode = state.dupMode || "spec";
  const sortCol = state.dupSortCol || "";
  const sortDir = state.dupSortDir || "asc";

  // Hide casing warning while reloading
  if (casingBanner) casingBanner.style.display = "none";
  if (dupBody) {
    dupBody.innerHTML = '<div class="loading"><div class="spinner"></div>Finding duplicate records…</div>';
  }

  const compQuery = mode === "composite" && Array.isArray(state.dupCompositeFields)
    ? `&compositeFields=${encodeURIComponent(state.dupCompositeFields.join(","))}`
    : "";

  const data = await api(
    `/api/duplicates?page=${numPage}&pageSize=50&mode=${mode}${compQuery}&search=${search}&sortCol=${sortCol}&sortDir=${sortDir}`,
  );
  if (datasetVersion !== state.datasetVersion || databaseName !== state.currentDb) return;
  if (data.error) return toast(data.error, "error");

  if (casingBanner) {
    casingBanner.style.display = (data.hasMixedCaseSpecNum && state.currentDb) ? "flex" : "none";
  }

  const modeLabel = mode === "composite"
    ? `Composite (${(data.compositeFields || state.dupCompositeFields || []).join(" + ")})`
    : mode === "patient"
    ? "Patient ID"
    : "Specimen ID";
  const groupCount = Object.keys(groupRows(data.rows, mode)).length;
  const totalGroups =
    mode === "composite"
      ? groupCount
      : mode === "patient"
      ? state.stats?.dupPtGroups || groupCount
      : state.stats?.dupGroups || groupCount;

  if (countEl) {
    countEl.textContent = `${data.totalCount.toLocaleString()} duplicate records across ${totalGroups.toLocaleString()} groups (ordered by ${modeLabel})`;
  }

  if (dupBody) {
    dupBody.innerHTML = renderDuplicatesTable(data.rows, mode);
    dupBody.scrollTop = 0;
    dupBody.scrollLeft = 0;
    attachDuplicatesTableListeners(dupBody);
  }
  updateDupSelectedState();
  renderPagination("dup-pagination", numPage, data.totalCount, 50, loadDuplicates);
}

function attachDuplicatesTableListeners(container) {
  if (!container || container._hasActionsListener) return;
  container.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const rowIdx = parseInt(btn.dataset.rowIdx, 10);
    if (isNaN(rowIdx)) return;
    if (action === "delete") {
      const specNum = btn.dataset.specNum || "";
      if (typeof confirmDeleteRow === "function") {
        confirmDeleteRow(rowIdx, specNum);
      } else if (typeof window.confirmDeleteRow === "function") {
        window.confirmDeleteRow(rowIdx, specNum);
      }
    } else if (action === "edit") {
      if (typeof openEditModal === "function") openEditModal(rowIdx);
      else if (typeof window.openEditModal === "function") window.openEditModal(rowIdx);
    } else if (action === "view") {
      if (typeof viewDetail === "function") viewDetail(rowIdx);
      else if (typeof window.viewDetail === "function") window.viewDetail(rowIdx);
    }
  });
  container._hasActionsListener = true;
}

export function renderDuplicatesTable(rows, mode = state.dupMode) {
  const modeLabel = mode === "composite"
    ? `Composite (${(state.dupCompositeFields || []).join(" + ")})`
    : mode === "patient"
    ? "Patient ID"
    : "Specimen ID";
  if (!rows || !rows.length) {
    return `<div class="empty"><div class="empty-icon" style="color:var(--green)"><i class="fa-solid fa-circle-check"></i></div><div class="empty-title">No duplicates found by ${modeLabel}!</div></div>`;
  }

  let lastGroupKey = null;
  let clusterIdx = 0;
  const sCol = state.dupSortCol;
  const sDir = state.dupSortDir;
  const matchedLabel = mode === "patient" ? "Patient ID" : "Specimen #";
  const otherLabel = mode === "patient" ? "Specimen #" : "Patient ID";

  return `
    <table class="dup-table">
      <thead>
        <tr>
          <th class="col-check" style="text-align: center;">
            <input type="checkbox" id="dup-select-all" onchange="toggleSelectAllDups(this.checked)" title="Select all on this page" />
          </th>
          ${renderSortHeader("Row", "ROW_IDX", sCol, sDir, "sortDuplicates", 'class="col-row"')}
          ${renderSortHeader(matchedLabel, "MATCHED", sCol, sDir, "sortDuplicates", 'class="col-matched"')}
          ${renderSortHeader(otherLabel, "OTHER", sCol, sDir, "sortDuplicates", 'class="col-other"')}
          <th class="col-name">Patient Name</th>
          <th class="col-agesex">Age/Sex</th>
          ${renderSortHeader("Date", "SPEC_DATE", sCol, sDir, "sortDuplicates", 'class="col-date"')}
          ${renderSortHeader("Type", "SPEC_TYPE", sCol, sDir, "sortDuplicates", 'class="col-type"')}
          ${renderSortHeader("Organism", "ORGANISM", sCol, sDir, "sortDuplicates", 'class="col-org"')}
          ${renderSortHeader("Ward", "WARD", sCol, sDir, "sortDuplicates", 'class="col-ward"')}
          <th class="col-actions">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map((r, idx) => {
            let groupKey;
            if (mode === "composite") {
              groupKey = getCompositeGroupKey(r, state.dupCompositeFields) || "(BLANK)";
            } else {
              const keyVal =
                mode === "patient" ? r.PATIENT_ID || "" : r.SPEC_NUM || "";
              groupKey = keyVal.trim().toUpperCase() || "(BLANK)";
            }
            const isNewGroup = idx > 0 && groupKey !== lastGroupKey;
            if (idx === 0 || groupKey !== lastGroupKey) {
              clusterIdx++;
              lastGroupKey = groupKey;
            }

            const clusterClass = `dup-cluster-${clusterIdx % 2}`;
            const startClass = isNewGroup ? "dup-group-start" : "";

            const matchedVal =
              mode === "patient" ? r.PATIENT_ID || "—" : r.SPEC_NUM || "—";
            const otherVal =
              mode === "patient" ? r.SPEC_NUM || "—" : r.PATIENT_ID || "—";
            const safeSpecNumAttr = escapeHtml(r.SPEC_NUM || '');
            const fullName = r.FULL_NAME || '—';
            const specType = r.SPEC_TYPE || '—';
            const ward = r.WARD || '—';
            const safeAgeSex = escapeHtml(formatAgeSex(r.AGE, r.SEX));
            const safeDate = escapeHtml(fmtDate(r.SPEC_DATE));
            const rowIdxNum = parseInt(r.ROW_IDX, 10);

            const safeMatchedVal = escapeHtml(matchedVal);
            const safeOtherVal = escapeHtml(otherVal);
            const safeFullName = escapeHtml(fullName);
            const safeSpecType = escapeHtml(specType);
            const safeWard = escapeHtml(ward);

            return `
            <tr class="dup-row ${clusterClass} ${startClass}">
              <td class="col-check" style="text-align: center;">
                <input type="checkbox" class="dup-row-check" value="${rowIdxNum}" onchange="updateDupSelectedState()" />
              </td>
              <td class="mono col-row" style="color:var(--text3);font-size:11px">#${rowIdxNum}</td>
              <td class="mono col-matched" style="font-size:11.5px;font-weight:700;color:var(--accent)" title="${safeMatchedVal}"><span class="cell-truncate">${safeMatchedVal}</span></td>
              <td class="mono col-other" style="font-size:11.5px;color:var(--text2)" title="${safeOtherVal}"><span class="cell-truncate">${safeOtherVal}</span></td>
              <td class="pt-name col-name" title="${safeFullName}"><span class="cell-truncate">${safeFullName}</span></td>
              <td class="col-agesex">${safeAgeSex}</td>
              <td class="col-date" style="white-space:nowrap;font-size:11.5px">${safeDate}</td>
              <td class="col-type" title="${safeSpecType}"><span class="cell-truncate">${safeSpecType}</span></td>
              <td class="col-org">${renderOrgBadge(r.ORGANISM)}</td>
              <td class="col-ward" title="${safeWard}"><span class="cell-truncate">${safeWard}</span></td>
              <td class="col-actions" style="text-align: right; white-space: nowrap;">
                <div class="dup-actions-group row-actions-group">
                  <button type="button" class="btn btn-ghost btn-icon-sm" data-action="edit" data-row-idx="${rowIdxNum}" title="Edit / correct this isolate" aria-label="Edit isolate">
                    <i class="fa-solid fa-pen-to-square"></i>
                  </button>
                  <button type="button" class="btn btn-ghost btn-icon-sm" data-action="view" data-row-idx="${rowIdxNum}" title="View isolate details" aria-label="View isolate details">
                    <i class="fa-solid fa-eye"></i>
                  </button>
                  <button type="button" class="btn btn-danger btn-icon-sm" data-action="delete" data-row-idx="${rowIdxNum}" data-spec-num="${safeSpecNumAttr}" title="Delete this isolate" aria-label="Delete isolate">
                    <i class="fa-solid fa-trash-can"></i>
                  </button>
                </div>
              </td>
            </tr>`;
          })
          .join("")}
      </tbody>
    </table>`;
}

export function toggleSelectAllDups(checked) {
  const checkboxes = document.querySelectorAll(".dup-row-check");
  checkboxes.forEach((cb) => {
    cb.checked = checked;
  });
  updateDupSelectedState();
}

export function updateDupSelectedState() {
  const checkboxes = Array.from(document.querySelectorAll(".dup-row-check"));
  const checked = checkboxes.filter((cb) => cb.checked);
  const count = checked.length;

  const countEl = document.getElementById("dup-selected-count");
  if (countEl) countEl.textContent = count;

  const btn = document.getElementById("dup-delete-selected-btn");
  if (btn) {
    btn.disabled = count === 0;
    btn.style.opacity = count === 0 ? "0.5" : "1";
    btn.style.cursor = count === 0 ? "not-allowed" : "pointer";
  }

  const selectAll = document.getElementById("dup-select-all");
  if (selectAll && checkboxes.length > 0) {
    selectAll.checked = count === checkboxes.length;
    selectAll.indeterminate = count > 0 && count < checkboxes.length;
  } else if (selectAll) {
    selectAll.checked = false;
    selectAll.indeterminate = false;
  }
}

export const debouncedLoadDups = debounce(() => loadDuplicates(1), 350);

export async function previewBatchDedup() {
  if (!state.currentDb) return toast("Open a database first", "warn");
  const mode = state.dupMode || "spec";
  const compositeFields = mode === "composite" ? state.dupCompositeFields : undefined;

  const preview = await api("/api/delete-duplicates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, compositeFields, dryRun: true })
  });
  if (preview.error) return toast(preview.error, "error");
  if (!preview.deleteCount) {
    return toast("No duplicate clusters to remove under the current rule", "info");
  }

  const ruleLabel = mode === "composite"
    ? `Composite (${(compositeFields || []).join(" + ")})`
    : mode === "patient"
    ? "Patient ID"
    : "Specimen ID";

  const title = document.getElementById("confirm-title");
  const body = document.getElementById("confirm-body");
  const okBtn = document.getElementById("confirm-ok-btn");
  if (title) title.textContent = "Dry-Run Preview: Batch Deduplication";
  if (okBtn) okBtn.textContent = `Delete ${preview.deleteCount} Duplicate(s)`;

  const clusterRowsHtml = (preview.clusters || []).slice(0, 50).map((c) => `
    <tr>
      <td class="mono" style="font-size:11px">#${c.keepRowIdx}</td>
      <td class="mono" style="font-size:11px;color:var(--red)">${c.deleteRowIndices.map((n) => `#${n}`).join(", ")}</td>
      <td style="font-size:11.5px">${escapeHtml(c.patientId || "—")}</td>
      <td style="font-size:11.5px">${escapeHtml(c.specDate || "—")}</td>
      <td style="font-size:11.5px">${escapeHtml(c.organism || "—")}</td>
      <td style="font-size:11.5px">${escapeHtml(c.specType || "—")}</td>
    </tr>
  `).join("");

  if (body) {
    body.innerHTML = `
      <div style="font-size:13px;margin-bottom:12px">
        <div><strong>Rule:</strong> ${escapeHtml(ruleLabel)}</div>
        <div style="display:flex;gap:16px;margin-top:8px;padding:10px 12px;background:var(--bg2);border:1px solid var(--border);border-radius:8px">
          <div><span style="color:var(--text3);font-size:11px">Clusters</span><div style="font-weight:700;font-size:15px">${preview.clusterCount.toLocaleString()}</div></div>
          <div><span style="color:var(--text3);font-size:11px">Records Kept</span><div style="font-weight:700;font-size:15px;color:var(--green)">${preview.keepCount.toLocaleString()}</div></div>
          <div><span style="color:var(--text3);font-size:11px">To Delete</span><div style="font-weight:700;font-size:15px;color:var(--red)">${preview.deleteCount.toLocaleString()}</div></div>
        </div>
      </div>
      <div style="max-height:220px;overflow:auto;border:1px solid var(--border);border-radius:6px">
        <table style="width:100%;border-collapse:collapse;font-size:12px">
          <thead>
            <tr style="background:var(--bg2);text-align:left">
              <th style="padding:6px">Keep</th>
              <th style="padding:6px">Delete</th>
              <th style="padding:6px">Patient ID</th>
              <th style="padding:6px">Date</th>
              <th style="padding:6px">Organism</th>
              <th style="padding:6px">Spec Type</th>
            </tr>
          </thead>
          <tbody>${clusterRowsHtml}</tbody>
        </table>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;font-size:11.5px;color:var(--text3)">
        <span>${preview.clusters.length > 50 ? "Showing first 50 clusters." : ""} No database changes have been made yet.</span>
        <button type="button" class="btn btn-ghost btn-sm" id="btn-export-dedup-dryrun">
          <i class="fa-solid fa-file-csv"></i> Export Dry-Run CSV
        </button>
      </div>
      ${getOriginalBackupNoticeHtml()}
    `;
    const exportBtn = document.getElementById("btn-export-dedup-dryrun");
    if (exportBtn) {
      exportBtn.onclick = () => {
        const header = "Keep_ROW_IDX,Delete_ROW_IDXs,Cluster_Size,PATIENT_ID,SPEC_NUM,SPEC_DATE,ORGANISM,SPEC_TYPE";
        const lines = [header, ...(preview.clusters || []).map((c) => [
          csvCell(c.keepRowIdx),
          csvCell(c.deleteRowIndices.join(";")),
          csvCell(c.clusterSize),
          csvCell(c.patientId),
          csvCell(c.specNum),
          csvCell(c.specDate),
          csvCell(c.organism),
          csvCell(c.specType)
        ].join(","))];
        const blob = new Blob([lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `dedup_dry_run_${mode}.csv`;
        a.click();
        URL.revokeObjectURL(url);
      };
    }
  }

  state.confirmAction = async () => {
    const res = await api("/api/delete-duplicates", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode, compositeFields, dryRun: false })
    });
    if (res.error) return toast(res.error, "error");
    if (res.backupFilename) state.sessionBackupCreated = true;
    recordAuditEvent({
      action: "deduplicate",
      description: `Batch deduplication (${ruleLabel})`,
      affectedCount: res.changes || 0,
      records: res.deletedRecords || []
    });
    const bkpNote = res.backupFilename ? ` (backup: ${res.backupFilename})` : "";
    toast(`Deleted ${res.changes} duplicate isolate(s) (${ruleLabel})${bkpNote}`, "success");
    notifyDataMutated("delete-duplicates");
  };

  const confirmModal = document.getElementById("confirm-modal");
  if (confirmModal) confirmModal.classList.add("open");
}

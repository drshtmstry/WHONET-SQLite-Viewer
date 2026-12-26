/**
 * WHONET SQLite Viewer - Modern ES Module Entry Point
 * Orchestrates state, views, WASM SQLite engine, and UI interactions.
 */

// ── Vercel Web Analytics ──
import { inject, pageview, track } from "./utils/analytics.js";

// Initialize Vercel Analytics tracking
inject();

// ── State & API ──
import {
  state,
  isLocalHost,
  setRuntimeBadge,
  updateCurrentFileDisplay,
} from "./state/store.js";
import { api, API_BASE } from "./api/client.js";

// ── Utils & UI Helpers ──
import {
  escapeHtml,
  fmtDate,
  formatAmrMonthLabel,
  debounce,
  isSqliteDatabase,
  isSampleDb,
} from "./utils/formatters.js";
import { naturalKey, naturalCompare } from "./utils/natural-sort.js";
import { getOrganismName, renderOrgBadge } from "./utils/organisms.js";
import { renderSortHeader, renderPagination } from "./ui/table.js";
import { toast } from "./ui/toast.js";

// ── Modals & Dialogs ──
import {
  viewDetail,
  closeModal,
  startEdit,
  saveEdit,
  cancelEdit,
  openEditModal,
  closeEditModal,
  saveEditModal,
  confirmDeleteRow,
  confirmDeleteDupGroup,
  confirmDeleteSelectedDups,
  closeConfirm,
  executeConfirm,
  onDataMutated,
} from "./ui/modal.js";
import {
  openBackupModal,
  closeBackupModal,
  createSafeBackup,
  restoreBackupFile,
} from "./ui/backup-modal.js";

// ── Database & Filesystem ──
import {
  getSqlJs,
  wasmSelect,
  wasmRun,
  ensureWasmFunctions,
  normaliseSchema,
  autoSaveToHandle,
  saveToFileHandle,
  exportSqliteDatabase,
} from "./db/wasm.js";
import {
  saveWhonetFolderHandle,
  getSavedWhonetFolderHandle,
  scanWhonetFolder,
  restoreWhonetFolder,
  chooseWhonetFolder,
  triggerStandardFolderPicker,
  handleFolderSelected,
  renderLaunchDbSelect,
  checkNoticeModal,
  proceedToDataSourceModal,
  closeDisclaimerModal,
  selectFromLaunchList,
  triggerBrowseFile,
  triggerStandardFilePicker,
  handleLaunchFileUpload,
  loadSampleFromLaunch,
} from "./db/filesystem.js";

// ── Page Controllers ──
import {
  loadStats,
  setChartTypeMode,
  onPeriodFilterChange,
  resetChartZoom,
  updateDashboardCharts,
  renderDbSelector,
  switchDb,
  loadSampleDatabase,
  handleFileUpload,
  handleFileDrop,
  closeCurrentDatabase,
} from "./pages/dashboard.js";
import {
  sortIsolates,
  loadIsolates,
  renderIsolatesTable,
  debouncedLoadIsolates,
  toggleIsolateCol,
} from "./pages/isolates.js";
import {
  setDupMode,
  toggleCompositeField,
  previewBatchDedup,
  sortDuplicates,
  groupRows,
  loadDuplicates,
  renderDuplicatesTable,
  toggleSelectAllDups,
  updateDupSelectedState,
  debouncedLoadDups,
} from "./pages/duplicates.js";
import {
  loadMonthlyAmrData,
  renderAmrTable,
  getAmrRowsData,
  copyAmrTableTsv,
  copyAmrTableFormatted,
} from "./pages/monthly-amr.js";
import {
  loadAntibiogram,
  setAntibiogramGrouping,
  setAntibiogramMetric,
  setAntibiogramMinIsolates,
  setAntibiogramDedupMode,
  setAntibiogramPeriodPreset,
  handleDateInputChange,
  handleModalDateInputChange,
  scopeAntibiogramToPrimaryYear,
  inspectAntibiogramBadDates,
  dismissAntibiogramDateBanner,
  openAntibiogramOptionsModal,
  closeAntibiogramOptionsModal,
  applyAntibiogramOptions,
  exportAntibiogramCsv,
  copyAntibiogramTsv,
  copyAntibiogramFormatted,
  setModalMinCutoff,
  handleModalMinCutoffChange,
  handleModalPeriodPreset,
  resetAntibiogramOptionsDefaults,
  toggleHideEmptyAbx,
  openOrganismSpectrumModal,
  closeOrganismSpectrumModal,
  renderOrganismSpectrumChart,
  downloadSpectrumChartPng,
  copySpectrumChartImage,
  copySpectrumChartData,
  setAntibiogramViewMode,
  currentAntibiogramViewMode,
  setAmrTrendIndicator,
  setTrendMetric,
  renderAmrTrendChart,
  downloadAmrTrendPng,
  copyAmrTrendImage,
  copyTrendTableTsv,
  setLocationMetric,
  populateLocationOrgDropdown,
  renderLocationStratificationChart,
  copyLocationChartData,
  copyLocationChartImage,
  downloadLocationChartPng,
  copyLocationTableTsv,
} from "./pages/antibiogram.js";
import {
  refreshSqlSchema,
  initSqlAutocomplete,
  insertSQL,
  clearSQL,
  sortSqlTable,
  renderSqlResultTable,
  runSQL,
} from "./pages/sql-workspace.js";
import {
  bulkFix,
  fixCasingAndRefresh,
  renderAuditHistory,
  exportAuditCsv,
  exportAuditJson,
  clearAuditLog,
} from "./pages/fixes.js";
import {
  initResourceExplorer,
  setResourceExplorerSection,
  applyResourceFilters,
  sortResourceTable,
  setResourcePage,
  debouncedResourceSearch,
  onResourceGuidelineChange,
  onResourceOrganismChange,
  onResourceMethodChange,
  onResourceTypeChange,
  onResourceYearChange,
  onResourceHideEmptyBpChange,
  onResourceLabConfigFilterChange,
  copyResourceTableTsv,
} from "./pages/resource-explorer.js";

// ── Theme Management ──
export function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem("whonet-theme");
  } catch (e) {}

  const effectiveTheme =
    saved === "dark" || saved === "light" ? saved : "light";

  document.documentElement.setAttribute("data-theme", effectiveTheme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme)
    metaTheme.setAttribute(
      "content",
      effectiveTheme === "dark" ? "#0b0f19" : "#4f46e5",
    );

  updateThemeToggleBtn(effectiveTheme);
  if (typeof Chart !== "undefined") {
    Chart.defaults.color = effectiveTheme === "dark" ? "#e2e8f0" : "#334155";
  }
}

export function toggleTheme() {
  const currentTheme =
    document.documentElement.getAttribute("data-theme") === "dark"
      ? "dark"
      : "light";
  const newTheme = currentTheme === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", newTheme);
  try {
    localStorage.setItem("whonet-theme", newTheme);
  } catch (e) {}
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme)
    metaTheme.setAttribute(
      "content",
      newTheme === "dark" ? "#0b0f19" : "#4f46e5",
    );
  updateThemeToggleBtn(newTheme);
  if (typeof Chart !== "undefined") {
    Chart.defaults.color = newTheme === "dark" ? "#e2e8f0" : "#334155";
  }
  if (state.currentDb) {
    updateDashboardCharts();
    if (state.currentPage === "antibiogram") {
      if (currentAntibiogramViewMode === "trends") renderAmrTrendChart();
      else if (currentAntibiogramViewMode === "locations")
        renderLocationStratificationChart();
      if (
        document
          .getElementById("organism-spectrum-modal")
          ?.classList.contains("open")
      ) {
        renderOrganismSpectrumChart();
      }
    }
  }
}

export function updateThemeToggleBtn(theme) {
  const btn = document.getElementById("theme-toggle-btn");
  if (btn) {
    const icon = btn.querySelector("i");
    const label = btn.querySelector("#theme-toggle-label");
    const isDark = theme === "dark";
    if (icon) icon.className = isDark ? "fa-solid fa-sun" : "fa-solid fa-moon";
    if (label) label.textContent = isDark ? "Light Mode" : "Dark Mode";
    btn.title = isDark ? "Switch to Light Mode" : "Switch to Dark Mode";
    btn.setAttribute("aria-label", btn.title);
  }
}

// ── Sidebar Management ──
export function initSidebar() {
  let saved = null;
  try {
    saved = localStorage.getItem("whonet-sidebar-collapsed");
  } catch (e) {}

  if (saved === "true" && window.innerWidth > 760) {
    toggleSidebarCollapse(true, false);
  }

  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
      const tag = e.target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || e.target?.isContentEditable) {
        return;
      }
      e.preventDefault();
      toggleSidebar();
    }
  });
}

export function toggleSidebarCollapse(force, animate = true) {
  const sidebar = document.getElementById("app-sidebar");
  const headerToggleBtn = document.getElementById("sidebar-toggle-btn");
  if (!sidebar) return;

  const isCollapsed =
    typeof force === "boolean" ? force : !sidebar.classList.contains("collapsed");

  if (!animate) {
    const prevTransition = sidebar.style.transition;
    sidebar.style.transition = "none";
    sidebar.classList.toggle("collapsed", isCollapsed);
    void sidebar.offsetWidth;
    sidebar.style.transition = prevTransition;
  } else {
    sidebar.classList.toggle("collapsed", isCollapsed);
  }

  try {
    localStorage.setItem("whonet-sidebar-collapsed", String(isCollapsed));
  } catch (_) {}

  if (headerToggleBtn) {
    headerToggleBtn.setAttribute("aria-expanded", String(!isCollapsed));
    const headerTitle = isCollapsed ? "Expand sidebar (Ctrl+B)" : "Collapse sidebar (Ctrl+B)";
    headerToggleBtn.setAttribute("title", headerTitle);
    headerToggleBtn.setAttribute("aria-label", headerTitle);
  }

  // Trigger chart and layout resize smoothly when transition finishes
  if (animate) {
    let triggered = false;
    const triggerResize = () => {
      if (triggered) return;
      triggered = true;
      window.dispatchEvent(new Event("resize"));
    };
    const onTransitionEnd = (e) => {
      if (e.target === sidebar && e.propertyName === "width") {
        sidebar.removeEventListener("transitionend", onTransitionEnd);
        triggerResize();
      }
    };
    sidebar.addEventListener("transitionend", onTransitionEnd);
    setTimeout(triggerResize, 300);
  } else {
    window.dispatchEvent(new Event("resize"));
  }
}

export function toggleSidebar() {
  if (window.innerWidth <= 760) {
    toggleMobileSidebar();
  } else {
    toggleSidebarCollapse();
  }
}

export function toggleMobileSidebar(force) {
  const sidebar = document.getElementById("app-sidebar");
  const toggle = document.querySelector(".mobile-nav-toggle");
  const backdrop = document.querySelector(".mobile-sidebar-backdrop");
  const closeBtn = document.querySelector(".mobile-sidebar-close");
  if (!sidebar || !toggle || !backdrop) return;

  const isOpen =
    typeof force === "boolean" ? force : !sidebar.classList.contains("open");
  sidebar.classList.toggle("open", isOpen);
  backdrop.classList.toggle("open", isOpen);
  if (closeBtn) closeBtn.classList.toggle("open", isOpen);
  toggle.setAttribute("aria-expanded", String(isOpen));
  toggle.setAttribute(
    "aria-label",
    isOpen ? "Close navigation" : "Open navigation",
  );
  toggle.setAttribute("title", isOpen ? "Close navigation" : "Open navigation");
  document.body.classList.toggle("mobile-nav-open", isOpen);
}

// ── Page Routing ──
export function showPage(name) {
  toggleMobileSidebar(false);
  state.currentPage = name;
  try {
    pageview({ route: "/" + name, path: "/" + name });
  } catch (_) {}
  document
    .querySelectorAll(".page")
    .forEach((p) => p.classList.remove("active"));
  document
    .querySelectorAll(".nav-item")
    .forEach((n) => n.classList.remove("active"));

  const targetPage = document.getElementById("page-" + name);
  const targetNav = document.getElementById("nav-" + name);
  if (targetPage) targetPage.classList.add("active");
  if (targetNav) targetNav.classList.add("active");

  const mainEl = document.querySelector(".main");
  if (mainEl) {
    const noScrollPages = [
      "sql",
      "isolates",
      "duplicates",
      "resource-explorer",
    ];
    mainEl.classList.toggle("page-no-scroll", noScrollPages.includes(name));
    mainEl.classList.toggle("page-sql-active", name === "sql");
  }

  if (name === "isolates") {
    if (state.currentDb) loadIsolates(1);
    else {
      const isoBody = document.getElementById("isolates-table-body");
      const countEl = document.getElementById("isolates-count");
      if (countEl) countEl.textContent = "Open a database to view isolates";
      if (isoBody) {
        isoBody.innerHTML = `
          <div class="empty">
            <div class="empty-icon"><i class="fa-solid fa-database"></i></div>
            <div class="empty-title">No database loaded</div>
            <div class="empty-desc">Please open or upload a WHONET SQLite database to view isolates.</div>
          </div>`;
      }
    }
  }
  if (name === "fixes") {
    renderAuditHistory();
  }
  if (name === "duplicates") {
    if (state.currentDb) loadDuplicates(1);
    else {
      const dupBody = document.getElementById("dup-table-body");
      const countEl = document.getElementById("dup-count");
      const casingBanner = document.getElementById("casing-banner");
      if (casingBanner) casingBanner.style.display = "none";
      if (countEl) countEl.textContent = "Open a database to view duplicates";
      if (dupBody) {
        dupBody.innerHTML = `
          <div class="empty">
            <div class="empty-icon"><i class="fa-solid fa-database"></i></div>
            <div class="empty-title">No database loaded</div>
            <div class="empty-desc">Please open or upload a WHONET SQLite database to inspect duplicate records.</div>
          </div>`;
      }
    }
  }
  if (name === "dashboard" && state.currentDb) loadStats();
  if (name === "monthly-amr") {
    if (state.currentDb) loadMonthlyAmrData();
    else {
      const amrBody = document.getElementById("amr-table-body");
      if (amrBody) {
        amrBody.innerHTML = `
          <tr>
            <td colspan="23" style="padding: 32px; text-align: center; color: var(--text3); font-weight: 500;">
              No database loaded — please open or select a WHONET database to view surveillance data.
            </td>
          </tr>`;
      }
    }
  }
  if (name === "antibiogram") {
    if (state.currentDb) loadAntibiogram();
    else {
      const abxContainer = document.getElementById(
        "antibiogram-table-container",
      );
      if (abxContainer) {
        abxContainer.innerHTML = `
          <div style="padding: 40px; text-align: center; color: var(--text3);">
            <i class="fa-solid fa-table-cells" style="font-size: 32px; margin-bottom: 12px; color: var(--accent);"></i>
            <div style="font-size: 14px; font-weight: 600;">No Database Loaded</div>
            <div style="font-size: 12px; margin-top: 4px;">Please open or select a WHONET database to generate the cumulative antibiogram.</div>
          </div>`;
      }
    }
  }
  if (name === "sql") {
    initSqlAutocomplete();
    refreshSqlSchema();
  }
  if (name === "resource-explorer") {
    initResourceExplorer();
  }
}

// ── Connect Mutation Callback ──
onDataMutated((hint) => {
  loadStats();
  loadDuplicates(state.dupsPage || 1);
  if (state.currentPage === "isolates") {
    loadIsolates(state.isolatesPage || 1);
  }
});

// ── Real-Time External Database Auto-Refresh ──
export function handleExternalDbUpdate() {
  if (!state.currentDb) return;
  toast("Database modified on disk — refreshed data", "info");
  loadStats();
  if (state.currentPage === "isolates") {
    loadIsolates(state.isolatesPage || 1);
  } else if (state.currentPage === "duplicates") {
    loadDuplicates(state.dupsPage || 1);
  } else if (state.currentPage === "monthly-amr") {
    loadMonthlyAmrData();
  } else if (state.currentPage === "dashboard") {
    updateDashboardCharts();
  }
}

// Check for file modifications on disk when window regains focus (WASM mode)
window.addEventListener("focus", async () => {
  if (state.isWasmMode && state.activeFileHandle && !state.isModified) {
    try {
      const file = await state.activeFileHandle.getFile();
      if (state._lastFileMtime && file.lastModified > state._lastFileMtime) {
        state._lastFileMtime = file.lastModified;
        const buffer = await file.arrayBuffer();
        const SQL = await getSqlJs();
        if (state.wasmDb) {
          try {
            state.wasmDb.close();
          } catch (_) {}
        }
        state.wasmDb = new SQL.Database(new Uint8Array(buffer));
        state._schemaNormalised = false;
        ensureWasmFunctions();
        normaliseSchema();
        handleExternalDbUpdate();
      }
    } catch (_) {}
  }
});

// ── App Initialization ──
export async function init() {
  initTheme();
  initSidebar();
  initSqlAutocomplete();

  if (isLocalHost) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(API_BASE + "/api/databases", {
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      const data = await res.json();
      if (data && Array.isArray(data.databases)) {
        state.isWasmMode = false;
        state.databases = data.databases;
        state.currentDb = data.current || null;
        setRuntimeBadge("Local SQLite Server (Node.js)", true);
        renderDbSelector();
        renderLaunchDbSelect();
        if (state.currentDb) {
          await loadStats();
          refreshSqlSchema();
        } else {
          updateCurrentFileDisplay("");
        }
        return;
      }
    } catch (e) {
      console.info(
        "Local server unavailable, enabling in-browser SQLite mode:",
        e.message,
      );
    }
  }

  // Fallback to in-browser engine mode
  state.isWasmMode = true;
  setRuntimeBadge("In-Browser Engine (Client-side)", false);
  const btnOpenPath = document.getElementById("btn-open-path");
  if (btnOpenPath) btnOpenPath.style.display = "none";
  renderDbSelector();
  renderLaunchDbSelect();
  await restoreWhonetFolder();
  renderLaunchDbSelect();
}

// ── Global Event Handlers & Shortcuts ──
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    // Dismiss topmost open modal
    const openModals = Array.from(
      document.querySelectorAll(".modal-overlay.open"),
    );
    if (openModals.length > 0) {
      const topModal = openModals[openModals.length - 1];
      topModal.classList.remove("open");
      if (topModal.id === "detail-modal") closeModal();
      else if (topModal.id === "confirm-modal") closeConfirm();
      else if (topModal.id === "edit-modal") closeEditModal();
      else if (topModal.id === "disclaimer-modal") closeDisclaimerModal();
      else if (topModal.id === "organism-spectrum-modal")
        closeOrganismSpectrumModal();
      else if (topModal.id === "antibiogram-options-modal")
        closeAntibiogramOptionsModal();
    }
  }
  if (e.key === "F5" || (e.ctrlKey && e.key === "Enter")) {
    const page = document.querySelector(".page.active");
    if (page?.id === "page-sql") {
      e.preventDefault();
      runSQL();
    }
  }
});

// Close modals when clicking the dimmed backdrop
[
  "detail-modal",
  "confirm-modal",
  "edit-modal",
  "disclaimer-modal",
  "antibiogram-options-modal",
].forEach((id) => {
  const modalEl = document.getElementById(id);
  if (modalEl) {
    modalEl.addEventListener("click", (e) => {
      if (e.target === modalEl) {
        modalEl.classList.remove("open");
        if (id === "detail-modal") closeModal();
        else if (id === "confirm-modal") closeConfirm();
        else if (id === "edit-modal") closeEditModal();
        else if (id === "disclaimer-modal") closeDisclaimerModal();
        else if (id === "antibiogram-options-modal")
          closeAntibiogramOptionsModal();
      }
    });
  }
});

// Close column visibility dropdown when clicking outside
document.addEventListener("click", (e) => {
  const dropdown = document.getElementById("isolate-col-dropdown");
  if (dropdown && dropdown.classList.contains("open")) {
    if (!dropdown.contains(e.target)) {
      dropdown.classList.remove("open");
    }
  }
});

// Drag & Drop
window.addEventListener("dragover", (e) => {
  e.preventDefault();
  const dropzone = document.getElementById("global-dropzone");
  if (dropzone) dropzone.classList.add("dragover");
});

window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) {
    const dropzone = document.getElementById("global-dropzone");
    if (dropzone) dropzone.classList.remove("dragover");
  }
});

window.addEventListener("drop", (e) => {
  const files = e.dataTransfer?.files;
  if (
    files &&
    files.length > 0 &&
    files[0].name.toLowerCase().endsWith(".sqlite")
  ) {
    handleFileDrop(e);
  }
});

window.addEventListener("beforeunload", (e) => {
  if (state.isModified && state.isWasmMode) {
    e.preventDefault();
    e.returnValue = "You have unsaved changes. Leave anyway?";
  }
});

// ── Bind to window for 100% backward compatibility with index.html inline event handlers ──
Object.assign(window, {
  state,
  showPage,
  initSidebar,
  toggleSidebarCollapse,
  toggleSidebar,
  toggleMobileSidebar,
  toggleTheme,
  switchDb,
  renderDbSelector,
  loadStats,
  setChartTypeMode,
  onPeriodFilterChange,
  resetChartZoom,
  updateDashboardCharts,
  loadSampleDatabase,
  handleFileUpload,
  handleFileDrop,
  closeCurrentDatabase,
  exportSqliteDatabase,
  saveToFileHandle,
  sortIsolates,
  loadIsolates,
  debouncedLoadIsolates,
  toggleIsolateCol,
  setDupMode,
  toggleCompositeField,
  previewBatchDedup,
  sortDuplicates,
  loadDuplicates,
  debouncedLoadDups,
  toggleSelectAllDups,
  updateDupSelectedState,
  viewDetail,
  closeModal,
  startEdit,
  saveEdit,
  cancelEdit,
  openEditModal,
  closeEditModal,
  saveEditModal,
  confirmDeleteRow,
  confirmDeleteDupGroup,
  confirmDeleteSelectedDups,
  closeConfirm,
  executeConfirm,
  loadMonthlyAmrData,
  copyAmrTableTsv,
  copyAmrTableFormatted,
  loadAntibiogram,
  setAntibiogramGrouping,
  setAntibiogramMetric,
  setAntibiogramMinIsolates,
  setAntibiogramDedupMode,
  setAntibiogramPeriodPreset,
  handleDateInputChange,
  handleModalDateInputChange,
  scopeAntibiogramToPrimaryYear,
  inspectAntibiogramBadDates,
  dismissAntibiogramDateBanner,
  openAntibiogramOptionsModal,
  closeAntibiogramOptionsModal,
  applyAntibiogramOptions,
  setModalMinCutoff,
  handleModalMinCutoffChange,
  handleModalPeriodPreset,
  resetAntibiogramOptionsDefaults,
  toggleHideEmptyAbx,
  openOrganismSpectrumModal,
  closeOrganismSpectrumModal,
  renderOrganismSpectrumChart,
  downloadSpectrumChartPng,
  copySpectrumChartImage,
  copySpectrumChartData,
  setAntibiogramViewMode,
  setAmrTrendIndicator,
  setTrendMetric,
  renderAmrTrendChart,
  downloadAmrTrendPng,
  copyAmrTrendImage,
  copyTrendTableTsv,
  setLocationMetric,
  populateLocationOrgDropdown,
  renderLocationStratificationChart,
  copyLocationChartData,
  copyLocationChartImage,
  downloadLocationChartPng,
  copyLocationTableTsv,
  exportAntibiogramCsv,
  copyAntibiogramTsv,
  copyAntibiogramFormatted,
  refreshSqlSchema,
  insertSQL,
  clearSQL,
  sortSqlTable,
  runSQL,
  bulkFix,
  fixCasingAndRefresh,
  renderAuditHistory,
  exportAuditCsv,
  exportAuditJson,
  clearAuditLog,
  openBackupModal,
  closeBackupModal,
  createSafeBackup,
  restoreBackupFile,
  initResourceExplorer,
  setResourceExplorerSection,
  applyResourceFilters,
  sortResourceTable,
  setResourcePage,
  debouncedResourceSearch,
  onResourceGuidelineChange,
  onResourceOrganismChange,
  onResourceMethodChange,
  onResourceTypeChange,
  onResourceYearChange,
  onResourceHideEmptyBpChange,
  onResourceLabConfigFilterChange,
  copyResourceTableTsv,
  chooseWhonetFolder,
  triggerStandardFolderPicker,
  handleFolderSelected,
  selectFromLaunchList,
  triggerBrowseFile,
  triggerStandardFilePicker,
  handleLaunchFileUpload,
  loadSampleFromLaunch,
  proceedToDataSourceModal,
  closeDisclaimerModal,
  handleExternalDbUpdate,
  toast,
  track,
  pageview,
});

// Prompt before closing/reloading the tab if there are unsaved changes
window.addEventListener("beforeunload", (e) => {
  if (state.isModified) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// Auto-run startup: checkNoticeModal runs after init() so mode detection is
// complete before any modal logic reads state.isWasmMode.
init().then(() => checkNoticeModal());

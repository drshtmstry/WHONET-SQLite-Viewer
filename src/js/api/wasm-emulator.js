/**
 * In-Browser WASM SQLite API Emulator
 * Emulates backend HTTP API endpoints directly against sql.js in-memory database
 * for 100% offline and standalone web usage.
 */
import { state } from '../state/store.js';
import { wasmSelect, wasmRun, normaliseSchema } from '../db/wasm.js';
import { deduplicateFirstIsolates, calculateCumulativeAntibiogram } from '../utils/antibiogram-engine.js';
import {
  CUSTOM_SQL_ROW_LIMIT,
  parseRowIdx,
  classifySqlStatement,
  buildIsolatesQuery,
  buildDuplicatesQuery,
  buildChartDataQuery,
  buildDeleteDuplicatesQuery,
  buildDeduplicatePreviewQuery,
  buildUpdateFieldQuery,
  buildUpdateRowQuery,
  buildDateProfileQueries,
  buildAntibiogramDateExclusionQuery,
  buildAntibiogramIsolatesQuery
} from '../db/query-core.js';
import { aggregateMonthlyAmr } from '../utils/monthly-amr.js';
import {
  analyzeDateProfile,
  suggestSurveillancePeriods
} from '../utils/date-profile.js';

export function handleWasmApi(path, options = {}) {
  try {
    normaliseSchema();
    const url = new URL(path, 'http://dummy');
    const pathname = url.pathname;
    const body = options.body ? (typeof options.body === 'string' ? JSON.parse(options.body) : options.body) : {};

    if (pathname === '/api/stats') {
      const cols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name.toUpperCase());
      const hasSpecNum = cols.includes('SPEC_NUM');
      const hasPatientId = cols.includes('PATIENT_ID');

      const total = wasmSelect('SELECT COUNT(*) as c FROM Isolates')[0]?.c || 0;
      const dupRows = hasSpecNum ? (wasmSelect(`
        SELECT COUNT(*) as c FROM Isolates WHERE SPEC_NUM IS NOT NULL AND SPEC_NUM != '' AND UPPER(SPEC_NUM) IN (
          SELECT UPPER(SPEC_NUM) FROM Isolates WHERE SPEC_NUM IS NOT NULL AND SPEC_NUM != '' GROUP BY UPPER(SPEC_NUM) HAVING COUNT(*) > 1
        )
      `)[0]?.c || 0) : 0;
      const dupGroups = hasSpecNum ? (wasmSelect(`
        SELECT COUNT(DISTINCT UPPER(SPEC_NUM)) as c FROM Isolates WHERE SPEC_NUM IS NOT NULL AND SPEC_NUM != '' GROUP BY UPPER(SPEC_NUM) HAVING COUNT(*) > 1
      `).length || 0) : 0;

      const dupPtRows = hasPatientId ? (wasmSelect(`
        SELECT COUNT(*) as c FROM Isolates WHERE PATIENT_ID IS NOT NULL AND PATIENT_ID != '' AND UPPER(PATIENT_ID) IN (
          SELECT UPPER(PATIENT_ID) FROM Isolates WHERE PATIENT_ID IS NOT NULL AND PATIENT_ID != '' GROUP BY UPPER(PATIENT_ID) HAVING COUNT(*) > 1
        )
      `)[0]?.c || 0) : 0;
      const dupPtGroups = hasPatientId ? (wasmSelect(`
        SELECT COUNT(DISTINCT UPPER(PATIENT_ID)) as c FROM Isolates WHERE PATIENT_ID IS NOT NULL AND PATIENT_ID != '' GROUP BY UPPER(PATIENT_ID) HAVING COUNT(*) > 1
      `).length || 0) : 0;

      const organisms = cols.includes('ORGANISM')
        ? wasmSelect("SELECT DISTINCT ORGANISM FROM Isolates WHERE ORGANISM IS NOT NULL AND ORGANISM != '' ORDER BY ORGANISM").map(r => r.ORGANISM)
        : [];
      const wards = cols.includes('WARD')
        ? wasmSelect("SELECT DISTINCT WARD FROM Isolates WHERE WARD IS NOT NULL AND WARD != '' ORDER BY WARD").map(r => r.WARD)
        : [];
      const wardTypes = cols.includes('WARD_TYPE')
        ? wasmSelect("SELECT DISTINCT WARD_TYPE FROM Isolates WHERE WARD_TYPE IS NOT NULL AND WARD_TYPE != '' ORDER BY WARD_TYPE").map(r => r.WARD_TYPE)
        : [];
      const specimens = cols.includes('SPEC_TYPE')
        ? wasmSelect("SELECT DISTINCT SPEC_TYPE FROM Isolates WHERE SPEC_TYPE IS NOT NULL AND SPEC_TYPE != '' ORDER BY SPEC_TYPE").map(r => r.SPEC_TYPE)
        : [];
      const dpQueries = buildDateProfileQueries(cols);
      const auditRow = wasmSelect(dpQueries.auditSql)[0] || {};
      const monthRows = dpQueries.monthCountsSql ? wasmSelect(dpQueries.monthCountsSql) : [];
      const anomalySamples = dpQueries.anomalySamplesSql
        ? wasmSelect(dpQueries.anomalySamplesSql, dpQueries.anomalyParams)
        : [];

      const dateProfile = analyzeDateProfile({
        totalRows: auditRow.totalRows ?? total,
        missingCount: auditRow.missingCount ?? 0,
        malformedCount: auditRow.malformedCount ?? 0,
        monthRows,
        anomalySamples,
      });
      const suggestedPeriods = suggestSurveillancePeriods(dateProfile);

      const plausibleMonths = dateProfile.monthCounts.filter((m) => m.isPlausible).map((m) => m.ym);
      const months = plausibleMonths.length > 0
        ? plausibleMonths
        : dateProfile.monthCounts.map((m) => m.ym);
      const maxDate = dateProfile.maxValidDate || null;

      return { total, dupRows, dupGroups, dupPtRows, dupPtGroups, organisms, wards, wardTypes, specimens, months, maxDate, dateProfile, suggestedPeriods };
    }

    if (pathname === '/api/schema') {
      const tables = wasmSelect("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map(t => t.name);
      const columns = {};
      for (const t of tables) {
        try {
          columns[t] = wasmSelect(`PRAGMA table_info("${t.replace(/"/g, '""')}")`).map(c => c.name);
        } catch (_) {
          columns[t] = [];
        }
      }
      return { tables, columns };
    }

    if (pathname === '/api/isolates') {
      const cols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name);
      const q = buildIsolatesQuery({
        cols,
        page: parseInt(url.searchParams.get('page') || '1', 10),
        pageSize: parseInt(url.searchParams.get('pageSize') || '25', 10),
        search: url.searchParams.get('search') || '',
        organism: url.searchParams.get('organism') || '',
        ward: url.searchParams.get('ward') || '',
        month: url.searchParams.get('month') || '',
        specimen: url.searchParams.get('specimen') || url.searchParams.get('specType') || '',
        sortCol: url.searchParams.get('sortCol') || 'ROW_IDX',
        sortDir: url.searchParams.get('sortDir') || 'DESC'
      });
      const totalCount = wasmSelect(q.countSql, q.params)[0]?.c || 0;
      const rows = wasmSelect(q.rowsSql, q.params);
      return { rows, totalCount, page: q.page, pageSize: q.pageSize, sortCol: q.sortCol, sortDir: q.sortDir };
    }

    if (pathname === '/api/duplicates') {
      const dupCols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name);
      const compositeParam = url.searchParams.get('compositeFields') || '';
      const compositeFields = compositeParam
        ? compositeParam.split(',').map(s => s.trim()).filter(Boolean)
        : undefined;
      const q = buildDuplicatesQuery({
        cols: dupCols,
        page: parseInt(url.searchParams.get('page') || '1', 10),
        pageSize: parseInt(url.searchParams.get('pageSize') || '50', 10),
        mode: url.searchParams.get('mode') || 'spec',
        compositeFields,
        search: url.searchParams.get('search') || '',
        sortCol: url.searchParams.get('sortCol') || '',
        sortDir: url.searchParams.get('sortDir') || 'ASC'
      });
      const rows = wasmSelect(q.rowsSql, q.params);
      const totalCount = wasmSelect(q.countSql, q.params)[0]?.c || 0;
      const hasMixedCaseSpecNum = q.mixedCaseSql
        ? (wasmSelect(q.mixedCaseSql)[0]?.c || 0) > 0
        : false;
      return { rows, totalCount, page: q.page, pageSize: q.pageSize, mode: q.mode, compositeFields: q.compositeFields, hasMixedCaseSpecNum };
    }

    if (pathname.startsWith('/api/isolate/')) {
      const rowIdx = parseRowIdx(pathname.split('/').pop());
      if (rowIdx === null) return { error: 'Invalid row_idx' };
      const cols = wasmSelect("PRAGMA table_info(Isolates)").map((c) => c.name.toUpperCase());
      const rowIdxCol = cols.includes('ROW_IDX') ? 'ROW_IDX' : 'rowid';
      const rows = wasmSelect(`SELECT * FROM Isolates WHERE ${rowIdxCol} = ?`, [rowIdx]);
      if (!rows.length) return { error: 'Not found' };
      return { row: rows[0] };
    }

    if (pathname === '/api/delete-row') {
      const { row_idx } = body;
      const numIdx = parseInt(row_idx, 10);
      if (isNaN(numIdx)) return { error: 'Invalid row_idx' };
      const prev = wasmSelect('SELECT * FROM Isolates WHERE ROW_IDX = ?', [numIdx])[0];
      const res = wasmRun('DELETE FROM Isolates WHERE ROW_IDX = ?', [numIdx]);
      const auditRecords = prev
        ? [{
            rowIdx: numIdx,
            field: 'ROW',
            oldValue: `${prev.PATIENT_ID || ''}|${prev.SPEC_NUM || ''}|${prev.SPEC_DATE || ''}|${prev.ORGANISM || ''}`,
            newValue: '(DELETED)'
          }]
        : [];
      return { ok: true, changes: res.changes, auditRecords };
    }

    if (pathname === '/api/delete-rows') {
      const { row_indices } = body;
      if (!Array.isArray(row_indices) || !row_indices.length) {
        return { ok: true, changes: 0, auditRecords: [] };
      }
      const numIndices = row_indices.map(n => parseInt(n, 10)).filter(n => !isNaN(n));
      if (!numIndices.length) return { ok: true, changes: 0, auditRecords: [] };
      const placeholders = numIndices.map(() => '?').join(',');
      const prevRows = wasmSelect(`SELECT * FROM Isolates WHERE ROW_IDX IN (${placeholders})`, numIndices);
      const res = wasmRun(`DELETE FROM Isolates WHERE ROW_IDX IN (${placeholders})`, numIndices);
      const auditRecords = prevRows.slice(0, 2000).map((r) => ({
        rowIdx: r.ROW_IDX,
        field: 'ROW',
        oldValue: `${r.PATIENT_ID || ''}|${r.SPEC_NUM || ''}|${r.SPEC_DATE || ''}|${r.ORGANISM || ''}`,
        newValue: '(DELETED)'
      }));
      return { ok: true, changes: res.changes, auditRecords };
    }

    if (pathname === '/api/delete-duplicates') {
      const { spec_num, patient_id, mode, compositeFields, dryRun = false } = body;
      const dupCols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name);
      const previewQ = buildDeduplicatePreviewQuery({
        cols: dupCols,
        spec_num,
        patient_id,
        mode: mode || (patient_id ? 'patient' : 'spec'),
        compositeFields
      });
      if (previewQ.noop) {
        return dryRun
          ? { ok: true, dryRun: true, clusterCount: 0, keepCount: 0, deleteCount: 0, clusters: [] }
          : { ok: true, changes: 0, deletedRecords: [] };
      }
      const toDeleteRows = wasmSelect(previewQ.toDeleteSql, previewQ.params);
      if (dryRun) {
        const clusterMap = new Map();
        for (const r of toDeleteRows) {
          if (!clusterMap.has(r.cluster_key)) {
            clusterMap.set(r.cluster_key, {
              clusterKey: r.cluster_key,
              keepRowIdx: r.keep_row_idx,
              clusterSize: r.cluster_size,
              deleteRowIndices: [],
              specNum: r.SPEC_NUM || '',
              patientId: r.PATIENT_ID || '',
              specDate: r.SPEC_DATE || '',
              organism: r.ORGANISM || '',
              specType: r.SPEC_TYPE || ''
            });
          }
          clusterMap.get(r.cluster_key).deleteRowIndices.push(r.ROW_IDX);
        }
        const clusters = Array.from(clusterMap.values());
        return {
          ok: true,
          dryRun: true,
          mode: mode || 'spec',
          compositeFields: compositeFields || [],
          clusterCount: clusters.length,
          keepCount: clusters.length,
          deleteCount: toDeleteRows.length,
          clusters: clusters.slice(0, 200),
          truncated: clusters.length > 200
        };
      }

      const q = buildDeleteDuplicatesQuery({ cols: dupCols, spec_num, patient_id, mode, compositeFields });
      if (q.noop) return { ok: true, changes: 0, deletedRecords: [] };
      const res = wasmRun(q.sql, q.params);
      const deletedRecords = toDeleteRows.slice(0, 2000).map((r) => ({
        rowIdx: r.ROW_IDX,
        field: 'ROW (dedup)',
        oldValue: `${r.PATIENT_ID || ''}|${r.SPEC_NUM || ''}|${r.SPEC_DATE || ''}|${r.ORGANISM || ''}|${r.SPEC_TYPE || ''}`,
        newValue: `(DELETED; kept #${r.keep_row_idx})`
      }));
      return { ok: true, changes: res.changes, deletedRecords };
    }

    if (pathname === '/api/bulk-fix') {
      const { operation, dryRun = false } = body;
      const existingCols = wasmSelect('PRAGMA table_info(Isolates)').map(c => c.name);
      const upperMap = new Map(existingCols.map(c => [c.toUpperCase(), c]));
      const rowIdxCol = upperMap.has('ROW_IDX') ? upperMap.get('ROW_IDX') : 'rowid';

      let targetFields = [];
      let transformFn = null;
      let whereClause = '';
      let setClause = '';
      let description = '';

      if (operation === 'upper_spec_num') {
        if (!upperMap.has('SPEC_NUM')) {
          return { ok: true, dryRun: !!dryRun, description: 'SPEC_NUM column not present', changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] };
        }
        const col = upperMap.get('SPEC_NUM');
        targetFields = [col];
        transformFn = (v) => String(v).toUpperCase();
        whereClause = `${col} IS NOT NULL AND ${col} != UPPER(${col})`;
        setClause = `${col} = UPPER(${col})`;
        description = 'SPEC_NUM → UPPERCASE';
      } else if (operation === 'upper_patient_id') {
        if (!upperMap.has('PATIENT_ID')) {
          return { ok: true, dryRun: !!dryRun, description: 'PATIENT_ID column not present', changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] };
        }
        const col = upperMap.get('PATIENT_ID');
        targetFields = [col];
        transformFn = (v) => String(v).toUpperCase();
        whereClause = `${col} IS NOT NULL AND ${col} != UPPER(${col})`;
        setClause = `${col} = UPPER(${col})`;
        description = 'PATIENT_ID → UPPERCASE';
      } else if (operation === 'lower_organism') {
        if (!upperMap.has('ORGANISM')) {
          return { ok: true, dryRun: !!dryRun, description: 'ORGANISM column not present', changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] };
        }
        const col = upperMap.get('ORGANISM');
        targetFields = [col];
        transformFn = (v) => String(v).toLowerCase();
        whereClause = `${col} IS NOT NULL AND ${col} != LOWER(${col})`;
        setClause = `${col} = LOWER(${col})`;
        description = 'ORGANISM → lowercase';
      } else if (operation === 'trim_all') {
        const trimFields = ['SPEC_NUM', 'PATIENT_ID', 'WARD', 'DEPARTMENT'].filter(f => upperMap.has(f)).map(f => upperMap.get(f));
        try {
          const xinfo = wasmSelect('PRAGMA table_xinfo(Isolates)');
          const fullNameCol = xinfo.find((c) => c.name === 'FULL_NAME');
          if (fullNameCol && (fullNameCol.hidden === 0 || fullNameCol.hidden === 1)) {
            trimFields.push(fullNameCol.name);
          }
        } catch (_) {}
        if (!trimFields.length) {
          return { ok: true, dryRun: !!dryRun, description: 'No text fields to trim', changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] };
        }
        targetFields = trimFields;
        transformFn = (v) => String(v).trim();
        whereClause = trimFields.map(f => `(${f} IS NOT NULL AND ${f} != TRIM(${f}))`).join(' OR ');
        setClause = trimFields.map(f => `${f} = TRIM(${f})`).join(', ');
        description = 'Trim whitespace from text fields';
      } else {
        return { error: 'Unknown operation' };
      }

      const selectCols = [`${rowIdxCol} AS rowIdx`, ...targetFields].join(', ');
      const affectedCount = wasmSelect(`SELECT COUNT(*) AS c FROM Isolates WHERE ${whereClause}`)[0]?.c || 0;
      const auditRows = wasmSelect(`SELECT ${selectCols} FROM Isolates WHERE ${whereClause} ORDER BY ${rowIdxCol} LIMIT 2000`);

      const diffs = [];
      for (const r of auditRows) {
        for (const f of targetFields) {
          const oldVal = r[f];
          if (oldVal === null || oldVal === undefined) continue;
          const newVal = transformFn(oldVal);
          if (String(oldVal) !== newVal) {
            diffs.push({
              rowIdx: r.rowIdx,
              field: f,
              oldValue: String(oldVal),
              newValue: newVal
            });
          }
        }
      }

      if (dryRun) {
        return {
          ok: true,
          dryRun: true,
          operation,
          description,
          affectedCount,
          sampleChanges: diffs.slice(0, 50)
        };
      }

      const res = wasmRun(`UPDATE Isolates SET ${setClause} WHERE ${whereClause}`);
      return {
        ok: true,
        dryRun: false,
        operation,
        description,
        changes: res.changes,
        auditRecords: diffs
      };
    }

    if (pathname === '/api/update-field') {
      const { row_idx, field, value } = body;
      const tableCols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name);
      const q = buildUpdateFieldQuery({ tableCols, rowIdx: row_idx, field, value });
      if (q.error) return { error: q.error };
      const numIdx = parseRowIdx(row_idx);
      const prev = wasmSelect('SELECT * FROM Isolates WHERE ROW_IDX = ?', [numIdx])[0];
      const res = wasmRun(q.sql, q.params);
      const auditRecords = prev
        ? [{ rowIdx: numIdx, field, oldValue: prev[field] ?? '', newValue: value ?? '' }]
        : [];
      return { ok: true, changes: res.changes, auditRecords };
    }

    if (pathname === '/api/update-row') {
      const { row_idx, fields } = body;
      const tableCols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name);
      const q = buildUpdateRowQuery({ tableCols, rowIdx: row_idx, fields });
      if (q.error) return { error: q.error };
      if (q.noop) return { ok: true, changes: 0, auditRecords: [] };
      const numIdx = parseRowIdx(row_idx);
      const prev = wasmSelect('SELECT * FROM Isolates WHERE ROW_IDX = ?', [numIdx])[0];
      const res = wasmRun(q.sql, q.params);
      const auditRecords = [];
      if (prev && fields) {
        for (const [k, v] of Object.entries(fields)) {
          if (String(prev[k] ?? '') !== String(v ?? '')) {
            auditRecords.push({ rowIdx: numIdx, field: k, oldValue: prev[k] ?? '', newValue: v ?? '' });
          }
        }
      }
      return { ok: true, changes: res.changes, auditRecords };
    }

    if (pathname === '/api/custom-sql') {
      const { sql } = body;
      if (!sql || !String(sql).trim()) return { error: 'Empty SQL' };
      const info = classifySqlStatement(sql);
      if (!info.stripped) return { error: 'Empty SQL' };
      if (info.hasMultipleStatements) {
        return { error: 'Only a single SQL statement is allowed per execution' };
      }
      if (info.isRestricted) {
        return { error: 'ATTACH and DETACH statements are not allowed' };
      }
      if (info.isReadOnly) {
        const rows = wasmSelect(sql);
        const truncated = rows.length > CUSTOM_SQL_ROW_LIMIT;
        const limited = truncated ? rows.slice(0, CUSTOM_SQL_ROW_LIMIT) : rows;
        const columns = limited.length > 0 ? Object.keys(limited[0]) : [];
        return { type: 'select', rows: limited, columns, count: limited.length, truncated };
      }
      const res = wasmRun(sql);
      return { type: 'update', changes: res.changes };
    }

    if (pathname === '/api/monthly-amr') {
      const cols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name);
      const colExpr = (name, fallback = "NULL") => cols.includes(name) ? name : `${fallback} AS ${name}`;
      const hasDate = cols.includes('SPEC_DATE');
      const rows = hasDate ? wasmSelect(`
        SELECT ${colExpr('ROW_IDX', 'rowid')},
               ${colExpr('SPEC_NUM', "''")},
               ${colExpr('SPEC_DATE', "''")},
               ${colExpr('SPEC_TYPE', "''")},
               ${colExpr('WARD_TYPE', "''")},
               ${colExpr('WARD', "''")},
               ${colExpr('DEPARTMENT', "''")},
               ${colExpr('ORGANISM', "''")}
        FROM Isolates
        WHERE SPEC_DATE IS NOT NULL AND LENGTH(SPEC_DATE) >= 7
      `) : [];

      return aggregateMonthlyAmr(rows);
    }

    if (pathname === '/api/chart-data') {
      const param = url.searchParams.get('param') || 'ORGANISM';
      const period = url.searchParams.get('period') || 'all';
      const startDate = url.searchParams.get('startDate') || '';
      const endDate = url.searchParams.get('endDate') || '';

      const cols = wasmSelect("PRAGMA table_info(Isolates)").map(c => c.name);
      const maxDateRow = (!startDate && !endDate && period !== 'all')
        ? wasmSelect("SELECT MAX(SPEC_DATE) as m FROM Isolates WHERE SPEC_DATE IS NOT NULL AND SPEC_DATE != ''")[0]
        : null;

      const q = buildChartDataQuery({
        param,
        period,
        startDate,
        endDate,
        maxDate: maxDateRow?.m || null,
        cols
      });
      if (q.error) return { error: q.error };
      if (q.empty) return { param: q.param, period: q.period, totalFiltered: 0, rows: [] };

      const rows = wasmSelect(q.querySql, q.params);
      const totalFiltered = wasmSelect(q.totalSql, q.params)[0]?.c || 0;
      return { param: q.param, period: q.period, totalFiltered, rows };
    }

    if (pathname === '/api/antibiogram') {
      const minIsolates = parseInt(url.searchParams.get('minIsolates') || '30', 10);
      const orgFilter = (url.searchParams.get('organism') || '').trim().toLowerCase();
      const wardFilter = (url.searchParams.get('ward') || '').trim();
      const locType = (url.searchParams.get('locType') || url.searchParams.get('wardType') || '').trim().toLowerCase();
      const specFilter = (url.searchParams.get('specType') || '').trim();
      const startDate = (url.searchParams.get('startDate') || '').trim();
      const endDate = (url.searchParams.get('endDate') || '').trim();
      const dedupMode = (url.searchParams.get('dedupMode') || 'patient_first').trim();
      const episodeDays = parseInt(url.searchParams.get('episodeDays') || '30', 10);

      const tableCols = wasmSelect('PRAGMA table_info(Isolates)').map((c) => c.name);
      const abxQuery = buildAntibiogramIsolatesQuery({
        cols: tableCols,
        orgFilter,
        wardFilter,
        locType,
        specFilter,
        startDate,
        endDate
      });
      const rawIsolates = wasmSelect(abxQuery.sql, abxQuery.params);

      let excludedUndated = 0;
      let excludedOutsideRange = 0;
      if (startDate || endDate) {
        const exclQ = buildAntibiogramDateExclusionQuery({
          cols: tableCols,
          nonDateWhereClause: abxQuery.nonDateWhereClause,
          nonDateParams: abxQuery.nonDateParams,
          startDate,
          endDate,
        });
        if (exclQ) {
          const exclRow = wasmSelect(exclQ.sql, exclQ.params)[0] || {};
          excludedUndated = Number(exclRow.excludedUndated) || 0;
          excludedOutsideRange = Number(exclRow.excludedOutsideRange) || 0;
        }
      }

      const filteredIsolates = deduplicateFirstIsolates(rawIsolates, {
        mode: dedupMode,
        episodeDays,
        customLabConfig: state.customLabConfig || null
      });

      const report = calculateCumulativeAntibiogram(filteredIsolates, {
        minIsolates,
        customLabConfig: state.customLabConfig || null,
        mode: dedupMode,
        episodeDays
      });

      report.labConfigFile = state.customLabConfig?.filename || null;
      report.labName = state.customLabConfig?.metadata?.['Laboratory Name'] || null;
      report.totalRawIsolates = rawIsolates.length;
      report.startDate = startDate || null;
      report.endDate = endDate || null;
      report.excludedUndated = excludedUndated;
      report.excludedOutsideRange = excludedOutsideRange;

      return report;
    }

    return { error: `Unhandled WASM route: ${pathname}` };
  } catch (err) {
    return { error: `WASM Execution error: ${err.message}` };
  }
}

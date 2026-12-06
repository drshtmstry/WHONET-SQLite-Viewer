import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  classifySqlStatement,
  buildIsolatesQuery,
  buildDuplicatesQuery,
  buildChartDataQuery,
  buildAntibiogramIsolatesQuery,
  buildAntibiogramDateExclusionQuery,
  buildDeleteDuplicatesQuery,
  buildDeduplicatePreviewQuery,
  resolveCompositeFields,
  DEFAULT_COMPOSITE_DUP_FIELDS,
  buildUpdateFieldQuery,
  buildUpdateRowQuery
} from '../src/js/db/query-core.js';

test('antibiogram date filtering falls back to DATE_DATA when SPEC_DATE is blank', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE Isolates (SPEC_DATE TEXT, DATE_DATA TEXT, ORGANISM TEXT)`);
    db.prepare('INSERT INTO Isolates VALUES (?, ?, ?)').run('', '2025-04-15', 'eco');

    const cols = ['SPEC_DATE', 'DATE_DATA', 'ORGANISM'];
    const query = buildAntibiogramIsolatesQuery({
      cols,
      startDate: '2025-04-01',
      endDate: '2025-04-30'
    });
    const rows = db.prepare(query.sql).all(...query.params);
    assert.equal(rows.length, 1);

    const exclusionQuery = buildAntibiogramDateExclusionQuery({
      cols,
      nonDateWhereClause: query.nonDateWhereClause,
      nonDateParams: query.nonDateParams,
      startDate: '2025-04-01',
      endDate: '2025-04-30'
    });
    const exclusions = db.prepare(exclusionQuery.sql).get(...exclusionQuery.params);
    assert.equal(exclusions.excludedUndated, 0);
    assert.equal(exclusions.excludedOutsideRange, 0);
  } finally {
    db.close();
  }
});

test('classifySqlStatement strips leading comments and flags multi-statement payloads', () => {
  const c1 = classifySqlStatement('-- header comment\n/* block */ SELECT * FROM Isolates');
  assert.equal(c1.leadingKeyword, 'SELECT');
  assert.equal(c1.isReadOnly, true);
  assert.equal(c1.hasMultipleStatements, false);

  const c2 = classifySqlStatement('/* read */ WITH x AS (SELECT 1) SELECT * FROM x;');
  assert.equal(c2.leadingKeyword, 'WITH');
  assert.equal(c2.isReadOnly, true);
  assert.equal(c2.hasMultipleStatements, false);

  const c3 = classifySqlStatement('PRAGMA table_info(Isolates)');
  assert.equal(c3.isReadOnly, true);

  const c4 = classifySqlStatement('PRAGMA journal_mode = WAL');
  assert.equal(c4.isReadOnly, false);

  const c5 = classifySqlStatement('SELECT 1; DELETE FROM Isolates');
  assert.equal(c5.hasMultipleStatements, true);

  const c6 = classifySqlStatement("SELECT 'a;b' AS text_col FROM Isolates;");
  assert.equal(c6.hasMultipleStatements, false);
  assert.equal(c6.isReadOnly, true);
});

test('buildChartDataQuery validates parameter whitelist strictly', () => {
  const bad = buildChartDataQuery({ param: 'ORGANISM FROM Isolates --' });
  assert.ok(bad.error);

  const good = buildChartDataQuery({ param: 'AGE_GROUP', period: 'all' });
  assert.equal(good.error, undefined);
  assert.equal(good.param, 'AGE_GROUP');
  assert.match(good.querySql, /CASE/);
});

test('buildUpdateRowQuery and buildUpdateFieldQuery allow row_idx === 0 and filter missing columns', () => {
  const tableCols = ['ROW_IDX', 'SPEC_NUM', 'ORGANISM'];

  const qZero = buildUpdateRowQuery({
    tableCols,
    rowIdx: 0,
    fields: { SPEC_NUM: 'S-100', ORGANISM: 'eco', COMMENT: 'missing-col', EVIL_COL: 'x' }
  });
  assert.equal(qZero.error, undefined);
  assert.equal(qZero.sql, 'UPDATE Isolates SET SPEC_NUM = ?, ORGANISM = ? WHERE ROW_IDX = ?');
  assert.deepEqual(qZero.params, ['S-100', 'eco', 0]);

  const qMissingField = buildUpdateFieldQuery({
    tableCols,
    rowIdx: 0,
    field: 'SEX',
    value: 'f'
  });
  assert.match(qMissingField.error, /does not exist/);

  const qDisallowed = buildUpdateFieldQuery({
    tableCols: [...tableCols, 'CIP_NM'],
    rowIdx: 1,
    field: 'CIP_NM',
    value: '0.5'
  });
  assert.equal(qDisallowed.error, 'Field not editable');
});

test('buildDeleteDuplicatesQuery uses bound parameters instead of string interpolation', () => {
  const q = buildDeleteDuplicatesQuery({
    cols: ['ROW_IDX', 'PATIENT_ID', 'SPEC_NUM'],
    patient_id: "O'Brien's ID"
  });
  assert.doesNotMatch(q.sql, /O'Brien/);
  assert.deepEqual(q.params, ["O'Brien's ID", "O'Brien's ID"]);
});

test('buildIsolatesQuery and buildDuplicatesQuery enforce safe sort columns and generate mixedCaseSql', () => {
  const isoQ = buildIsolatesQuery({
    cols: ['ROW_IDX', 'SPEC_NUM', 'ORGANISM'],
    sortCol: 'BAD_INJECTION',
    sortDir: 'ASC; DROP TABLE Isolates',
    search: 'abc'
  });
  assert.equal(isoQ.sortCol, 'ROW_IDX');
  assert.equal(isoQ.sortDir, 'DESC');
  assert.deepEqual(isoQ.params, ['%ABC%']);

  const dupQ = buildDuplicatesQuery({
    cols: ['ROW_IDX', 'SPEC_NUM', 'PATIENT_ID'],
    mode: 'spec',
    sortCol: 'SPEC_NUM',
    sortDir: 'DESC'
  });
  assert.ok(dupQ.mixedCaseSql);
  assert.match(dupQ.rowsSql, /NATURAL_KEY\(SPEC_NUM\) DESC/);
});

test('composite deduplication groups by configured fields and preserves repeat cultures', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const naturalKeyFn = (str) =>
      str == null ? '' : String(str).toLowerCase().replace(/\d+/g, (m) => m.padStart(12, '0'));
    db.function('NATURAL_KEY', { deterministic: true, varargs: true }, naturalKeyFn);

    db.exec(`
      CREATE TABLE Isolates (
        ROW_IDX INTEGER PRIMARY KEY,
        PATIENT_ID TEXT,
        SPEC_DATE TEXT,
        ORGANISM TEXT,
        SPEC_TYPE TEXT,
        SPEC_NUM TEXT
      )
    `);
    const ins = db.prepare('INSERT INTO Isolates VALUES (?, ?, ?, ?, ?, ?)');
    ins.run(1, 'P001', '2025-05-01', 'eco', 'ur', 'S1');
    ins.run(2, 'p001', '2025-05-01', 'ECO', 'UR', 'S2');
    ins.run(3, 'P001', '2025-05-10', 'eco', 'ur', 'S3');
    ins.run(4, 'P001', '2025-05-01', 'sau', 'ur', 'S4');

    const cols = ['ROW_IDX', 'PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE', 'SPEC_NUM'];
    const resolved = resolveCompositeFields(['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE', 'BAD_COL; DROP'], cols);
    assert.deepEqual(resolved, ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE']);

    const dupQ = buildDuplicatesQuery({ cols, mode: 'composite', compositeFields: resolved });
    const dupRows = db.prepare(dupQ.rowsSql).all(...dupQ.params);
    assert.equal(dupRows.length, 2);
    assert.deepEqual(dupRows.map((r) => r.ROW_IDX), [1, 2]);

    const prevQ = buildDeduplicatePreviewQuery({ cols, mode: 'composite', compositeFields: resolved });
    const toDelete = db.prepare(prevQ.toDeleteSql).all(...prevQ.params);
    assert.equal(toDelete.length, 1);
    assert.equal(toDelete[0].ROW_IDX, 2);
    assert.equal(toDelete[0].keep_row_idx, 1);

    const delQ = buildDeleteDuplicatesQuery({ cols, mode: 'composite', compositeFields: resolved });
    const delRes = db.prepare(delQ.sql).run(...delQ.params);
    assert.equal(delRes.changes, 1);

    const remaining = db.prepare('SELECT ROW_IDX FROM Isolates ORDER BY ROW_IDX').all().map((r) => r.ROW_IDX);
    assert.deepEqual(remaining, [1, 3, 4]);
  } finally {
    db.close();
  }
});

test('resolveCompositeFields and composite deduplication queries whitelist columns and preserve distinct isolates', () => {
  const cols = ['ROW_IDX', 'PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE', 'SPEC_NUM'];
  const resolved = resolveCompositeFields(['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'BAD_COL; DROP'], cols);
  assert.deepEqual(resolved, ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM']);

  const defaults = resolveCompositeFields([], cols);
  assert.deepEqual(defaults, DEFAULT_COMPOSITE_DUP_FIELDS);

  const dupQ = buildDuplicatesQuery({
    cols,
    mode: 'composite',
    compositeFields: ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE'],
    search: 'eco'
  });
  assert.equal(dupQ.mode, 'composite');
  assert.deepEqual(dupQ.compositeFields, ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE']);
  assert.match(dupQ.rowsSql, /char\(31\)/);

  const delQ = buildDeleteDuplicatesQuery({
    cols,
    mode: 'composite',
    compositeFields: ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE']
  });
  assert.equal(delQ.noop, undefined);
  assert.match(delQ.sql, /DELETE FROM Isolates/);
  assert.match(delQ.sql, /GROUP BY/);

  const prevQ = buildDeduplicatePreviewQuery({
    cols,
    mode: 'composite',
    compositeFields: ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE']
  });
  assert.equal(prevQ.noop, false);
  assert.match(prevQ.toDeleteSql, /KeepRows/);
});

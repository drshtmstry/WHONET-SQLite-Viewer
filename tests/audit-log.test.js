import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recordAuditEvent,
  buildAuditCsv,
  buildAuditJson
} from '../src/js/utils/audit-log.js';

test('audit-log records events and exports formula-safe CSV and JSON', () => {
  const entry = recordAuditEvent({
    database: 'TEST_LAB.sqlite',
    action: 'bulk_fix:upper_spec_num',
    description: 'SPEC_NUM → UPPERCASE',
    affectedCount: 2,
    records: [
      { rowIdx: 10, field: 'SPEC_NUM', oldValue: 'abc1', newValue: 'ABC1' },
      { rowIdx: 11, field: 'SPEC_NUM', oldValue: '=cmd|calc', newValue: '=CMD|CALC' }
    ]
  });

  assert.equal(entry.database, 'TEST_LAB.sqlite');
  assert.equal(entry.affectedCount, 2);
  assert.equal(entry.records.length, 2);

  const csv = buildAuditCsv([entry]);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^Timestamp,Database,Action,Description,Affected_Count,ROW_IDX,Field,Old_Value,New_Value$/);
  // Formula-injection neutralization via csvCell
  assert.match(lines[2], /'=cmd\|calc/);

  const json = JSON.parse(buildAuditJson([entry]));
  assert.equal(json.eventCount, 1);
  assert.equal(json.events[0].records[0].rowIdx, 10);
});

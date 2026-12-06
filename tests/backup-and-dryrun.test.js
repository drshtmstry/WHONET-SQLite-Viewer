import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';

function invokeHandler(handleRequest, { method = 'GET', url = '/', headers = {}, body = null }) {
  return new Promise((resolve) => {
    const chunks = body === null
      ? []
      : [Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))];
    const req = Readable.from(chunks);
    req.method = method;
    req.url = url;
    req.headers = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );

    const outChunks = [];
    let statusCode = 200;
    let resHeaders = {};
    const res = {
      headersSent: false,
      writeHead(status, hdrs = {}) {
        statusCode = status;
        resHeaders = Object.fromEntries(
          Object.entries(hdrs).map(([k, v]) => [k.toLowerCase(), v])
        );
        this.headersSent = true;
      },
      write(chunk) {
        outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          outChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        const buf = Buffer.concat(outChunks);
        resolve({
          status: statusCode,
          headers: resHeaders,
          body: buf,
          text: () => buf.toString('utf8'),
          json: () => JSON.parse(buf.toString('utf8'))
        });
      }
    };

    handleRequest(req, res);
  });
}

test('database-safe WAL backup, PRAGMA quick_check restore, bulk-fix dryRun, and composite dedup', async (t) => {
  const tempRoot = mkdtempSync(join(tmpdir(), 'whonet-bkp-test-'));
  const tempData = join(tempRoot, 'Data');
  mkdirSync(tempData, { recursive: true });

  process.env.WHONET_DIR = tempData;
  process.env.WHONET_ROOT = tempRoot;
  process.env.WHONET_NO_WATCH = '1';
  process.env.WHONET_NO_BROWSER = '1';

  const dbPath = join(tempData, 'wal_test.sqlite');
  const seedDb = new DatabaseSync(dbPath);
  seedDb.exec('PRAGMA journal_mode = WAL;');
  seedDb.exec(`
    CREATE TABLE Isolates (
      ROW_IDX INTEGER PRIMARY KEY,
      PATIENT_ID TEXT,
      SPEC_NUM TEXT,
      SPEC_DATE TEXT,
      SPEC_TYPE TEXT,
      ORGANISM TEXT
    )
  `);
  const ins = seedDb.prepare('INSERT INTO Isolates VALUES (?, ?, ?, ?, ?, ?)');
  ins.run(1, 'p001', 's1', '2025-05-01', 'ur', 'ECO');
  ins.run(2, 'P001', 's2', '2025-05-01', 'ur', 'eco');
  ins.run(3, 'P001', 's3', '2025-05-12', 'ur', 'eco');
  seedDb.close();

  const { handleRequest } = await import('../server.js');
  t.after(async () => {
    await invokeHandler(handleRequest, { method: 'POST', url: '/api/close-database' });
    rmSync(tempRoot, { recursive: true, force: true });
  });

  // Open database
  const listRes = await invokeHandler(handleRequest, { method: 'GET', url: '/api/databases' });
  assert.equal(listRes.status, 200);
  const openRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/open-database',
    body: { filename: 'wal_test.sqlite' }
  });
  assert.equal(openRes.status, 200);
  assert.equal(openRes.json().count, 3);

  // Create online backup & verify PRAGMA quick_check
  const bkpRes = await invokeHandler(handleRequest, { method: 'POST', url: '/api/backup' });
  assert.equal(bkpRes.status, 200);
  const bkpData = bkpRes.json();
  assert.equal(bkpData.ok, true);
  assert.equal(bkpData.quickCheck, 'ok');
  assert.ok(existsSync(bkpData.path));

  // Verify backup listing & download
  const listBkpRes = await invokeHandler(handleRequest, { method: 'GET', url: '/api/backups' });
  assert.equal(listBkpRes.status, 200);
  assert.ok(listBkpRes.json().backups.some((b) => b.filename === bkpData.filename));

  const dlRes = await invokeHandler(handleRequest, {
    method: 'GET',
    url: `/api/backup/download?file=${encodeURIComponent(bkpData.filename)}`
  });
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.body.subarray(0, 15).toString('latin1'), 'SQLite format 3');

  // Dry-run bulk fix must not mutate DB
  const dryFixRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/bulk-fix',
    body: { operation: 'upper_spec_num', dryRun: true }
  });
  assert.equal(dryFixRes.status, 200);
  assert.equal(dryFixRes.json().dryRun, true);
  assert.equal(dryFixRes.json().affectedCount, 3);

  // Commit bulk fix and verify auditRecords returned
  const commitFixRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/bulk-fix',
    body: { operation: 'upper_spec_num', dryRun: false }
  });
  assert.equal(commitFixRes.status, 200);
  assert.equal(commitFixRes.json().changes, 3);
  assert.equal(commitFixRes.json().auditRecords.length, 3);
  assert.equal(commitFixRes.json().auditRecords[0].oldValue, 's1');
  assert.equal(commitFixRes.json().auditRecords[0].newValue, 'S1');

  // Composite dedup dry-run preview
  const dryDedupRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/delete-duplicates',
    body: {
      mode: 'composite',
      compositeFields: ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE'],
      dryRun: true
    }
  });
  assert.equal(dryDedupRes.status, 200);
  assert.equal(dryDedupRes.json().clusterCount, 1);
  assert.equal(dryDedupRes.json().deleteCount, 1);
  assert.deepEqual(dryDedupRes.json().clusters[0].deleteRowIndices, [2]);

  // Commit composite dedup
  const commitDedupRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/delete-duplicates',
    body: {
      mode: 'composite',
      compositeFields: ['PATIENT_ID', 'SPEC_DATE', 'ORGANISM', 'SPEC_TYPE'],
      dryRun: false
    }
  });
  assert.equal(commitDedupRes.status, 200);
  assert.equal(commitDedupRes.json().changes, 1);
  assert.equal(commitDedupRes.json().deletedRecords.length, 1);

  // Restore validated backup and verify row count returns to 3
  const restoreRes = await invokeHandler(handleRequest, {
    method: 'POST',
    url: '/api/restore-backup',
    body: { filename: bkpData.filename }
  });
  assert.equal(restoreRes.status, 200);
  assert.equal(restoreRes.json().quickCheck, 'ok');

  const statsAfterRestore = await invokeHandler(handleRequest, { method: 'GET', url: '/api/stats' });
  assert.equal(statsAfterRestore.status, 200);
  assert.equal(statsAfterRestore.json().total, 3);
});

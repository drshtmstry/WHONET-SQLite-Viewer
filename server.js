import { createServer } from "node:http";
import { DatabaseSync, backup } from "node:sqlite";
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, basename, extname, sep } from "node:path";
import { tmpdir } from "node:os";
import { URL } from "node:url";
import { exec } from "node:child_process";
import { watch } from "node:fs";

const __dirname = process.pkg
  ? dirname(process.execPath)
  : dirname(fileURLToPath(import.meta.url));
const WHONET_DIR = process.env.WHONET_DIR || "C:\\WHONET\\Data";
const WHONET_ROOT = process.env.WHONET_ROOT || "C:\\WHONET";

import {
  parseLabConfig,
  deduplicateFirstIsolates,
  calculateCumulativeAntibiogram,
  interpretAstValue,
  getApplicableBreakpoint
} from "./src/js/utils/antibiogram-engine.js";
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
  buildAntibiogramIsolatesQuery,
  normaliseIsolatesSchema
} from "./src/js/db/query-core.js";
import { aggregateMonthlyAmr } from "./src/js/utils/monthly-amr.js";
import {
  analyzeDateProfile,
  suggestSurveillancePeriods
} from "./src/js/utils/date-profile.js";

// Cached WHONET Resources Tables (CLSI Breakpoints & Intrinsic Resistance)
// Attribution: Breakpoints.txt and ExpectedResistancePhenotypes.txt parsing logic
// is adapted from AMRIE (https://github.com/WHONET-Development/AMRIE)
const breakpointCache = new Map();
const intrinsicCache = new Map();

function getWhonetResourceBreakpoints(guideline = "CLSI", year = "2026") {
  const cacheKey = `${guideline}:${year}`;
  if (breakpointCache.has(cacheKey)) {
    return breakpointCache.get(cacheKey);
  }
  const bpFile = join(WHONET_ROOT, "Resources", "Breakpoints.txt");
  if (!existsSync(bpFile)) return null;

  try {
    const content = readFileSync(bpFile, "utf8");
    const lines = content.split("\n");
    const bpByTest = {};
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split("\t");
      if (parts.length < 18) continue;
      const g = parts[0]?.trim();
      const yr = parts[1]?.trim();
      if (g !== guideline || yr !== year) continue;

      // AMRIE Filter: Only Human clinical breakpoints (HOST=Human / BREAKPOINT_TYPE=Human)
      // Exclude Animal (veterinary), ECOFF (epidemiological cutoffs), and non-human hosts
      const bpType = (parts[6] || "").trim();
      const host = (parts[7] || "").trim();
      if (bpType && bpType.toLowerCase() !== "human") continue;
      if (host && host.toLowerCase() !== "human") continue;

      const orgCode = (parts[4] || "").toLowerCase().trim();
      const testCode = (parts[12] || "").trim();
      const rVal = parseFloat(parts[13]);
      const sVal = parseFloat(parts[16]);
      if (!testCode || (isNaN(rVal) && isNaN(sVal))) continue;

      const site = (parts[8] || "").trim().toLowerCase();
      if (!bpByTest[testCode]) bpByTest[testCode] = {};

      // Prefer systemic / general rows over meningitis / UTI specific rows when resolving standard breakpoints
      if (bpByTest[testCode][orgCode]) {
        const existingSite = bpByTest[testCode][orgCode].site || "";
        if ((site.includes("meningitis") || site.includes("urinary")) && (!existingSite || existingSite === "non-meningitis" || existingSite === "parenteral")) {
          continue;
        }
      }

      bpByTest[testCode][orgCode] = {
        r: isNaN(rVal) ? null : rVal,
        s: isNaN(sVal) ? null : sVal,
        year: yr,
        site: site
      };
    }
    breakpointCache.set(cacheKey, bpByTest);
    console.log(`[WHONET-Resources] Loaded ${Object.keys(bpByTest).length} test breakpoints from ${bpFile} (${guideline} ${year})`);
    return bpByTest;
  } catch (err) {
    console.warn("[WHONET-Resources] Could not load Breakpoints.txt:", err.message);
    return null;
  }
}

function getWhonetResourceIntrinsic(guideline = "CLSI") {
  if (intrinsicCache.has(guideline)) return intrinsicCache.get(guideline);
  const intFile = join(WHONET_ROOT, "Resources", "ExpectedResistancePhenotypes.txt");
  if (!existsSync(intFile)) return null;

  try {
    const content = readFileSync(intFile, "utf8");
    const lines = content.split("\n");
    const map = {};
    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split("\t");
      if (parts.length < 8) continue;
      const g = parts[0]?.trim();
      if (g !== guideline) continue;
      const org = (parts[2] || "").toLowerCase().trim();
      const abx = (parts[6] || "").toUpperCase().trim();
      if (!org || !abx) continue;
      if (!map[org]) map[org] = [];
      if (!map[org].includes(abx)) map[org].push(abx);
    }
    intrinsicCache.set(guideline, map);
    console.log(`[WHONET-Resources] Loaded ${Object.keys(map).length} intrinsic resistance organism rules from ${intFile}`);
    return map;
  } catch (err) {
    console.warn("[WHONET-Resources] Could not load ExpectedResistancePhenotypes.txt:", err.message);
    return null;
  }
}

// Live-reload SSE clients
const liveReloadClients = new Set();

function broadcastReload() {
  for (const client of liveReloadClients) {
    try {
      client.write("data: reload\n\n");
    } catch (_) {
      liveReloadClients.delete(client);
    }
  }
}

// Watch src folder for changes to auto-reload browser
const srcDir = join(__dirname, "src");
if (!process.env.WHONET_NO_WATCH && existsSync(srcDir)) {
  let debounceTimer = null;
  watch(srcDir, { recursive: true }, (eventType, filename) => {
    if (
      filename &&
      (filename.endsWith(".html") ||
        filename.endsWith(".js") ||
        filename.endsWith(".css"))
    ) {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        console.log(
          `[Auto-Sync] File changed: ${filename}, refreshing browser tabs...`,
        );
        broadcastReload();
      }, 150);
    }
  });
}

// Auto-discover all .sqlite files in the WHONET folder (Data/ subfolder or root) and bundled sample folders
function getDbFiles() {
  const found = new Set();
  try {
    if (existsSync(WHONET_DIR)) {
      for (const f of readdirSync(WHONET_DIR)) {
        if (f.toLowerCase().endsWith(".sqlite")) found.add(f);
      }
    }
  } catch (e) {
    console.error(`Could not read ${WHONET_DIR}:`, e.message);
  }

  try {
    if (existsSync(WHONET_ROOT)) {
      for (const f of readdirSync(WHONET_ROOT)) {
        if (f.toLowerCase().endsWith(".sqlite") && f.toLowerCase() !== "whonet.sqlite") {
          found.add(f);
        }
      }
    }
  } catch (_) { }

  const sampleDirs = [
    join(__dirname, "public", "sample-data"),
    join(__dirname, "sample-data"),
  ];
  for (const dir of sampleDirs) {
    if (existsSync(dir)) {
      try {
        for (const f of readdirSync(dir)) {
          if (f.toLowerCase().endsWith(".sqlite")) found.add(f);
        }
      } catch (_) { }
    }
  }

  return Array.from(found).sort();
}

let DB_FILES = getDbFiles();

let currentDbFile = null;
let currentDbFullPath = null;
let dbWatcher = null;
let dbDebounceTimer = null;
let lastSelfWriteTime = 0;

function broadcastDataChange() {
  for (const client of liveReloadClients) {
    try {
      client.write("data: data-refresh\n\n");
    } catch (_) {
      liveReloadClients.delete(client);
    }
  }
}

function watchActiveDb() {
  if (dbWatcher) {
    try {
      dbWatcher.close();
    } catch (_) { }
    dbWatcher = null;
  }
  if (!currentDbFullPath || !existsSync(currentDbFullPath)) return;

  try {
    const targetFile = currentDbFullPath;
    const targetDir = dirname(targetFile);
    const targetBase = basename(targetFile).toLowerCase();

    dbWatcher = watch(targetDir, (eventType, filename) => {
      if (!filename) return;
      const lower = filename.toLowerCase();
      // Match the main sqlite file, wal, or journal
      if (
        lower === targetBase ||
        lower === targetBase + "-wal" ||
        lower === targetBase + "-journal"
      ) {
        // Skip if this change was triggered by our own API write within the last 1500ms
        if (Date.now() - lastSelfWriteTime < 1500) return;

        clearTimeout(dbDebounceTimer);
        dbDebounceTimer = setTimeout(() => {
          console.log(
            `[Auto-Sync] Database file updated externally on disk: ${filename}. Broadcasting data-refresh...`,
          );
          broadcastDataChange();
        }, 350);
      }
    });

    dbWatcher.on("error", (err) => {
      console.warn("DB watcher error:", err.message);
    });
  } catch (err) {
    console.warn("Could not start DB watcher:", err.message);
  }
}

function setTargetDb(filename, customPath = null) {
  currentDbFile = filename;
  if (customPath && existsSync(customPath)) {
    currentDbFullPath = customPath;
    sessionBackedUpDbs.delete(currentDbFullPath);
    watchActiveDb();
    return;
  }
  const defaultPath = join(WHONET_DIR, filename);
  if (existsSync(defaultPath)) {
    currentDbFullPath = defaultPath;
    sessionBackedUpDbs.delete(currentDbFullPath);
    watchActiveDb();
    return;
  }
  const rootPath = join(WHONET_ROOT, filename);
  if (existsSync(rootPath)) {
    currentDbFullPath = rootPath;
    sessionBackedUpDbs.delete(currentDbFullPath);
    watchActiveDb();
    return;
  }
  const sampleCandidates = [
    join(__dirname, "public", "sample-data", filename),
    join(__dirname, "sample-data", filename),
    join(__dirname, filename),
  ];
  for (const cand of sampleCandidates) {
    if (existsSync(cand)) {
      currentDbFullPath = cand;
      sessionBackedUpDbs.delete(currentDbFullPath);
      watchActiveDb();
      return;
    }
  }
  currentDbFullPath = defaultPath;
  sessionBackedUpDbs.delete(currentDbFullPath);
  watchActiveDb();
}

// Execute query with on-demand connection that closes immediately, freeing the file lock
const normalizedSchemaCache = new Map();

function ensureDatabaseSchema(db) {
  normaliseIsolatesSchema({
    getCols: () => db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name),
    getUserTables: () =>
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map((t) => t.name),
    exec: (sql) => db.exec(sql),
  });
}

function withDb(callback) {
  if (!currentDbFullPath) {
    throw new Error("No database selected");
  }
  let mtimeMs = null;
  try {
    mtimeMs = statSync(currentDbFullPath).mtimeMs;
  } catch (_) {}

  const db = new DatabaseSync(currentDbFullPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const naturalKeyFn = (str) => {
      if (str === null || str === undefined) return "";
      return String(str)
        .toLowerCase()
        .replace(/\d+/g, (m) => m.padStart(12, "0"));
    };
    db.function("NATURAL_KEY", { deterministic: true, varargs: true }, naturalKeyFn);
    db.function("natural_key", { deterministic: true, varargs: true }, naturalKeyFn);
    db.function("Natural_key", { deterministic: true, varargs: true }, naturalKeyFn);
    if (mtimeMs === null || normalizedSchemaCache.get(currentDbFullPath) !== mtimeMs) {
      ensureDatabaseSchema(db);
      try {
        normalizedSchemaCache.set(currentDbFullPath, statSync(currentDbFullPath).mtimeMs);
      } catch (_) {}
    }
    return callback(db);
  } finally {
    try {
      db.close();
    } catch (_) { }
  }
}

function formatCompactTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function getBackupDir() {
  const candidates = [];
  if (currentDbFullPath) {
    candidates.push(dirname(currentDbFullPath));
  }
  candidates.push(join(tmpdir(), "whonet-backups"));
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch (_) {}
  }
  return tmpdir();
}

function validateSqliteReadOnly(filePath) {
  let roDb = null;
  try {
    roDb = new DatabaseSync(filePath, { readOnly: true });
    const rows = roDb.prepare("PRAGMA quick_check").all();
    const ok = rows.length === 1 && rows[0]?.quick_check === "ok";
    return { ok, details: rows.map((r) => r.quick_check) };
  } catch (err) {
    return { ok: false, details: [err.message] };
  } finally {
    if (roDb) {
      try {
        roDb.close();
      } catch (_) {}
    }
  }
}

const sessionBackedUpDbs = new Set();

async function ensureSessionOriginalBackup() {
  if (!currentDbFullPath || !existsSync(currentDbFullPath)) return null;
  if (sessionBackedUpDbs.has(currentDbFullPath)) return null;
  const result = await createSafeBackupFile(currentDbFullPath, "original");
  sessionBackedUpDbs.add(currentDbFullPath);
  return result;
}

async function createSafeBackupFile(sourcePath, prefix = "original") {
  const backupDir = getBackupDir();
  const baseName = basename(sourcePath || "whonet.sqlite").replace(/\.sqlite3?$/i, "");
  const stamp = formatCompactTimestamp();
  const destName = `${baseName}_${prefix}_${stamp}.sqlite`;
  const destPath = join(backupDir, destName);

  let srcDb = null;
  try {
    srcDb = new DatabaseSync(sourcePath);
    srcDb.exec("PRAGMA busy_timeout = 5000;");
    const pages = await backup(srcDb, destPath);
    srcDb.close();
    srcDb = null;

    const qc = validateSqliteReadOnly(destPath);
    if (!qc.ok) {
      try {
        unlinkSync(destPath);
      } catch (_) {}
      throw new Error(`Backup integrity check failed (PRAGMA quick_check): ${qc.details.join("; ")}`);
    }

    const stats = statSync(destPath);
    return {
      filename: destName,
      path: destPath,
      sizeBytes: stats.size,
      pages,
      quickCheck: "ok",
      createdAt: new Date().toISOString(),
    };
  } finally {
    if (srcDb) {
      try {
        srcDb.close();
      } catch (_) {}
    }
  }
}

function getAllowedOrigin(req) {
  const origin = req?.headers?.origin;
  if (!origin) return null;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ? origin : null;
}

function getCorsHeaders(req) {
  const origin = getAllowedOrigin(req);
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Vary": "Origin",
  };
}

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json",
    ...(res._corsHeaders || {}),
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res, html) {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
  });
  res.end(html);
}

/**
 * Reads the full request body as a binary Buffer with a size cap.
 * Rejects with statusCode 413 if the cap is exceeded.
 */
function readRawBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on("data", (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > maxBytes) {
        aborted = true;
        const err = Object.assign(new Error("Request body too large"), { statusCode: 413 });
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on("end", () => {
      if (!aborted) resolvePromise(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

/**
 * Reads a UTF-8 text/JSON request body with a size cap.
 */
async function readBody(req, maxBytes = 64 * 1024) {
  const buf = await readRawBody(req, maxBytes);
  return buf.toString("utf8");
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".sqlite": "application/x-sqlite3",
  ".sqlite3": "application/x-sqlite3",
};

function handleRequest(req, res) {
  const urlObj = new URL(req.url, `http://localhost`);
  const path = urlObj.pathname;
  const rawOrigin = req.headers.origin;
  res._corsHeaders = getCorsHeaders(req);

  if (rawOrigin && !getAllowedOrigin(req)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Cross-origin requests are restricted to localhost" }));
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      ...(res._corsHeaders || {}),
      "Access-Control-Allow-Methods": "GET,POST",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  if (path === "/api/live-reload") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      ...(res._corsHeaders || {}),
    });
    res.write("data: connected\n\n");
    liveReloadClients.add(res);
    req.on("close", () => liveReloadClients.delete(res));
    return;
  }

  // Handle static assets natively from src/ and public/ with strict path containment
  const srcRoot = resolve(__dirname, "src");
  const publicRoot = resolve(__dirname, "public");
  let reqPath;
  try {
    reqPath = decodeURIComponent(path === "/" ? "/index.html" : path);
  } catch (_) {
    res.writeHead(400, { "Content-Type": "text/plain" });
    res.end("Bad request");
    return;
  }
  const relPath = reqPath.replace(/^\/+/, "");
  const staticChecks = [
    { root: srcRoot, candidate: resolve(srcRoot, relPath) },
    { root: publicRoot, candidate: resolve(publicRoot, relPath) },
  ];
  if (reqPath.startsWith("/src/")) {
    staticChecks.unshift({
      root: srcRoot,
      candidate: resolve(srcRoot, reqPath.slice(5)),
    });
  }

  for (const { root, candidate } of staticChecks) {
    if (candidate !== root && !candidate.startsWith(root + sep)) {
      continue;
    }
    if (existsSync(candidate)) {
      try {
        if (statSync(candidate).isDirectory()) continue;
        const ext = extname(candidate).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        const isDynamicDev = ext === ".html" || ext === ".js" || ext === ".css" || ext === ".json";
        const data = readFileSync(candidate);
        res.writeHead(200, {
          "Content-Type": contentType,
          ...(res._corsHeaders || {}),
          "Cache-Control": isDynamicDev
            ? "no-cache, no-store, must-revalidate"
            : "public, max-age=86400",
          "Content-Length": Buffer.byteLength(data),
        });
        return res.end(data);
      } catch (_) { }
    }
  }

  handleApi(req, res).catch((err) => {
    const status = err?.statusCode || 500;
    if (!res.headersSent) sendJson(res, { error: err.message }, status);
  });
}

async function handleApi(req, res) {
  const urlObj = new URL(req.url, `http://localhost`);
  const path = urlObj.pathname;

  if (path === "/api/backup" && req.method === "POST") {
    if (!currentDbFullPath || !existsSync(currentDbFullPath))
      return sendJson(res, { error: "No database open" }, 400);
    try {
      const result = await createSafeBackupFile(currentDbFullPath, "backup");
      return sendJson(res, { ok: true, ...result });
    } catch (e) {
      return sendJson(res, { error: e.message }, 500);
    }
  }

  if (path === "/api/backups" && req.method === "GET") {
    try {
      const backupDir = getBackupDir();
      const files = readdirSync(backupDir)
        .filter((f) => f.toLowerCase().endsWith(".sqlite"))
        .map((f) => {
          const full = join(backupDir, f);
          const st = statSync(full);
          return {
            filename: f,
            sizeBytes: st.size,
            createdAt: st.mtime.toISOString(),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return sendJson(res, { backups: files, directory: backupDir });
    } catch (e) {
      return sendJson(res, { error: e.message }, 500);
    }
  }

  if (path === "/api/backup/download" && req.method === "GET") {
    const reqFile = urlObj.searchParams.get("file") || "";
    const safeName = basename(reqFile);
    if (!safeName || !safeName.toLowerCase().endsWith(".sqlite")) {
      return sendJson(res, { error: "Invalid backup filename" }, 400);
    }
    const backupPath = join(getBackupDir(), safeName);
    if (!existsSync(backupPath)) {
      return sendJson(res, { error: "Backup file not found" }, 404);
    }
    const qc = validateSqliteReadOnly(backupPath);
    if (!qc.ok) {
      return sendJson(res, { error: `Backup failed PRAGMA quick_check: ${qc.details.join("; ")}` }, 500);
    }
    const buf = readFileSync(backupPath);
    res.writeHead(200, {
      "Content-Type": "application/x-sqlite3",
      "Content-Disposition": `attachment; filename="${safeName}"`,
      "Content-Length": buf.length,
      ...(res._corsHeaders || {}),
    });
    res.end(buf);
    return;
  }

  if (path === "/api/restore-backup" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No active database selected to restore into" }, 400);
    const body = await readBody(req);
    const { filename } = JSON.parse(body || "{}");
    const safeName = basename(filename || "");
    if (!safeName || !safeName.toLowerCase().endsWith(".sqlite")) {
      return sendJson(res, { error: "Invalid backup filename" }, 400);
    }
    const backupPath = join(getBackupDir(), safeName);
    if (!existsSync(backupPath)) {
      return sendJson(res, { error: "Backup file not found" }, 404);
    }

    const preQc = validateSqliteReadOnly(backupPath);
    if (!preQc.ok) {
      return sendJson(res, { error: `Backup rejected by PRAGMA quick_check: ${preQc.details.join("; ")}` }, 400);
    }

    let safetyBackup = null;
    if (existsSync(currentDbFullPath)) {
      safetyBackup = await createSafeBackupFile(currentDbFullPath, "pre_restore");
    }

    let srcBackupDb = null;
    try {
      lastSelfWriteTime = Date.now();
      srcBackupDb = new DatabaseSync(backupPath, { readOnly: true });
      await backup(srcBackupDb, currentDbFullPath);
      srcBackupDb.close();
      srcBackupDb = null;

      const postQc = validateSqliteReadOnly(currentDbFullPath);
      if (!postQc.ok) {
        return sendJson(res, { error: `Restored database failed PRAGMA quick_check: ${postQc.details.join("; ")}` }, 500);
      }
      normalizedSchemaCache.delete(currentDbFullPath);
      return sendJson(res, {
        ok: true,
        restored: safeName,
        safetyBackup: safetyBackup?.filename || null,
        quickCheck: "ok",
      });
    } catch (e) {
      return sendJson(res, { error: `Restore failed: ${e.message}` }, 500);
    } finally {
      if (srcBackupDb) {
        try {
          srcBackupDb.close();
        } catch (_) {}
      }
    }
  }

  if (path === "/api/schema" && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      withDb((db) => {
        const tables = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
          )
          .all()
          .map((t) => t.name);
        const columns = {};
        for (const t of tables) {
          try {
            columns[t] = db
              .prepare(`PRAGMA table_info("${t.replace(/"/g, '""')}")`)
              .all()
              .map((c) => c.name);
          } catch (_) {
            columns[t] = [];
          }
        }
        sendJson(res, { tables, columns });
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  if (path === "/api/databases" && req.method === "GET") {
    DB_FILES = getDbFiles(); // refresh from disk
    return sendJson(res, { databases: DB_FILES, current: currentDbFile });
  }

  if (path === "/api/close-database" && req.method === "POST") {
    if (dbWatcher) {
      try { dbWatcher.close(); } catch (_) {}
      dbWatcher = null;
    }
    clearTimeout(dbDebounceTimer);
    if (currentDbFullPath) sessionBackedUpDbs.delete(currentDbFullPath);
    currentDbFile = null;
    currentDbFullPath = null;
    return sendJson(res, { ok: true });
  }

  if (path === "/api/open-database" && req.method === "POST") {
    const body = await readBody(req);
    const { filename, path: customPath } = JSON.parse(body);
    if (customPath) {
      return sendJson(res, { error: "Arbitrary customPath loading is disabled" }, 403);
    }
    if (!DB_FILES.includes(filename))
      return sendJson(res, { error: "Invalid database" }, 400);
    setTargetDb(filename);
    const count = withDb((db) => db.prepare("SELECT COUNT(*) as c FROM Isolates").get());
    return sendJson(res, { ok: true, filename, count: count.c });
  }

  // Upload/drop SQLite database file (50 MB cap)
  if (path === "/api/upload-database" && req.method === "POST") {
    const filename = urlObj.searchParams.get("filename") || "uploaded.sqlite";
    const safeName = basename(filename) || "uploaded.sqlite";
    const ext = extname(safeName).toLowerCase();
    if (ext !== ".sqlite" && ext !== ".sqlite3") {
      return sendJson(res, { error: "Only .sqlite and .sqlite3 database files are allowed" }, 400);
    }
    const targetPath = join(WHONET_DIR, safeName);
    const buffer = await readRawBody(req, 50 * 1024 * 1024);
    const SQLITE_MAGIC = "SQLite format 3\0";
    if (buffer.length < 16 || buffer.subarray(0, 16).toString("latin1") !== SQLITE_MAGIC) {
      return sendJson(res, { error: "Invalid SQLite database file" }, 400);
    }
    try {
      lastSelfWriteTime = Date.now();
      // Save to WHONET_DIR if possible, otherwise dedicated temp uploads directory
      try {
        writeFileSync(targetPath, buffer);
        normalizedSchemaCache.delete(targetPath);
        setTargetDb(safeName, targetPath);
      } catch (_) {
        const uploadDir = join(tmpdir(), "whonet-uploads");
        mkdirSync(uploadDir, { recursive: true });
        const tempPath = join(uploadDir, safeName);
        writeFileSync(tempPath, buffer);
        normalizedSchemaCache.delete(tempPath);
        setTargetDb(safeName, tempPath);
      }
      DB_FILES = getDbFiles();
      if (!DB_FILES.includes(safeName)) DB_FILES.push(safeName);
      const count = withDb((db) => db.prepare("SELECT COUNT(*) as c FROM Isolates").get());
      return sendJson(res, { ok: true, filename: safeName, count: count.c, databases: DB_FILES });
    } catch (e) {
      return sendJson(res, { error: "Failed to process SQLite file: " + e.message }, 500);
    }
  }

  if (path === "/api/stats" && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      withDb((db) => {
        const total = db.prepare("SELECT COUNT(*) as c FROM Isolates").get().c;
        const cols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name.toUpperCase());
        const hasSpecNum = cols.includes("SPEC_NUM");
        const hasPatientId = cols.includes("PATIENT_ID");

        const dupInfo = hasSpecNum
          ? db.prepare(`
              SELECT COUNT(*) as dupRows, COUNT(DISTINCT UPPER(SPEC_NUM)) as dupGroups
              FROM Isolates WHERE SPEC_NUM IS NOT NULL AND SPEC_NUM != '' AND UPPER(SPEC_NUM) IN (
                SELECT UPPER(SPEC_NUM) FROM Isolates WHERE SPEC_NUM IS NOT NULL AND SPEC_NUM != '' GROUP BY UPPER(SPEC_NUM) HAVING COUNT(*) > 1
              )
            `).get()
          : { dupRows: 0, dupGroups: 0 };

        const dupPtInfo = hasPatientId
          ? db.prepare(`
              SELECT COUNT(*) as dupPtRows, COUNT(DISTINCT UPPER(PATIENT_ID)) as dupPtGroups
              FROM Isolates WHERE PATIENT_ID IS NOT NULL AND PATIENT_ID != '' AND UPPER(PATIENT_ID) IN (
                SELECT UPPER(PATIENT_ID) FROM Isolates WHERE PATIENT_ID IS NOT NULL AND PATIENT_ID != '' GROUP BY UPPER(PATIENT_ID) HAVING COUNT(*) > 1
              )
            `).get()
          : { dupPtRows: 0, dupPtGroups: 0 };

        const organisms = cols.includes("ORGANISM")
          ? db.prepare("SELECT DISTINCT ORGANISM FROM Isolates WHERE ORGANISM != '' ORDER BY ORGANISM").all().map((r) => r.ORGANISM)
          : [];
        const wards = cols.includes("WARD")
          ? db.prepare("SELECT DISTINCT WARD FROM Isolates WHERE WARD != '' ORDER BY WARD").all().map((r) => r.WARD)
          : [];
        const wardTypes = cols.includes("WARD_TYPE")
          ? db.prepare("SELECT DISTINCT WARD_TYPE FROM Isolates WHERE WARD_TYPE IS NOT NULL AND WARD_TYPE != '' ORDER BY WARD_TYPE").all().map((r) => r.WARD_TYPE)
          : [];
        const specimens = cols.includes("SPEC_TYPE")
          ? db.prepare("SELECT DISTINCT SPEC_TYPE FROM Isolates WHERE SPEC_TYPE IS NOT NULL AND SPEC_TYPE != '' ORDER BY SPEC_TYPE").all().map((r) => r.SPEC_TYPE)
          : [];
        const dpQueries = buildDateProfileQueries(cols);
        const auditRow = db.prepare(dpQueries.auditSql).get() || {};
        const monthRows = dpQueries.monthCountsSql
          ? db.prepare(dpQueries.monthCountsSql).all()
          : [];
        const anomalySamples = dpQueries.anomalySamplesSql
          ? db.prepare(dpQueries.anomalySamplesSql).all(...dpQueries.anomalyParams)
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

        sendJson(res, {
          total,
          dupRows: dupInfo?.dupRows || 0,
          dupGroups: dupInfo?.dupGroups || 0,
          dupPtRows: dupPtInfo?.dupPtRows || 0,
          dupPtGroups: dupPtInfo?.dupPtGroups || 0,
          organisms,
          wards,
          wardTypes,
          specimens,
          months,
          maxDate,
          dateProfile,
          suggestedPeriods,
        });
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  if (path === "/api/antibiogram" && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      const minIsolates = parseInt(urlObj.searchParams.get("minIsolates") || "30", 10);
      const orgFilter = (urlObj.searchParams.get("organism") || "").trim().toLowerCase();
      const wardFilter = (urlObj.searchParams.get("ward") || "").trim();
      const locType = (urlObj.searchParams.get("locType") || urlObj.searchParams.get("wardType") || "").trim().toLowerCase();
      const specFilter = (urlObj.searchParams.get("specType") || "").trim();
      const startDate = (urlObj.searchParams.get("startDate") || "").trim();
      const endDate = (urlObj.searchParams.get("endDate") || "").trim();
      const dedupMode = (urlObj.searchParams.get("dedupMode") || "patient_first").trim();
      const episodeDays = parseInt(urlObj.searchParams.get("episodeDays") || "30", 10);

      // Attempt to auto-locate matching Lab Configuration file (e.g. LABIND.BMCRI for IND-BMCRI-2024)
      let customLabConfig = null;
      try {
        if (existsSync(WHONET_ROOT)) {
          const labFiles = readdirSync(WHONET_ROOT).filter(f => f.toUpperCase().startsWith("LAB"));
          const currentBase = basename(currentDbFullPath).toUpperCase();
          // Match by prefix or suffix (e.g. IND-BMCRI -> LABIND.BMCRI)
          let matchedLabFile = labFiles.find(f => {
            const clean = f.replace(/^LAB/i, "").replace(/\.[^.]+$/, "").toUpperCase();
            return clean && currentBase.includes(clean);
          }) || labFiles.find(f => f.toUpperCase() === "LABWHO.TST") || labFiles[0];

          if (matchedLabFile) {
            const labPath = join(WHONET_ROOT, matchedLabFile);
            const content = readFileSync(labPath, "utf8");
            customLabConfig = parseLabConfig(content);
            if (customLabConfig) customLabConfig.filename = matchedLabFile;
          }
        }
      } catch (e) {
        console.warn("Could not load WHONET lab config:", e.message);
      }

      // Load official WHONET Resources Breakpoints (CLSI 2026) and Expected Resistance Phenotypes
      const guidelineYear = customLabConfig?.metadata?.["Guideline year"] ||
                            customLabConfig?.metadata?.["Dynamic breakpoints notification year"] ||
                            "2026";
      const resourceBreakpoints = getWhonetResourceBreakpoints("CLSI", guidelineYear);
      const resourceIntrinsicMap = getWhonetResourceIntrinsic("CLSI");

      if (customLabConfig) {
        customLabConfig.resourceBreakpoints = resourceBreakpoints;
        customLabConfig.resourceIntrinsicMap = resourceIntrinsicMap;
      } else if (resourceBreakpoints) {
        customLabConfig = {
          metadata: { "Guideline year": guidelineYear, "Laboratory Name": `CLSI ${guidelineYear} Official WHONET` },
          resourceBreakpoints,
          resourceIntrinsicMap
        };
      }

      withDb((db) => {
        const tableCols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
        const abxQuery = buildAntibiogramIsolatesQuery({
          cols: tableCols,
          orgFilter,
          wardFilter,
          locType,
          specFilter,
          startDate,
          endDate
        });
        const rawIsolates = db.prepare(abxQuery.sql).all(...abxQuery.params);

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
            const exclRow = db.prepare(exclQ.sql).get(...exclQ.params) || {};
            excludedUndated = Number(exclRow.excludedUndated) || 0;
            excludedOutsideRange = Number(exclRow.excludedOutsideRange) || 0;
          }
        }

        // Deduplication per user options (CLSI M39 First-Isolate, By Isolate, Episode, AST, etc.)
        const filteredIsolates = deduplicateFirstIsolates(rawIsolates, {
          mode: dedupMode,
          episodeDays,
          customLabConfig
        });

        // Calculate Antibiogram
        const report = calculateCumulativeAntibiogram(filteredIsolates, {
          minIsolates,
          customLabConfig,
          mode: dedupMode,
          episodeDays
        });

        report.labConfigFile = customLabConfig?.filename || (resourceBreakpoints ? `WHONET CLSI ${guidelineYear}` : null);
        report.labName = customLabConfig?.metadata?.["Laboratory Name"] || null;
        report.guideline = `CLSI ${guidelineYear}`;
        report.usesWhonetResources = !!resourceBreakpoints;
        report.totalRawIsolates = rawIsolates.length;
        report.startDate = startDate || null;
        report.endDate = endDate || null;
        report.excludedUndated = excludedUndated;
        report.excludedOutsideRange = excludedOutsideRange;

        sendJson(res, report);
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  if (path === "/api/duplicates" && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      withDb((db) => {
        const dupCols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
        const compositeParam = urlObj.searchParams.get("compositeFields") || "";
        const compositeFields = compositeParam
          ? compositeParam.split(",").map((s) => s.trim()).filter(Boolean)
          : undefined;
        const q = buildDuplicatesQuery({
          cols: dupCols,
          page: parseInt(urlObj.searchParams.get("page") || "1", 10),
          pageSize: parseInt(urlObj.searchParams.get("pageSize") || "50", 10),
          mode: urlObj.searchParams.get("mode") || "spec",
          compositeFields,
          search: urlObj.searchParams.get("search") || "",
          sortCol: urlObj.searchParams.get("sortCol") || "",
          sortDir: urlObj.searchParams.get("sortDir") || "ASC",
        });

        const rows = db.prepare(q.rowsSql).all(...q.params);
        const totalCount = db.prepare(q.countSql).get(...q.params).c;
        const hasMixedCaseSpecNum = q.mixedCaseSql
          ? (db.prepare(q.mixedCaseSql).get()?.c || 0) > 0
          : false;

        sendJson(res, {
          rows,
          totalCount,
          page: q.page,
          pageSize: q.pageSize,
          mode: q.mode,
          compositeFields: q.compositeFields,
          hasMixedCaseSpecNum,
        });
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  if (path === "/api/isolates" && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      withDb((db) => {
        const cols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
        const q = buildIsolatesQuery({
          cols,
          page: parseInt(urlObj.searchParams.get("page") || "1", 10),
          pageSize: parseInt(urlObj.searchParams.get("pageSize") || "25", 10),
          search: urlObj.searchParams.get("search") || "",
          organism: urlObj.searchParams.get("organism") || "",
          ward: urlObj.searchParams.get("ward") || "",
          month: urlObj.searchParams.get("month") || "",
          specimen: urlObj.searchParams.get("specimen") || urlObj.searchParams.get("specType") || "",
          sortCol: urlObj.searchParams.get("sortCol") || "ROW_IDX",
          sortDir: urlObj.searchParams.get("sortDir") || "DESC",
        });

        const rows = db.prepare(q.rowsSql).all(...q.params);
        const totalCount = db.prepare(q.countSql).get(...q.params).c;
        sendJson(res, {
          rows,
          totalCount,
          page: q.page,
          pageSize: q.pageSize,
          sortCol: q.sortCol,
          sortDir: q.sortDir,
        });
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  if (path === "/api/monthly-amr" && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      withDb((db) => {
        const cols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
        const colExpr = (name, fallback = "NULL") => cols.includes(name) ? name : `${fallback} AS ${name}`;
        const hasDate = cols.includes("SPEC_DATE");
        const rows = hasDate ? db
          .prepare(
            `
          SELECT ${colExpr("ROW_IDX", "rowid")},
                 ${colExpr("SPEC_NUM", "''")},
                 ${colExpr("SPEC_DATE", "''")},
                 ${colExpr("SPEC_TYPE", "''")},
                 ${colExpr("WARD_TYPE", "''")},
                 ${colExpr("WARD", "''")},
                 ${colExpr("DEPARTMENT", "''")},
                 ${colExpr("ORGANISM", "''")}
          FROM Isolates
          WHERE SPEC_DATE IS NOT NULL AND LENGTH(SPEC_DATE) >= 7
        `,
          )
          .all() : [];

        sendJson(res, aggregateMonthlyAmr(rows));
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  // API: Dynamic chart aggregated analytics
  if (path === "/api/chart-data" && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      const param = urlObj.searchParams.get("param") || "ORGANISM";
      const period = urlObj.searchParams.get("period") || "all";
      const startDate = urlObj.searchParams.get("startDate") || "";
      const endDate = urlObj.searchParams.get("endDate") || "";

      withDb((db) => {
        const cols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
        const maxDateRow =
          !startDate && !endDate && period !== "all"
            ? db
                .prepare(
                  "SELECT MAX(SPEC_DATE) as m FROM Isolates WHERE SPEC_DATE IS NOT NULL AND SPEC_DATE != ''",
                )
                .get()
            : null;

        const q = buildChartDataQuery({
          param,
          period,
          startDate,
          endDate,
          maxDate: maxDateRow?.m || null,
          cols,
        });
        if (q.error) {
          return sendJson(res, { error: q.error }, 400);
        }
        if (q.empty) {
          return sendJson(res, { param: q.param, period: q.period, totalFiltered: 0, rows: [] });
        }

        const rows = db.prepare(q.querySql).all(...q.params);
        const totalFiltered = db.prepare(q.totalSql).get(...q.params).c;

        sendJson(res, {
          param: q.param,
          period: q.period,
          totalFiltered,
          rows,
        });
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  if (path.startsWith("/api/isolate/") && req.method === "GET") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    try {
      const rowIdx = parseRowIdx(path.split("/").pop());
      if (rowIdx === null) return sendJson(res, { error: "Invalid row_idx" }, 400);
      withDb((db) => {
        const cols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name.toUpperCase());
        const rowIdxCol = cols.includes("ROW_IDX") ? "ROW_IDX" : "rowid";
        const row = db
          .prepare(`SELECT * FROM Isolates WHERE ${rowIdxCol} = ?`)
          .get(rowIdx);
        if (!row) return sendJson(res, { error: "Not found" }, 404);
        sendJson(res, { row });
      });
    } catch (e) {
      sendJson(res, { error: e.message }, 500);
    }
    return;
  }

  if (path === "/api/bulk-fix" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    const body = await readBody(req);
    const { operation, dryRun = false } = JSON.parse(body);

    let sessionBackup = null;
    if (!dryRun) {
      sessionBackup = await ensureSessionOriginalBackup();
    }

    withDb((db) => {
      const existingCols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
      const upperMap = new Map(existingCols.map((c) => [c.toUpperCase(), c]));
      const rowIdxCol = upperMap.has("ROW_IDX") ? upperMap.get("ROW_IDX") : "rowid";

      let targetFields = [];
      let transformFn = null;
      let whereClause = "";
      let setClause = "";
      let description = "";

      if (operation === "upper_spec_num") {
        if (!upperMap.has("SPEC_NUM")) {
          return sendJson(res, { ok: true, dryRun: !!dryRun, description: "SPEC_NUM column not present", changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] });
        }
        const col = upperMap.get("SPEC_NUM");
        targetFields = [col];
        transformFn = (v) => String(v).toUpperCase();
        whereClause = `${col} IS NOT NULL AND ${col} != UPPER(${col})`;
        setClause = `${col} = UPPER(${col})`;
        description = "SPEC_NUM → UPPERCASE";
      } else if (operation === "upper_patient_id") {
        if (!upperMap.has("PATIENT_ID")) {
          return sendJson(res, { ok: true, dryRun: !!dryRun, description: "PATIENT_ID column not present", changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] });
        }
        const col = upperMap.get("PATIENT_ID");
        targetFields = [col];
        transformFn = (v) => String(v).toUpperCase();
        whereClause = `${col} IS NOT NULL AND ${col} != UPPER(${col})`;
        setClause = `${col} = UPPER(${col})`;
        description = "PATIENT_ID → UPPERCASE";
      } else if (operation === "lower_organism") {
        if (!upperMap.has("ORGANISM")) {
          return sendJson(res, { ok: true, dryRun: !!dryRun, description: "ORGANISM column not present", changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] });
        }
        const col = upperMap.get("ORGANISM");
        targetFields = [col];
        transformFn = (v) => String(v).toLowerCase();
        whereClause = `${col} IS NOT NULL AND ${col} != LOWER(${col})`;
        setClause = `${col} = LOWER(${col})`;
        description = "ORGANISM → lowercase";
      } else if (operation === "trim_all") {
        let trimFields = ["SPEC_NUM", "PATIENT_ID", "WARD", "DEPARTMENT"].filter((f) => upperMap.has(f)).map((f) => upperMap.get(f));
        try {
          const xinfo = db.prepare("PRAGMA table_xinfo(Isolates)").all();
          const fullNameCol = xinfo.find((c) => c.name === "FULL_NAME");
          if (fullNameCol && (fullNameCol.hidden === 0 || fullNameCol.hidden === 1)) {
            trimFields.push(fullNameCol.name);
          }
        } catch (_) {}
        if (!trimFields.length) {
          return sendJson(res, { ok: true, dryRun: !!dryRun, description: "No text fields to trim", changes: 0, affectedCount: 0, sampleChanges: [], auditRecords: [] });
        }
        targetFields = trimFields;
        transformFn = (v) => String(v).trim();
        whereClause = trimFields.map((f) => `(${f} IS NOT NULL AND ${f} != TRIM(${f}))`).join(" OR ");
        setClause = trimFields.map((f) => `${f} = TRIM(${f})`).join(", ");
        description = "Trim whitespace from text fields";
      } else {
        return sendJson(res, { error: "Unknown operation" }, 400);
      }

      const selectCols = [`${rowIdxCol} AS rowIdx`, ...targetFields].join(", ");
      const countRow = db.prepare(`SELECT COUNT(*) AS c FROM Isolates WHERE ${whereClause}`).get();
      const affectedCount = countRow?.c || 0;

      const auditRows = db
        .prepare(`SELECT ${selectCols} FROM Isolates WHERE ${whereClause} ORDER BY ${rowIdxCol} LIMIT 2000`)
        .all();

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
              newValue: newVal,
            });
          }
        }
      }

      if (dryRun) {
        return sendJson(res, {
          ok: true,
          dryRun: true,
          operation,
          description,
          affectedCount,
          sampleChanges: diffs.slice(0, 50),
        });
      }

      lastSelfWriteTime = Date.now();
      const result = db.prepare(`UPDATE Isolates SET ${setClause} WHERE ${whereClause}`).run();
      return sendJson(res, {
        ok: true,
        dryRun: false,
        operation,
        description,
        changes: result.changes,
        auditRecords: diffs,
        backupFilename: sessionBackup?.filename || null,
        backupQuickCheck: sessionBackup?.quickCheck || null,
      });
    });
    return;
  }

  if (path === "/api/custom-sql" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    const body = await readBody(req);
    const { sql } = JSON.parse(body);
    if (!sql || sql.trim().length === 0)
      return sendJson(res, { error: "Empty SQL" }, 400);
    const info = classifySqlStatement(sql);
    if (!info.stripped)
      return sendJson(res, { error: "Empty SQL" }, 400);
    if (info.hasMultipleStatements)
      return sendJson(res, { error: "Only a single SQL statement is allowed per execution" }, 400);
    if (info.isRestricted)
      return sendJson(res, { error: "ATTACH and DETACH statements are not allowed" }, 400);

    let sessionBackup = null;
    if (!info.isReadOnly) {
      sessionBackup = await ensureSessionOriginalBackup();
    }

    withDb((db) => {
      const stmt = db.prepare(sql);
      if (info.isReadOnly) {
        const limited = [];
        let truncated = false;
        for (const row of stmt.iterate()) {
          if (limited.length >= CUSTOM_SQL_ROW_LIMIT) {
            truncated = true;
            break;
          }
          limited.push(row);
        }
        const columns = limited.length > 0 ? Object.keys(limited[0]) : [];
        sendJson(res, {
          type: "select",
          rows: limited,
          columns,
          count: limited.length,
          truncated,
        });
      } else {
        lastSelfWriteTime = Date.now();
        const result = stmt.run();
        sendJson(res, {
          type: "update",
          changes: result.changes,
          backupFilename: sessionBackup?.filename || null,
          backupQuickCheck: sessionBackup?.quickCheck || null,
        });
      }
    });
    return;
  }

  if (path === "/api/delete-duplicates" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    const body = await readBody(req);
    const { spec_num, patient_id, mode, compositeFields, dryRun = false } = JSON.parse(body);

    let sessionBackup = null;
    if (!dryRun) {
      sessionBackup = await ensureSessionOriginalBackup();
    }

    withDb((db) => {
      const cols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
      const previewQ = buildDeduplicatePreviewQuery({
        cols,
        spec_num,
        patient_id,
        mode: mode || (patient_id ? "patient" : "spec"),
        compositeFields,
      });
      if (previewQ.noop) {
        return sendJson(res, dryRun
          ? { ok: true, dryRun: true, clusterCount: 0, keepCount: 0, deleteCount: 0, clusters: [] }
          : { ok: true, changes: 0, deletedRecords: [] });
      }

      const toDeleteRows = db.prepare(previewQ.toDeleteSql).all(...previewQ.params);
      if (dryRun) {
        const clusterMap = new Map();
        for (const r of toDeleteRows) {
          if (!clusterMap.has(r.cluster_key)) {
            clusterMap.set(r.cluster_key, {
              clusterKey: r.cluster_key,
              keepRowIdx: r.keep_row_idx,
              clusterSize: r.cluster_size,
              deleteRowIndices: [],
              specNum: r.SPEC_NUM || "",
              patientId: r.PATIENT_ID || "",
              specDate: r.SPEC_DATE || "",
              organism: r.ORGANISM || "",
              specType: r.SPEC_TYPE || "",
            });
          }
          clusterMap.get(r.cluster_key).deleteRowIndices.push(r.ROW_IDX);
        }
        const clusters = Array.from(clusterMap.values());
        return sendJson(res, {
          ok: true,
          dryRun: true,
          mode: mode || "spec",
          compositeFields: compositeFields || [],
          clusterCount: clusters.length,
          keepCount: clusters.length,
          deleteCount: toDeleteRows.length,
          clusters: clusters.slice(0, 200),
          truncated: clusters.length > 200,
        });
      }

      const q = buildDeleteDuplicatesQuery({ cols, spec_num, patient_id, mode, compositeFields });
      if (q.noop) return sendJson(res, { ok: true, changes: 0, deletedRecords: [] });
      lastSelfWriteTime = Date.now();
      const result = db.prepare(q.sql).run(...q.params);
      const deletedRecords = toDeleteRows.slice(0, 2000).map((r) => ({
        rowIdx: r.ROW_IDX,
        field: "ROW (dedup)",
        oldValue: `${r.PATIENT_ID || ""}|${r.SPEC_NUM || ""}|${r.SPEC_DATE || ""}|${r.ORGANISM || ""}|${r.SPEC_TYPE || ""}`,
        newValue: `(DELETED; kept #${r.keep_row_idx})`,
      }));
      sendJson(res, {
        ok: true,
        changes: result.changes,
        deletedRecords,
        backupFilename: sessionBackup?.filename || null,
        backupQuickCheck: sessionBackup?.quickCheck || null,
      });
    });
    return;
  }

  // API: delete single row
  if (path === "/api/delete-row" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    const body = await readBody(req);
    const { row_idx } = JSON.parse(body);
    const numIdx = parseInt(row_idx, 10);
    if (isNaN(numIdx))
      return sendJson(res, { error: "Invalid row_idx" }, 400);
    const sessionBackup = await ensureSessionOriginalBackup();
    lastSelfWriteTime = Date.now();
    withDb((db) => {
      const prev = db.prepare("SELECT * FROM Isolates WHERE ROW_IDX = ?").get(numIdx);
      const result = db.prepare("DELETE FROM Isolates WHERE ROW_IDX = ?").run(numIdx);
      const auditRecords = prev
        ? [{
            rowIdx: numIdx,
            field: "ROW",
            oldValue: `${prev.PATIENT_ID || ""}|${prev.SPEC_NUM || ""}|${prev.SPEC_DATE || ""}|${prev.ORGANISM || ""}`,
            newValue: "(DELETED)",
          }]
        : [];
      sendJson(res, {
        ok: true,
        changes: result.changes,
        auditRecords,
        backupFilename: sessionBackup?.filename || null,
        backupQuickCheck: sessionBackup?.quickCheck || null,
      });
    });
    return;
  }

  // API: delete multiple rows (batch)
  if (path === "/api/delete-rows" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    const body = await readBody(req);
    const { row_indices } = JSON.parse(body);
    if (!Array.isArray(row_indices) || !row_indices.length)
      return sendJson(res, { ok: true, changes: 0, auditRecords: [] });
    const numIndices = row_indices.map(n => parseInt(n, 10)).filter(n => !isNaN(n));
    if (!numIndices.length)
      return sendJson(res, { ok: true, changes: 0, auditRecords: [] });
    const sessionBackup = await ensureSessionOriginalBackup();
    lastSelfWriteTime = Date.now();
    withDb((db) => {
      const placeholders = numIndices.map(() => "?").join(",");
      const prevRows = db.prepare(`SELECT * FROM Isolates WHERE ROW_IDX IN (${placeholders})`).all(...numIndices);
      const result = db.prepare(`DELETE FROM Isolates WHERE ROW_IDX IN (${placeholders})`).run(...numIndices);
      const auditRecords = prevRows.slice(0, 2000).map((r) => ({
        rowIdx: r.ROW_IDX,
        field: "ROW",
        oldValue: `${r.PATIENT_ID || ""}|${r.SPEC_NUM || ""}|${r.SPEC_DATE || ""}|${r.ORGANISM || ""}`,
        newValue: "(DELETED)",
      }));
      sendJson(res, {
        ok: true,
        changes: result.changes,
        auditRecords,
        backupFilename: sessionBackup?.filename || null,
        backupQuickCheck: sessionBackup?.quickCheck || null,
      });
    });
    return;
  }

  if (path === "/api/update-field" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    const body = await readBody(req);
    const { row_idx, field, value } = JSON.parse(body);
    const sessionBackup = await ensureSessionOriginalBackup();
    withDb((db) => {
      const tableCols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
      const q = buildUpdateFieldQuery({ tableCols, rowIdx: row_idx, field, value });
      if (q.error) return sendJson(res, { error: q.error }, 400);
      const prev = db.prepare("SELECT * FROM Isolates WHERE ROW_IDX = ?").get(parseRowIdx(row_idx));
      lastSelfWriteTime = Date.now();
      const result = db.prepare(q.sql).run(...q.params);
      const auditRecords = prev
        ? [{ rowIdx: parseRowIdx(row_idx), field, oldValue: prev[field] ?? "", newValue: value ?? "" }]
        : [];
      sendJson(res, {
        ok: true,
        changes: result.changes,
        auditRecords,
        backupFilename: sessionBackup?.filename || null,
        backupQuickCheck: sessionBackup?.quickCheck || null,
      });
    });
    return;
  }

  // API: batch update multiple fields for an isolate row
  if (path === "/api/update-row" && req.method === "POST") {
    if (!currentDbFullPath)
      return sendJson(res, { error: "No database open" }, 400);
    const body = await readBody(req);
    const { row_idx, fields } = JSON.parse(body);
    const sessionBackup = await ensureSessionOriginalBackup();
    withDb((db) => {
      const tableCols = db.prepare("PRAGMA table_info(Isolates)").all().map((c) => c.name);
      const q = buildUpdateRowQuery({ tableCols, rowIdx: row_idx, fields });
      if (q.error) return sendJson(res, { error: q.error }, 400);
      if (q.noop) return sendJson(res, { ok: true, changes: 0, auditRecords: [] });
      const numIdx = parseRowIdx(row_idx);
      const prev = db.prepare("SELECT * FROM Isolates WHERE ROW_IDX = ?").get(numIdx);
      lastSelfWriteTime = Date.now();
      const result = db.prepare(q.sql).run(...q.params);
      const auditRecords = [];
      if (prev && fields) {
        for (const [k, v] of Object.entries(fields)) {
          if (String(prev[k] ?? "") !== String(v ?? "")) {
            auditRecords.push({ rowIdx: numIdx, field: k, oldValue: prev[k] ?? "", newValue: v ?? "" });
          }
        }
      }
      sendJson(res, {
        ok: true,
        changes: result.changes,
        auditRecords,
        backupFilename: sessionBackup?.filename || null,
        backupQuickCheck: sessionBackup?.quickCheck || null,
      });
    });
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
}

function openBrowser(url) {
  if (process.env.WHONET_NO_BROWSER === "1") return;
  try {
    if (process.platform === "win32") {
      exec(`cmd.exe /c start "" "${url}"`, (err) => {
        if (err) {
          exec(`powershell.exe -Command "Start-Process '${url}'"`, () => { });
        }
      });
    } else if (process.platform === "darwin") {
      exec(`open "${url}"`, () => { });
    } else {
      exec(`xdg-open "${url}"`, () => { });
    }
  } catch (e) {
    console.error("Auto-open failed:", e.message);
  }
}

const isMainModule =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 7890;
const server = createServer(handleRequest);

export { handleRequest, server };

if (isMainModule) {
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.log(
        `\n\u{1F9EC} WHONET SQLite Viewer is already running on port ${PORT}!`,
      );
      console.log(`   Opening: http://localhost:${PORT}\n`);
      openBrowser(`http://localhost:${PORT}`);
      process.exit(0);
    } else {
      console.error("Server error:", err);
      process.exit(1);
    }
  });

  server.listen(PORT, "127.0.0.1", () => {
    const boundPort = server.address()?.port || PORT;
    console.log("\n\u{1F9EC} WHONET SQLite Viewer");
    console.log(`   Open: http://localhost:${boundPort}`);
    console.log("   Press Ctrl+C to stop\n");
    console.log(`   Discovered ${DB_FILES.length} SQLite database(s) in WHONET folder`);
    openBrowser(`http://localhost:${boundPort}`);
  });
}

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function toPlainList(rows) {
  return rows.map((row) => ({ ...row }));
}

export function createDatabase(dbPath = path.resolve('atlas.db')) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS diagnostic_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      category TEXT NOT NULL,
      event TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      payload_json TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_diagnostic_session_id
      ON diagnostic_events(session_id, id DESC);
  `);

  const stmts = {
    insertDiagnostic: db.prepare(`
      INSERT INTO diagnostic_events (session_id, category, event, level, payload_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    listDiagnostics: db.prepare(`
      SELECT * FROM diagnostic_events
      WHERE session_id = ?
      ORDER BY id DESC
      LIMIT ?
    `),
    countDiagnosticsByCategory: db.prepare(`
      SELECT category, level, COUNT(*) AS count
      FROM diagnostic_events
      WHERE session_id = ?
      GROUP BY category, level
    `),
    pruneSessionDiagnostics: db.prepare(`
      DELETE FROM diagnostic_events
      WHERE session_id = ?
        AND id <= (
          SELECT id FROM diagnostic_events
          WHERE session_id = ?
          ORDER BY id DESC
          LIMIT 1 OFFSET ?
        )
    `),
  };

  const MAX_DIAGNOSTIC_EVENTS_PER_SESSION = 1000;

  let closed = false;

  return {
    dbPath,

    insertDiagnosticEvent({ sessionId = null, category, event, level = 'info', payloadJson = null, createdAt = Date.now() }) {
      if (closed) return null;
      const result = stmts.insertDiagnostic.run(sessionId, category, event, level, payloadJson, createdAt);
      if (sessionId) {
        stmts.pruneSessionDiagnostics.run(sessionId, sessionId, MAX_DIAGNOSTIC_EVENTS_PER_SESSION);
      }
      return Number(result.lastInsertRowid);
    },

    listDiagnosticEvents(sessionId, limit = 200) {
      const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
        ? Math.max(1, Math.min(500, Math.trunc(Number(limit))))
        : 200;
      const rows = toPlainList(stmts.listDiagnostics.all(sessionId, safeLimit));
      rows.reverse();
      return rows;
    },

    summarizeDiagnosticEvents(sessionId) {
      return toPlainList(stmts.countDiagnosticsByCategory.all(sessionId));
    },

    close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

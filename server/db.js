import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function toPlain(row) {
  return row ? { ...row } : null;
}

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
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      operator_token TEXT NOT NULL UNIQUE,
      caller_token TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL DEFAULT 'Active incident',
      scenario_id TEXT,
      parent_session_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      voice_started_at INTEGER,
      voice_ended_at INTEGER,
      voice_hung_up INTEGER NOT NULL DEFAULT 0,
      voice_epoch INTEGER NOT NULL DEFAULT 0,
      voice_lease_open INTEGER NOT NULL DEFAULT 0,
      voice_relay_id TEXT,
      incident_closed INTEGER NOT NULL DEFAULT 0,
      incident_state_json TEXT NOT NULL,
      priority_alert_json TEXT,
      distress_json TEXT NOT NULL,
      map_state_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      role TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'text',
      text TEXT NOT NULL,
      occurred_at INTEGER,
      created_at INTEGER NOT NULL,
      meta_json TEXT,
      UNIQUE(session_id, seq)
    );

    CREATE INDEX IF NOT EXISTS idx_messages_session_seq
      ON messages(session_id, seq ASC);

    CREATE TABLE IF NOT EXISTS dispatch_actions (
      id TEXT NOT NULL,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'dispatch',
      status TEXT NOT NULL,
      progress TEXT,
      station_json TEXT,
      incident_snapshot_json TEXT,
      submitted_message TEXT,
      guidance_json TEXT,
      requested_at INTEGER NOT NULL,
      arrives_at INTEGER,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (session_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_dispatch_session_time
      ON dispatch_actions(session_id, requested_at ASC);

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

  // Safe migration for pre-existing DBs that had global PRIMARY KEY (id) on dispatch_actions.
  const dispatchColumns = db.prepare('PRAGMA table_info(dispatch_actions)').all();
  const dispatchPkCols = dispatchColumns.filter((col) => Number(col.pk) > 0).map((col) => col.name);
  if (dispatchPkCols.length === 1 && dispatchPkCols[0] === 'id') {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE dispatch_actions_v2 (
          id TEXT NOT NULL,
          session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
          kind TEXT NOT NULL DEFAULT 'dispatch',
          status TEXT NOT NULL,
          progress TEXT,
          station_json TEXT,
          incident_snapshot_json TEXT,
          submitted_message TEXT,
          guidance_json TEXT,
          requested_at INTEGER NOT NULL,
          arrives_at INTEGER,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (session_id, id)
        );
        INSERT INTO dispatch_actions_v2 (
          id, session_id, kind, status, progress, station_json,
          incident_snapshot_json, submitted_message, guidance_json,
          requested_at, arrives_at, updated_at
        )
        SELECT
          id, session_id, kind, status, progress, station_json,
          incident_snapshot_json, submitted_message, guidance_json,
          requested_at, arrives_at, updated_at
        FROM dispatch_actions;
        DROP TABLE dispatch_actions;
        ALTER TABLE dispatch_actions_v2 RENAME TO dispatch_actions;
        CREATE INDEX IF NOT EXISTS idx_dispatch_session_time
          ON dispatch_actions(session_id, requested_at ASC);
        COMMIT;
      `);
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error if transaction was not active.
      }
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  const stmts = {
    insertSession: db.prepare(`
      INSERT INTO sessions (
        id, operator_token, caller_token, title, scenario_id, parent_session_id,
        created_at, updated_at, voice_started_at, voice_ended_at, voice_hung_up,
        voice_epoch, voice_lease_open, voice_relay_id, incident_closed,
        incident_state_json, priority_alert_json, distress_json, map_state_json
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?
      )
    `),
    getSession: db.prepare('SELECT * FROM sessions WHERE id = ?'),
    findByOperatorToken: db.prepare('SELECT id, operator_token FROM sessions WHERE operator_token = ?'),
    findByCallerToken: db.prepare('SELECT id, caller_token FROM sessions WHERE caller_token = ?'),
    listSessions: db.prepare(`
      SELECT
        s.*,
        (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id AND m.role != 'session') AS message_count,
        (SELECT COUNT(*) FROM dispatch_actions d WHERE d.session_id = s.id) AS dispatch_count
      FROM sessions s
      ORDER BY s.updated_at DESC, s.created_at DESC
      LIMIT ?
    `),
    updateSession: db.prepare(`
      UPDATE sessions SET
        title = ?,
        scenario_id = ?,
        updated_at = ?,
        voice_started_at = ?,
        voice_ended_at = ?,
        voice_hung_up = ?,
        voice_epoch = ?,
        voice_lease_open = ?,
        voice_relay_id = ?,
        incident_closed = ?,
        incident_state_json = ?,
        priority_alert_json = ?,
        distress_json = ?,
        map_state_json = ?
      WHERE id = ?
    `),
    nextMessageSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM messages WHERE session_id = ?'),
    insertMessage: db.prepare(`
      INSERT INTO messages (id, session_id, seq, role, channel, text, occurred_at, created_at, meta_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    listMessages: db.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY seq ASC'),
    insertDispatch: db.prepare(`
      INSERT INTO dispatch_actions (
        id, session_id, kind, status, progress, station_json,
        incident_snapshot_json, submitted_message, guidance_json,
        requested_at, arrives_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    listDispatches: db.prepare('SELECT * FROM dispatch_actions WHERE session_id = ? ORDER BY requested_at ASC'),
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

    insertSession(s) {
      stmts.insertSession.run(
        s.id,
        s.operator_token,
        s.caller_token,
        s.title,
        s.scenario_id ?? null,
        s.parent_session_id ?? null,
        s.created_at,
        s.updated_at,
        s.voice_started_at ?? null,
        s.voice_ended_at ?? null,
        s.voice_hung_up ? 1 : 0,
        s.voice_epoch ?? 0,
        s.voice_lease_open ? 1 : 0,
        s.voice_relay_id ?? null,
        s.incident_closed ? 1 : 0,
        s.incident_state_json,
        s.priority_alert_json ?? null,
        s.distress_json,
        s.map_state_json,
      );
      return toPlain(stmts.getSession.get(s.id));
    },

    getSessionRow(id) {
      return toPlain(stmts.getSession.get(id));
    },

    findTokenOwner(token) {
      if (!token) return null;
      const op = toPlain(stmts.findByOperatorToken.get(token));
      if (op) return { sessionId: op.id, role: 'operator' };
      const caller = toPlain(stmts.findByCallerToken.get(token));
      if (caller) return { sessionId: caller.id, role: 'caller' };
      return null;
    },

    listSessionRows(limit = 50) {
      const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0
        ? Math.max(1, Math.min(100, Math.trunc(Number(limit))))
        : 50;
      return toPlainList(stmts.listSessions.all(safeLimit));
    },

    updateSessionRow(id, next) {
      stmts.updateSession.run(
        next.title,
        next.scenario_id ?? null,
        next.updated_at,
        next.voice_started_at ?? null,
        next.voice_ended_at ?? null,
        next.voice_hung_up ? 1 : 0,
        next.voice_epoch ?? 0,
        next.voice_lease_open ? 1 : 0,
        next.voice_relay_id ?? null,
        next.incident_closed ? 1 : 0,
        next.incident_state_json,
        next.priority_alert_json ?? null,
        next.distress_json,
        next.map_state_json,
        id,
      );
      return toPlain(stmts.getSession.get(id));
    },

    insertMessage(msg) {
      const { next_seq: seq } = toPlain(stmts.nextMessageSeq.get(msg.session_id));
      stmts.insertMessage.run(
        msg.id,
        msg.session_id,
        seq,
        msg.role,
        msg.channel ?? 'text',
        msg.text,
        msg.occurred_at ?? null,
        msg.created_at,
        msg.meta_json ?? null,
      );
      return { ...msg, seq };
    },

    listMessages(sessionId) {
      return toPlainList(stmts.listMessages.all(sessionId));
    },

    insertDispatchAction(action) {
      stmts.insertDispatch.run(
        action.id,
        action.session_id,
        action.kind ?? 'dispatch',
        action.status,
        action.progress ?? null,
        action.station_json ?? null,
        action.incident_snapshot_json ?? null,
        action.submitted_message ?? null,
        action.guidance_json ?? null,
        action.requested_at,
        action.arrives_at ?? null,
        action.updated_at,
      );
      return { ...action };
    },

    listDispatchActions(sessionId) {
      return toPlainList(stmts.listDispatches.all(sessionId));
    },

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

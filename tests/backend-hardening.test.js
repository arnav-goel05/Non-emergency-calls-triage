import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createDatabase } from '../server/db.js';
import { applyToolCall, normalizeColor } from '../server/extraction.js';
import { createAtlasServer } from '../server/index.js';
import { selectPriorityAlert } from '../server/priority-alert.js';
import { extractPromotableAddressFromUnit, resolveIncidentMap } from '../server/sg-geocoder.js';
import { DEFAULT_TOOL_RESPONSE_BATCH_MS, MAX_WS_PAYLOAD_BYTES } from '../server/voice-ws.js';

function createTempDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-hardening-${label}-`));
  return { dir, dbPath: path.join(dir, 'atlas.db') };
}

function cleanupTempDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

async function apiJson(baseUrl, pathname, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data };
}

function createFakeGeminiServer() {
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  const connections = [];
  const connWaiters = [];

  wss.on('connection', (ws) => {
    const messages = [];
    const msgWaiters = [];

    const conn = {
      ws,
      messages,
      sendJson(payload) {
        ws.send(Buffer.from(JSON.stringify(payload), 'utf8'), { binary: true });
      },
      waitForMessage(predicate, timeoutMs = 4000) {
        const existing = messages.find(predicate);
        if (existing) return Promise.resolve(existing);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            const idx = msgWaiters.findIndex((w) => w.resolve === resolve);
            if (idx !== -1) msgWaiters.splice(idx, 1);
            reject(new Error(`Timed out waiting for Gemini message. Saw ${messages.length}.`));
          }, timeoutMs);
          msgWaiters.push({ predicate, resolve, timer });
        });
      },
    };

    ws.on('message', (raw) => {
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      const parsed = JSON.parse(text);
      messages.push(parsed);
      for (let i = msgWaiters.length - 1; i >= 0; i -= 1) {
        if (msgWaiters[i].predicate(parsed)) {
          const [waiter] = msgWaiters.splice(i, 1);
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
        }
      }
    });

    connections.push(conn);
    while (connWaiters.length > 0) {
      const waiter = connWaiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(conn);
    }
  });

  function waitForConnection(index = 0, timeoutMs = 4000) {
    if (connections[index]) return Promise.resolve(connections[index]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for Gemini connection #${index}.`));
      }, timeoutMs);
      connWaiters.push({ resolve, timer });
    });
  }

  return {
    connections,
    waitForConnection,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      return `ws://127.0.0.1:${port}/ws/fake-gemini`;
    },
    async close() {
      for (const c of connections) {
        try {
          c.ws.close();
        } catch {
          // Ignore.
        }
      }
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function connectBrowserWs(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const messages = [];
  const waiters = [];
  let closeInfo = null;
  let closeResolve;
  const closePromise = new Promise((resolve) => {
    closeResolve = resolve;
  });

  ws.on('message', (raw) => {
    const parsed = JSON.parse(raw.toString('utf8'));
    messages.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].predicate(parsed)) {
        const [waiter] = waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      }
    }
  });

  ws.on('close', (code, reasonBuf) => {
    closeInfo = { code, reason: reasonBuf?.toString('utf8') || '' };
    closeResolve(closeInfo);
  });

  ws.on('error', () => {
    // Handled via closePromise or openPromise.
  });

  const openPromise = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  return {
    ws,
    messages,
    openPromise,
    closePromise,
    getCloseInfo: () => closeInfo,
    sendJson(payload) {
      ws.send(JSON.stringify(payload));
    },
    waitForMessage(predicate, timeoutMs = 4000) {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = waiters.findIndex((w) => w.resolve === resolve);
          if (idx !== -1) waiters.splice(idx, 1);
          reject(new Error(`Timed out waiting for browser WS message. Saw ${messages.length}.`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, timer });
      });
    },
    close() {
      try {
        ws.close();
      } catch {
        // Ignore.
      }
    },
  };
}

test('Hardening 1: Malformed Host header returns 400 JSON without crashing Node server', async () => {
  const { dir, dbPath } = createTempDbPath('malformed-host');
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, sseKeepaliveMs: 0 });
  try {
    const { port, url } = await app.listen(0, '127.0.0.1');

    const rawResponse = await new Promise((resolve, reject) => {
      const chunks = [];
      const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
        socket.write('GET /api/health HTTP/1.1\r\nHost: bad:host:9999\r\nConnection: close\r\n\r\n');
      });
      socket.on('data', (chunk) => chunks.push(chunk));
      socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      socket.on('error', reject);
    });

    assert.match(rawResponse, /^HTTP\/1\.1 400 Bad Request/i);
    assert.match(rawResponse, /Malformed request URL or Host header/i);

    // Server remains healthy afterwards
    const health = await apiJson(url, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 2: approveDispatch rejects async TOCTOU mutation during resolveStation even when evidenceKey is omitted', async () => {
  const { dir, dbPath } = createTempDbPath('toctou-dispatch');
  let releaseNominatim;
  let nominatimStarted;
  const startedPromise = new Promise((resolve) => {
    nominatimStarted = resolve;
  });

  const slowFetcher = async () => {
    nominatimStarted();
    await new Promise((resolve) => {
      releaseNominatim = resolve;
    });
    return {
      ok: true,
      json: async () => [
        {
          lat: '1.3009',
          lon: '103.8414',
          display_name: '150 Orchard Road, Singapore 238841',
          address: { country_code: 'sg', suburb: 'Orchard' },
        },
      ],
    };
  };

  const app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    mapFetcher: slowFetcher,
    mapMinIntervalMs: 0,
    sseKeepaliveMs: 0,
  });

  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken } = created.data;

    // Set location that requires Nominatim lookup (150 Orchard Road -> orchard-npc eligible)
    const patch1 = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { fields: { location: { value: '150 Orchard Road' } } },
    });
    assert.equal(patch1.status, 200);

    // Start dispatch WITHOUT evidenceKey — pauses inside slowFetcher
    const dispatchPromise = apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: { stationId: 'orchard-npc', mode: 'urgent-dispatch' },
    });

    await startedPromise;

    // Mutate incident location mid-lookup to an uncertain far-away Jurong address
    const patch2 = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          location: { value: '50 Jurong Gateway Road, JEM', uncertain: true },
        },
        locationNeedsReview: true,
      },
    });
    assert.equal(patch2.status, 200);

    // Release slow Nominatim response
    releaseNominatim();
    const dispatchRes = await dispatchPromise;

    assert.equal(dispatchRes.status, 409);
    assert.equal(dispatchRes.data.code, 'stale_evidence');

    const snap = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
    assert.equal(snap.data.dispatchActions.length, 0, 'No dispatch should be persisted after TOCTOU drift');
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 3: Relative/distance/generic unitOrLandmark phrases NEVER promote or overwrite verified locations', () => {
  const falsePositives = [
    '2 doors down',
    '2 levels up',
    '3 shops from lift',
    '50m from entrance',
    'Near 7 Eleven',
    'Bus 145 shelter',
    '50m from Orchard Road',
    '2 doors down from Victoria Street',
  ];

  for (const phrase of falsePositives) {
    assert.equal(
      extractPromotableAddressFromUnit(phrase),
      null,
      `extractPromotableAddressFromUnit must return null for "${phrase}"`,
    );
  }

  // Concrete SG addresses MUST still set hasExplicitStreetOrBlock = true
  for (const concrete of [
    'Block 183 Toa Payoh Central',
    'Blk 185 Toa Payoh Central, Lift Lobby B',
    'Singapore 310183',
    '200 Victoria Street, #02-11',
    '480 Lorong 6 Toa Payoh',
    '183 Toa Payoh Central',
  ]) {
    const res = extractPromotableAddressFromUnit(concrete);
    assert.ok(res, `Expected promotion for "${concrete}"`);
    assert.equal(res.hasExplicitStreetOrBlock, true, `Expected hasExplicitStreetOrBlock=true for "${concrete}"`);
  }

  // Verified incident location must remain completely intact when update_incident_facts receives false-positive unitOrLandmark
  const initial = applyToolCall(null, 'update_incident_facts', {
    summary: 'Door banging',
    incidentLocation: 'Blk 183 Toa Payoh Central',
  });
  assert.equal(initial.ok, true);

  for (const phrase of falsePositives) {
    const next = applyToolCall(initial.incident, 'update_incident_facts', {
      unitOrLandmark: phrase,
    });
    assert.equal(next.ok, true);
    assert.equal(
      next.incident.fields.location.value,
      'Blk 183 Toa Payoh Central',
      `"${phrase}" must NOT overwrite Blk 183 Toa Payoh Central`,
    );
    assert.equal(next.incident.fields.unit.value, phrase);
  }
});

test('Hardening 4: Closed/hung-up mutation guards block POST /messages, PATCH /incident, applyExtractedIncident, and markVoiceStarted with 409', async () => {
  const { dir, dbPath } = createTempDbPath('closed-guards');
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0, '127.0.0.1');

    // Session 1: hung-up voice session
    const s1 = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const ended = app.sessions.markVoiceEnded(s1.id, { reason: 'caller_hangup', hungUp: true });
    assert.equal(ended.ok, true);

    const msgAfterHangup = await apiJson(url, `/api/sessions/${s1.id}/messages`, {
      method: 'POST',
      token: s1.callerToken,
      body: { text: 'Late caller message after hangup' },
    });
    assert.equal(msgAfterHangup.status, 409);

    const restartAfterHangup = app.sessions.markVoiceStarted(s1.id, { relayId: 'relay_retry' });
    assert.equal(restartAfterHangup.ok, false);
    assert.equal(restartAfterHangup.status, 409);
    const snap1 = (await apiJson(url, `/api/sessions/${s1.id}`, { token: s1.operatorToken })).data;
    assert.equal(snap1.voiceHungUp, true);
    assert.equal(snap1.voiceLeaseOpen, false);

    // Internal final-flush option still allowed for voice proxy teardown
    const finalFlush = app.sessions.addMessage(
      s1.id,
      'operator',
      { role: 'caller', channel: 'voice', text: 'Final buffered words' },
      { allowFinalFlush: true },
    );
    assert.equal(finalFlush.ok, true);

    // Session 2: closed incident
    const s2 = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const closeRes = await apiJson(url, `/api/sessions/${s2.id}/incident`, {
      method: 'PATCH',
      token: s2.operatorToken,
      body: { incidentClosed: true },
    });
    assert.equal(closeRes.status, 200);

    const msgAfterClose = await apiJson(url, `/api/sessions/${s2.id}/messages`, {
      method: 'POST',
      token: s2.operatorToken,
      body: { text: 'Operator message after close' },
    });
    assert.equal(msgAfterClose.status, 409);

    const patchAfterClose = await apiJson(url, `/api/sessions/${s2.id}/incident`, {
      method: 'PATCH',
      token: s2.operatorToken,
      body: { title: 'Mutated after close' },
    });
    assert.equal(patchAfterClose.status, 409);

    const extractAfterClose = app.sessions.applyExtractedIncident(s2.id, {
      toolName: 'update_incident_facts',
      args: { summary: 'Late tool extraction' },
    });
    assert.equal(extractAfterClose.ok, false);
    assert.equal(extractAfterClose.status, 409);

    const voiceStartAfterClose = app.sessions.markVoiceStarted(s2.id, { relayId: 'relay_closed' });
    assert.equal(voiceStartAfterClose.ok, false);
    assert.equal(voiceStartAfterClose.status, 409);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 5: WS maxPayload enforces 256 KB cap and closes oversized frames with 1009', async () => {
  assert.equal(MAX_WS_PAYLOAD_BYTES, 256 * 1024);

  const { dir, dbPath } = createTempDbPath('ws-maxpayload');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl,
    sseKeepaliveMs: 0,
  });

  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const wsUrl = url.replace(/^http/, 'ws') + `/api/sessions/${created.id}/voice-ws?token=${created.callerToken}`;

    const browser = connectBrowserWs(wsUrl);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    // Send oversized >256 KB WS frame
    const huge = JSON.stringify({ type: 'audio', data: 'A'.repeat(300 * 1024) });
    browser.ws.send(huge);

    const closed = await browser.closePromise;
    assert.equal(closed.code, 1009, `Expected WS close code 1009 (Message Too Big), got ${closed.code}`);

    // Server stays healthy
    const health = await apiJson(url, '/api/health');
    assert.equal(health.status, 200);
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 6: Cross-session dispatch_actions.id reuse succeeds and legacy DB PK migrates cleanly', async () => {
  const { dir, dbPath } = createTempDbPath('cross-session-pk');
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0, '127.0.0.1');

    const s1 = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const s2 = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;

    for (const s of [s1, s2]) {
      await apiJson(url, `/api/sessions/${s.id}/incident`, {
        method: 'PATCH',
        token: s.operatorToken,
        body: { fields: { location: { value: 'Blk 183 Toa Payoh Central' } } },
      });
    }

    // Both sessions use identical client-supplied id: "decision-1"
    const d1 = await apiJson(url, `/api/sessions/${s1.id}/dispatch`, {
      method: 'POST',
      token: s1.operatorToken,
      body: { id: 'decision-1', stationId: 'toa-payoh-npc', mode: 'urgent-dispatch' },
    });
    assert.equal(d1.status, 201);

    const d2 = await apiJson(url, `/api/sessions/${s2.id}/dispatch`, {
      method: 'POST',
      token: s2.operatorToken,
      body: { id: 'decision-1', stationId: 'toa-payoh-npc', mode: 'urgent-dispatch' },
    });
    assert.equal(d2.status, 201);
    assert.equal(d2.data.action.id, 'decision-1');

    // Also verify guidance IDs don't collide across sessions
    const s3 = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const s4 = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const g3 = await apiJson(url, `/api/sessions/${s3.id}/guidance`, {
      method: 'POST',
      token: s3.operatorToken,
      body: { id: 'guidance-1' },
    });
    const g4 = await apiJson(url, `/api/sessions/${s4.id}/guidance`, {
      method: 'POST',
      token: s4.operatorToken,
      body: { id: 'guidance-1' },
    });
    assert.equal(g3.status, 201);
    assert.equal(g4.status, 201);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }

  // Test automatic migration of legacy schema (single-column PRIMARY KEY on id)
  const legacy = createTempDbPath('legacy-pk');
  try {
    const rawDb = new DatabaseSync(legacy.dbPath);
    rawDb.exec(`
      CREATE TABLE sessions (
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
      CREATE TABLE dispatch_actions (
        id TEXT PRIMARY KEY,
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
        updated_at INTEGER NOT NULL
      );
      INSERT INTO sessions (id, operator_token, caller_token, created_at, updated_at, incident_state_json, distress_json, map_state_json)
      VALUES ('s1', 'op1', 'ca1', 1, 1, '{}', '{}', '{}'),
             ('s2', 'op2', 'ca2', 1, 1, '{}', '{}', '{}');
      INSERT INTO dispatch_actions (id, session_id, kind, status, requested_at, updated_at)
      VALUES ('decision-1', 's1', 'dispatch', 'confirmed', 100, 100);
    `);
    rawDb.close();

    const migrated = createDatabase(legacy.dbPath);
    try {
      assert.equal(migrated.listDispatchActions('s1').length, 1);
      migrated.insertDispatchAction({
        id: 'decision-1',
        session_id: 's2',
        kind: 'dispatch',
        status: 'confirmed',
        requested_at: 200,
        updated_at: 200,
      });
      assert.equal(migrated.listDispatchActions('s2').length, 1);
    } finally {
      migrated.close();
    }
  } finally {
    cleanupTempDir(legacy.dir);
  }
});

test('Hardening 7: approveGuidance enforces stale_evidence after escalation even when prior guidance exists', async () => {
  const { dir, dbPath } = createTempDbPath('guidance-stale');
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken } = created;
    const k1 = created.dispatchEvidenceKey;

    const first = await apiJson(url, `/api/sessions/${id}/guidance`, {
      method: 'POST',
      token: operatorToken,
      body: { id: 'gdn_1', evidenceKey: k1 },
    });
    assert.equal(first.status, 201);

    // Escalate incident to active physical threat -> evidence key changes to k2
    const escalated = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          threat: { kind: 'active', value: 'Threat ongoing', evidence: 'Suspect arrived at door' },
        },
        review: 'immediate-threat',
      },
    });
    const k2 = escalated.data.snapshot.dispatchEvidenceKey;
    assert.notEqual(k2, k1);

    // New actionId with stale evidenceKey MUST return 409 stale_evidence
    const staleNewId = await apiJson(url, `/api/sessions/${id}/guidance`, {
      method: 'POST',
      token: operatorToken,
      body: { id: 'gdn_2', evidenceKey: k1 },
    });
    assert.equal(staleNewId.status, 409);
    assert.equal(staleNewId.data.code, 'stale_evidence');

    // Omitted actionId with stale evidenceKey MUST ALSO return 409 stale_evidence
    const staleNoId = await apiJson(url, `/api/sessions/${id}/guidance`, {
      method: 'POST',
      token: operatorToken,
      body: { evidenceKey: k1 },
    });
    assert.equal(staleNoId.status, 409);
    assert.equal(staleNoId.data.code, 'stale_evidence');

    // Exact same actionId + exact same recorded evidenceKey stays idempotent 200
    const replaySame = await apiJson(url, `/api/sessions/${id}/guidance`, {
      method: 'POST',
      token: operatorToken,
      body: { id: 'gdn_1', evidenceKey: k1 },
    });
    assert.equal(replaySame.status, 200);
    assert.equal(replaySame.data.idempotent, true);

    // Same actionId + mismatched evidenceKey returns 409 stale_evidence
    const replayWrongKey = await apiJson(url, `/api/sessions/${id}/guidance`, {
      method: 'POST',
      token: operatorToken,
      body: { id: 'gdn_1', evidenceKey: k2 },
    });
    assert.equal(replayWrongKey.status, 409);
    assert.equal(replayWrongKey.data.code, 'stale_evidence');
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 8: Float and invalid limit query params return 200 cleanly on history and diagnostics', async () => {
  const { dir, dbPath } = createTempDbPath('float-limit');
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const s1 = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    await apiJson(url, '/api/sessions', { method: 'POST', body: {} });

    for (const rawLimit of ['1.5', '0.5', '-3', 'abc', 'Infinity']) {
      const hist = await apiJson(url, `/api/sessions?limit=${rawLimit}`, { token: s1.operatorToken });
      assert.equal(hist.status, 200, `Expected 200 for /api/sessions?limit=${rawLimit}`);
      assert.ok(Array.isArray(hist.data.sessions));

      const diag = await apiJson(url, `/api/sessions/${s1.id}/diagnostics?limit=${rawLimit}`, {
        token: s1.operatorToken,
      });
      assert.equal(diag.status, 200, `Expected 200 for /diagnostics?limit=${rawLimit}`);
      assert.ok(Array.isArray(diag.data.events));
    }

    const floatHist = await apiJson(url, '/api/sessions?limit=1.5', { token: s1.operatorToken });
    assert.equal(floatHist.data.sessions.length, 1);

    const floatDiag = await apiJson(url, `/api/sessions/${s1.id}/diagnostics?limit=1.5`, {
      token: s1.operatorToken,
    });
    assert.equal(floatDiag.data.events.length, 1);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 9: Unit-promoted dispatch stores effective incidentSnapshot.location and detects post-dispatch Blk 185 conflict', async () => {
  const { dir, dbPath } = createTempDbPath('unit-promoted-conflict');
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken } = created;

    // Store address ONLY in fields.unit (leaving fields.location empty)
    const p1 = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          area: { value: 'Toa Payoh' },
          unit: { value: 'Block 183 Toa Payoh Central, Lift Lobby B' },
        },
      },
    });
    assert.equal(p1.status, 200);

    const disp = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey: p1.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(disp.status, 201);
    assert.equal(disp.data.action.incidentSnapshot.location, 'Block 183 Toa Payoh Central');
    assert.equal(disp.data.action.incidentSnapshot.unit, 'Lift Lobby B');

    // Now change location to Blk 185 Toa Payoh Central -> MUST trigger locationConflict!
    const p2 = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          location: { value: 'Blk 185 Toa Payoh Central' },
        },
      },
    });
    assert.equal(p2.status, 200);
    assert.ok(p2.data.snapshot.locationConflict, 'Expected post-dispatch locationConflict after unit-promoted dispatch');
    assert.equal(p2.data.snapshot.locationConflict.originalLocation, 'Block 183 Toa Payoh Central');
    assert.equal(p2.data.snapshot.locationConflict.currentLocation, 'Blk 185 Toa Payoh Central');
    assert.equal(p2.data.snapshot.priorityAlert.code, 'location-changed-after-dispatch');
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 10: Bare street aliases removed from SG_LANDMARKS so named venues fall back to Nominatim', async () => {
  const nominatimCalls = [];
  const stubFetcher = async (rawUrl) => {
    const q = new URL(rawUrl).searchParams.get('q') || '';
    nominatimCalls.push(q);
    return {
      ok: true,
      json: async () => [
        {
          lat: '1.3007',
          lon: '103.8451',
          display_name: `${q}, Singapore`,
          address: { country_code: 'sg', suburb: 'Museum' },
        },
      ],
    };
  };

  for (const venue of [
    'Plaza Singapura, Orchard Road',
    'National Library, Victoria Street',
    'Tiong Bahru Bakery, Tiong Bahru Road',
  ]) {
    const res = await resolveIncidentMap(
      { fields: { location: { value: venue } } },
      { fetcher: stubFetcher, minIntervalMs: 0, bypassCache: true },
    );
    assert.equal(res.status, 'clarified');
    assert.equal(res.lookupSource, 'nominatim', `"${venue}" must use Nominatim, not hijack curated landmark`);
  }
  assert.equal(nominatimCalls.length, 3);

  // Explicit curated venues and numbered addresses STILL resolve locally without Nominatim
  const failFetcher = async () => {
    throw new Error('Explicit curated landmark should not call Nominatim');
  };
  for (const [text, expectedId] of [
    ['ION Orchard', 'ion-orchard'],
    ['Bugis Junction', 'bugis-junction'],
    ['200 Victoria Street', 'bugis-junction'],
    ['Tiong Bahru Market', 'tiong-bahru-market'],
    ['30 Seng Poh Road', 'tiong-bahru-market'],
  ]) {
    const res = await resolveIncidentMap(
      { fields: { location: { value: text } } },
      { fetcher: failFetcher, minIntervalMs: 0 },
    );
    assert.equal(res.lookupSource, 'local');
    assert.equal(res.incident.id, expectedId);
  }
});

test('Hardening 11: Voice WS edge cases (CONNECTING replace no spurious error, sync throw bail-out, >4000 char transcript truncation)', async () => {
  // Part A: Replacing a CONNECTING upstream WS must not log spurious ws.gemini_error
  const stallSockets = new Set();
  const stallServer = net.createServer((sock) => {
    stallSockets.add(sock);
    sock.on('close', () => stallSockets.delete(sock));
    // Keep socket open without completing WS HTTP 101 handshake
    sock.on('error', () => {});
  });
  await new Promise((resolve) => stallServer.listen(0, '127.0.0.1', resolve));
  const stallPort = stallServer.address().port;

  const tempA = createTempDbPath('ws-connecting');
  const appA = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: tempA.dbPath,
    geminiWsUrl: `ws://127.0.0.1:${stallPort}/stalled`,
    sseKeepaliveMs: 0,
  });

  try {
    const { url } = await appA.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const wsUrl = url.replace(/^http/, 'ws') + `/api/sessions/${created.id}/voice-ws?token=${created.callerToken}`;

    const b1 = connectBrowserWs(wsUrl);
    await b1.openPromise;
    // Immediately replace while upstream is still CONNECTING
    const b2 = connectBrowserWs(wsUrl);
    await b2.openPromise;
    await new Promise((r) => setTimeout(r, 80));
    b2.close();
    await new Promise((r) => setTimeout(r, 80));

    const diag = (await apiJson(url, `/api/sessions/${created.id}/diagnostics`, { token: created.operatorToken })).data;
    assert.equal(
      diag.events.some((e) => e.event === 'ws.gemini_error'),
      false,
      'Replacing a CONNECTING upstream socket must not log spurious ws.gemini_error',
    );
  } finally {
    await appA.close();
    for (const sock of stallSockets) sock.destroy();
    await new Promise((resolve) => stallServer.close(resolve));
    cleanupTempDir(tempA.dir);
  }

  // Part B: Synchronous new WebSocket() throw bails out cleanly before bindBrowserSocket
  const tempB = createTempDbPath('ws-bad-url');
  const appB = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: tempB.dbPath,
    geminiWsUrl: 'not-a-valid-ws-url',
    sseKeepaliveMs: 0,
  });
  try {
    const { url } = await appB.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const wsUrl = url.replace(/^http/, 'ws') + `/api/sessions/${created.id}/voice-ws?token=${created.callerToken}`;
    const b = connectBrowserWs(wsUrl);
    const closed = await b.closePromise;
    assert.equal(closed.code, 1011);

    const diag = (await apiJson(url, `/api/sessions/${created.id}/diagnostics`, { token: created.operatorToken })).data;
    assert.equal(
      diag.events.some((e) => e.event === 'ws.browser_connected'),
      false,
      'Must bail out before bindBrowserSocket when upstream init throws synchronously',
    );
  } finally {
    await appB.close();
    cleanupTempDir(tempB.dir);
  }

  // Part C: Transcript > 4000 chars is truncated & logged instead of silently dropped
  const tempC = createTempDbPath('ws-long-transcript');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const appC = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath: tempC.dbPath,
    geminiWsUrl,
    sseKeepaliveMs: 0,
  });
  try {
    const { url } = await appC.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const wsUrl = url.replace(/^http/, 'ws') + `/api/sessions/${created.id}/voice-ws?token=${created.callerToken}`;
    const browser = connectBrowserWs(wsUrl);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    const longSpeech = 'Help me '.repeat(600); // > 4000 chars
    geminiConn.sendJson({ serverContent: { inputTranscription: { text: longSpeech } } });
    geminiConn.sendJson({ serverContent: { outputTranscription: { text: 'Stay calm '.repeat(500) }, turnComplete: true } });

    await browser.waitForMessage((m) => m.type === 'turn_complete');
    const snap = (await apiJson(url, `/api/sessions/${created.id}`, { token: created.operatorToken })).data;
    assert.equal(snap.messages.length, 2, 'Both >4000 char transcripts should be saved truncated, not dropped');
    assert.ok(snap.messages[0].text.length <= 4000);
    assert.ok(snap.messages[1].text.length <= 4000);

    const diag = (await apiJson(url, `/api/sessions/${created.id}/diagnostics`, { token: created.operatorToken })).data;
    const truncEvents = diag.events.filter((e) => e.event === 'voice.transcript_truncated');
    assert.equal(truncEvents.length, 2);
    browser.close();
  } finally {
    await appC.close();
    await fakeGemini.close();
    cleanupTempDir(tempC.dir);
  }
});

test('Hardening 12: Diagnostics stops self-amplifying, DB prunes >1000 events, SSE evicts broadcastCounts, and REST rejects ?token=', async () => {
  const { dir, dbPath } = createTempDbPath('hygiene');
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken, callerToken } = created;

    // 1. REST endpoints reject ?token= query parameter and require Authorization: Bearer
    for (const pathWithQuery of [
      `/api/sessions?token=${operatorToken}`,
      `/api/sessions/${id}?token=${operatorToken}`,
      `/api/sessions/${id}/diagnostics?token=${operatorToken}`,
    ]) {
      const res = await fetch(`${url}${pathWithQuery}`);
      assert.equal(res.status, 401, `Expected 401 for query-token REST GET ${pathWithQuery}`);
    }
    const postMsgQuery = await fetch(`${url}/api/sessions/${id}/messages?token=${callerToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'query token post' }),
    });
    assert.equal(postMsgQuery.status, 401);

    // SSE /events STILL accepts ?token=
    const sseController = new AbortController();
    const sseRes = await fetch(`${url}/api/sessions/${id}/events?token=${operatorToken}`, {
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    sseController.abort();
    await new Promise((r) => setTimeout(r, 40));

    // 2. Repeated GET /diagnostics does NOT self-amplify diagnostic_events
    const diag1 = (await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken })).data;
    const diag2 = (await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken })).data;
    const diag3 = (await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken })).data;
    assert.equal(diag2.summary.totalEvents, diag1.summary.totalEvents);
    assert.equal(diag3.summary.totalEvents, diag1.summary.totalEvents);

    // 3. Per-session diagnostic_events cap at 1000 rows
    for (let i = 0; i < 1050; i += 1) {
      app.observability.emit({
        sessionId: id,
        category: 'test',
        event: 'test.flood',
        payload: { i },
      });
    }
    const afterFlood = (await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken })).data;
    assert.equal(afterFlood.summary.totalEvents, 1000);

    // 4. SSE evicts broadcastCounts when session closes and has no subscribers
    app.sse.evictSession(id);
    assert.equal(app.sse.getStats(id).totalBroadcasts, 0);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Hardening 13–16: 1200ms tool batch window, dark jeans color hexes, post-dispatch conflict toolResponse guard, and Scenario 2 priority alert wording', async () => {
  // Item 13: Default toolResponse batch window is 1200ms so bursts >250ms apart coalesce cleanly
  assert.equal(DEFAULT_TOOL_RESPONSE_BATCH_MS, 1200);

  // Item 14: Color aliases for dark, dark denim, dark blue, charcoal, light, denim
  for (const [input, expectedColor] of [
    ['dark', 'dark'],
    ['dark denim', 'dark'],
    ['dark blue', 'navy'],
    ['charcoal', 'charcoal'],
    ['light', 'light'],
    ['denim', 'blue'],
  ]) {
    const res = normalizeColor(input);
    assert.equal(res.ok, true);
    assert.equal(res.color, expectedColor);
    assert.match(res.colorHex, /^#[0-9a-f]{6}$/i, `Expected valid hex for "${input}"`);
  }

  const darkJeans = applyToolCall(null, 'record_person_description', {
    subject: 'other',
    items: [{ slot: 'bottom', garment: 'jeans', color: 'dark' }],
  });
  assert.equal(darkJeans.ok, true);
  assert.equal(darkJeans.incident.descriptions.other.bottom.label, 'dark jeans');
  assert.equal(darkJeans.incident.descriptions.other.bottom.colorHex, '#2c3e50');

  // Item 16: Scenario 2 priority alert wording coherent with priority-patrol vs urgent-dispatch
  const s2Alert = selectPriorityAlert({
    incident: {
      fields: {
        incident: { value: 'Attempted break-in at shophouse' },
        threat: { kind: 'active', evidence: 'Suspect prying shutter with metal bar' },
      },
      proposedAction: { type: 'priority-patrol', summary: 'Priority patrol for shophouse break-in' },
    },
    dispatchActions: [],
  });
  assert.equal(s2Alert.severity, 'critical');
  assert.equal(s2Alert.code, 'ongoing-threat');
  assert.equal(s2Alert.title, 'Active incident in progress');
  assert.match(s2Alert.detail, /verify location and approve SPF dispatch/i);
  assert.doesNotMatch(s2Alert.detail, /urgent SPF dispatch/i);

  const s1Alert = selectPriorityAlert({
    incident: {
      fields: {
        threat: { kind: 'active', evidence: 'Intruder banging on door' },
      },
      proposedAction: { type: 'urgent-dispatch', summary: 'Urgent dispatch' },
    },
    dispatchActions: [],
  });
  assert.equal(s1Alert.title, 'Ongoing threat');
  assert.match(s1Alert.detail, /approve urgent SPF dispatch/i);

  // Item 13 (live >250ms burst coalescing) + Item 15 (post-dispatch conflict toolResponse guard)
  const { dir, dbPath } = createTempDbPath('live-guards');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl,
    sseKeepaliveMs: 0,
    // Do NOT override toolResponseBatchMs so default 1200ms is exercised!
  });

  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken, callerToken } = created;
    const wsUrl = url.replace(/^http/, 'ws') + `/api/sessions/${id}/voice-ws?token=${callerToken}`;

    const browser = connectBrowserWs(wsUrl);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    // Send 2 toolCalls 350ms apart (> old 250ms window, < new 1200ms window), then empty turnComplete
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'slow_1',
            name: 'update_incident_facts',
            args: { incidentLocation: 'Blk 183 Toa Payoh Central', summary: 'Intruder at door' },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(
      geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length,
      0,
      'Must NOT prematurely flush at 250ms when default batch window is 1200ms',
    );
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'slow_2',
            name: 'record_person_description',
            args: { subject: 'other', items: [{ slot: 'bottom', garment: 'jeans', color: 'dark' }] },
          },
        ],
      },
    });
    geminiConn.sendJson({ serverContent: { turnComplete: true } });

    const firstBatch = await geminiConn.waitForMessage((m) => Boolean(m.toolResponse));
    assert.deepEqual(
      firstBatch.toolResponse.functionResponses.map((r) => r.id),
      ['slow_1', 'slow_2'],
      'Slow >250ms burst must coalesce into ONE toolResponse batch',
    );
    // Pre-dispatch update_incident_facts has no post-dispatch conflict flag
    assert.equal(firstBatch.toolResponse.functionResponses[0].response.output.locationChangedAfterDispatch, undefined);

    // Operator approves dispatch #1 to Blk 183
    const snap1 = (await apiJson(url, `/api/sessions/${id}`, { token: operatorToken })).data;
    const disp1 = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey: snap1.dispatchEvidenceKey,
      },
    });
    assert.equal(disp1.status, 201);

    // Item 15: Post-dispatch location correction toolCall -> toolResponse carries explicit conflict guard
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'post_disp_loc',
            name: 'update_incident_facts',
            args: { incidentLocation: 'Blk 185 Toa Payoh Central' },
          },
        ],
      },
    });
    geminiConn.sendJson({ serverContent: { turnComplete: true } });

    const conflictBatch = await geminiConn.waitForMessage((m) =>
      m.toolResponse?.functionResponses?.some((r) => r.id === 'post_disp_loc'),
    );
    const conflictOut = conflictBatch.toolResponse.functionResponses[0].response.output;
    assert.equal(conflictOut.ok, true);
    assert.equal(conflictOut.locationChangedAfterDispatch, true);
    assert.equal(conflictOut.updatedDispatchApproved, false);
    assert.match(conflictOut.message, /Do NOT tell the caller officers have been redirected yet/i);
    assert.match(conflictOut.message, /\[OPERATOR SYSTEM UPDATE\]/);

    browser.close();
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

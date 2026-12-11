import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAtlasServer } from '../server/index.js';
import { loadEnv } from '../server/env.js';

const OPERATOR_ONLY_FIELDS = [
  'operatorToken',
  'callerToken',
  'incident',
  'priorityAlert',
  'distress',
  'map',
  'messages',
  'dispatchActions',
  'parentSessionId',
  'title',
  'caseNumber',
];

function createTempDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-t01-${label}-`));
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

function assertCallerSafeSnapshot(snap) {
  assert.equal(snap.role, 'caller');
  for (const forbidden of OPERATOR_ONLY_FIELDS) {
    assert.equal(forbidden in snap, false, `Caller snapshot must not expose "${forbidden}"`);
  }
  assert.equal(typeof snap.id, 'string');
  assert.equal(typeof snap.serverTime, 'number');
  assert.equal(typeof snap.incidentClosed, 'boolean');
  assert.equal(typeof snap.voiceHungUp, 'boolean');
  assert.equal('dispatchStatus' in snap, true);
}

function openSseClient(url) {
  const controller = new AbortController();
  const events = [];
  const waiters = [];
  let closed = false;

  function notify() {
    while (waiters.length > 0) {
      const idx = waiters.findIndex((w) => w.predicate(events));
      if (idx === -1) break;
      const [waiter] = waiters.splice(idx, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(waiter.extract(events));
    }
  }

  const readyPromise = (async () => {
    const res = await fetch(url, {
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    assert.equal(res.status, 200, `Expected SSE 200 for ${url}, got ${res.status}`);
    assert.match(res.headers.get('content-type') || '', /^text\/event-stream/i);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            if (!frame.trim() || frame.startsWith(':')) continue;
            let id = null;
            let event = 'message';
            const dataLines = [];
            for (const line of frame.split('\n')) {
              if (line.startsWith('id:')) id = line.slice(3).trim();
              else if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              const rawData = dataLines.join('\n');
              let parsed = rawData;
              try {
                parsed = JSON.parse(rawData);
              } catch {
                // Keep raw string if not JSON.
              }
              events.push({ id, event, data: parsed });
              notify();
            }
          }
        }
      } catch (err) {
        if (!closed && err?.name !== 'AbortError') throw err;
      }
    })();
  })();

  function waitForEvent(predicate, timeoutMs = 4000) {
    const existing = events.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for SSE event. Received ${events.length} events.`));
      }, timeoutMs);
      waiters.push({
        predicate: (list) => list.some(predicate),
        extract: (list) => list.find(predicate),
        resolve,
        timer,
      });
    });
  }

  function close() {
    closed = true;
    controller.abort();
  }

  return { readyPromise, events, waitForEvent, close };
}

test('Static Atlas shell, caller route (including trailing slash), assets, and health endpoint', async () => {
  const { dir, dbPath } = createTempDbPath('static');
  const app = createAtlasServer({ port: 0, dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0);

    const rootRes = await fetch(`${url}/gemini`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(rootRes.headers.get('x-content-type-options'), 'nosniff');
    const html = await rootRes.text();
    assert.match(html, /Start demo session/);
    assert.doesNotMatch(html, /Operator access code/);
    assert.match(html, /Incident report/);
    assert.match(html, /Person description/);
    assert.match(html, /Caller feeling/);
    assert.match(html, /Call transcript/);
    assert.match(html, /Police dispatch/);
    assert.match(html, /OneMap Singapore/);

    for (const callerPath of ['/caller', '/caller/']) {
      const callerRes = await fetch(`${url}${callerPath}`);
      assert.equal(callerRes.status, 200);
      assert.match(await callerRes.text(), /Police dispatch/);
    }

    const cssRes = await fetch(`${url}/styles.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get('content-type') || '', /text\/css/);

    const fontRes = await fetch(`${url}/assets/source-sans-3.woff2`);
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers.get('content-type'), 'font/woff2');

    const portraitRes = await fetch(`${url}/assets/feeling-worried.jpg`);
    assert.equal(portraitRes.status, 200);
    assert.equal(portraitRes.headers.get('content-type'), 'image/jpeg');

    const health = await apiJson(url, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal('geminiApiKey' in health.data, false);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Zero-friction session creation, history auth, caller role isolation, and cross-session isolation', async () => {
  const { dir, dbPath } = createTempDbPath('roles');
  const app = createAtlasServer({ port: 0, dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0);

    const createdA = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    assert.equal(createdA.status, 201);
    assert.match(createdA.data.id, /^[0-9a-f]{24}$/);
    assert.match(createdA.data.operatorToken, /^[0-9a-f]{64}$/);
    assert.match(createdA.data.callerToken, /^[0-9a-f]{64}$/);
    assert.notEqual(createdA.data.operatorToken, createdA.data.callerToken);
    assert.equal(createdA.data.map.region, 'Singapore');

    const sessionA = createdA.data;
    const sessionB = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;

    // Missing and invalid auth on session GET
    assert.equal((await apiJson(url, `/api/sessions/${sessionA.id}`)).status, 401);
    assert.equal((await apiJson(url, `/api/sessions/${sessionA.id}`, { token: '0'.repeat(64) })).status, 403);

    // GET /api/sessions strictly requires valid operator token and never leaks any tokens
    assert.equal((await apiJson(url, '/api/sessions')).status, 401);
    assert.equal((await apiJson(url, '/api/sessions', { token: 'f'.repeat(64) })).status, 403);
    assert.equal((await apiJson(url, '/api/sessions', { token: sessionA.callerToken })).status, 403);

    const historyRes = await apiJson(url, '/api/sessions', { token: sessionA.operatorToken });
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.data.sessions.length, 2);
    const historyJson = JSON.stringify(historyRes.data);
    assert.equal(historyJson.includes(sessionA.operatorToken), false);
    assert.equal(historyJson.includes(sessionA.callerToken), false);
    assert.equal(historyJson.includes(sessionB.operatorToken), false);
    assert.equal(historyJson.includes(sessionB.callerToken), false);
    for (const item of historyRes.data.sessions) {
      assert.equal('operatorToken' in item, false);
      assert.equal('callerToken' in item, false);
    }

    // Operator snapshot includes callerToken for link sharing, never operatorToken
    const opSnap = await apiJson(url, `/api/sessions/${sessionA.id}`, { token: sessionA.operatorToken });
    assert.equal(opSnap.status, 200);
    assert.equal(opSnap.data.role, 'operator');
    assert.equal(opSnap.data.callerToken, sessionA.callerToken);
    assert.equal('operatorToken' in opSnap.data, false);

    // Caller snapshot strictly contains only caller-safe fields
    const callerSnap = await apiJson(url, `/api/sessions/${sessionA.id}`, { token: sessionA.callerToken });
    assert.equal(callerSnap.status, 200);
    assertCallerSafeSnapshot(callerSnap.data);

    // Caller token is strictly blocked from operator-only endpoints
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/fresh`, {
        method: 'POST',
        token: sessionA.callerToken,
        body: {},
      })).status,
      403,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/dispatch`, {
        method: 'POST',
        token: sessionA.callerToken,
        body: { stationId: 'npc-test' },
      })).status,
      403,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/incident`, {
        method: 'PATCH',
        token: sessionA.callerToken,
        body: { title: 'Tampered title' },
      })).status,
      403,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/diagnostics`, {
        token: sessionA.callerToken,
      })).status,
      403,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/messages`, {
        method: 'POST',
        token: sessionA.callerToken,
        body: { role: 'operator', text: 'Spoofed operator note' },
      })).status,
      403,
    );

    // Cross-session isolation: Session A's tokens must be rejected on Session B's endpoints
    for (const token of [sessionA.operatorToken, sessionA.callerToken]) {
      assert.equal((await apiJson(url, `/api/sessions/${sessionB.id}`, { token })).status, 403);
      assert.equal(
        (await apiJson(url, `/api/sessions/${sessionB.id}/messages`, {
          method: 'POST',
          token,
          body: { role: 'caller', text: 'Cross-session injection' },
        })).status,
        403,
      );
      assert.equal(
        (await apiJson(url, `/api/sessions/${sessionB.id}/incident`, {
          method: 'PATCH',
          token,
          body: { title: 'Cross-session edit' },
        })).status,
        403,
      );
      assert.equal(
        (await apiJson(url, `/api/sessions/${sessionB.id}/fresh`, {
          method: 'POST',
          token,
          body: {},
        })).status,
        403,
      );
      assert.equal((await apiJson(url, `/api/sessions/${sessionB.id}/diagnostics`, { token })).status, 403);
      const sseForbidden = await fetch(`${url}/api/sessions/${sessionB.id}/events?token=${token}`);
      assert.equal(sseForbidden.status, 403);
    }

    // Caller CAN submit legitimate caller turns to their own session
    const callerMsg = await apiJson(url, `/api/sessions/${sessionA.id}/messages`, {
      method: 'POST',
      token: sessionA.callerToken,
      body: { role: 'caller', text: 'I am at Block 421 Tampines Street 41.' },
    });
    assert.equal(callerMsg.status, 201);
    assert.equal(callerMsg.data.message.role, 'caller');
    assert.equal(callerMsg.data.message.seq, 1);
    assertCallerSafeSnapshot(callerMsg.data.snapshot);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Instant SSE live push with strict caller filtering, reconnect restoration, and diagnostics', async () => {
  const { dir, dbPath } = createTempDbPath('sse');
  const app = createAtlasServer({ port: 0, dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0);
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken, callerToken } = created.data;

    const opStream = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    const callerStream = openSseClient(`${url}/api/sessions/${id}/events?token=${callerToken}`);

    try {
      await Promise.all([opStream.readyPromise, callerStream.readyPromise]);

      // Initial snapshot pushed immediately on subscribe
      const initialOp = await opStream.waitForEvent((e) => e.event === 'snapshot');
      const initialCaller = await callerStream.waitForEvent((e) => e.event === 'snapshot');
      assert.equal(initialOp.data.role, 'operator');
      assert.equal(initialOp.data.callerToken, callerToken);
      assertCallerSafeSnapshot(initialCaller.data);

      // Post caller turn and operator-only note
      const callerMsgRes = await apiJson(url, `/api/sessions/${id}/messages`, {
        method: 'POST',
        token: callerToken,
        body: { text: 'Someone in a red cap is shouting near lift lobby B.' },
      });
      assert.equal(callerMsgRes.status, 201);
      const messageId = callerMsgRes.data.message.id;

      const opNoteRes = await apiJson(url, `/api/sessions/${id}/messages`, {
        method: 'POST',
        token: operatorToken,
        body: { role: 'operator', text: 'Internal operator assessment note.' },
      });
      assert.equal(opNoteRes.status, 201);
      const opNoteId = opNoteRes.data.message.id;

      // Operator receives both message events and updated snapshot
      const opMsgEvent = await opStream.waitForEvent(
        (e) => e.event === 'message' && e.data?.message?.id === messageId,
      );
      assert.equal(opMsgEvent.data.message.text, 'Someone in a red cap is shouting near lift lobby B.');

      const opNoteEvent = await opStream.waitForEvent(
        (e) => e.event === 'message' && e.data?.message?.id === opNoteId,
      );
      assert.equal(opNoteEvent.data.message.text, 'Internal operator assessment note.');

      const opSnapAfterMsgs = await opStream.waitForEvent(
        (e) => e.event === 'snapshot' && e.data?.messages?.length === 2,
      );
      assert.equal(opSnapAfterMsgs.data.messages.length, 2);

      // Operator updates both operator-only incident fields and caller-safe fields (voiceStartedAt, incidentClosed)
      const voiceStart = Date.now() - 5000;
      const editRes = await apiJson(url, `/api/sessions/${id}/incident`, {
        method: 'PATCH',
        token: operatorToken,
        body: {
          title: 'Disturbance at Tampines Block 421',
          voiceStartedAt: voiceStart,
          incidentClosed: true,
          fields: {
            threat: { kind: 'active', value: 'Last reported near lift lobby B', source: { messageId } },
            location: { value: 'Block 421 Tampines Street 41', source: { messageId } },
          },
          descriptions: {
            other: { headwear: { color: 'red', garment: 'cap' } },
          },
          distress: {
            stated: { feeling: 'worried', quote: 'I am worried they might come back.', turnId: messageId },
          },
          priorityAlert: {
            severity: 'critical',
            title: 'Ongoing threat',
            detail: 'Last reported near lift lobby B',
            source: { messageId },
          },
        },
      });
      assert.equal(editRes.status, 200);

      // Operator receives full updated snapshot
      const opAlertSnap = await opStream.waitForEvent(
        (e) => e.event === 'snapshot' && e.data?.priorityAlert?.title === 'Ongoing threat',
      );
      assert.equal(opAlertSnap.data.title, 'Disturbance at Tampines Block 421');
      assert.equal(opAlertSnap.data.incident.descriptions.other.headwear.color, 'red');
      assert.equal(opAlertSnap.data.distress.stated.feeling, 'worried');

      // Caller receives live caller-safe snapshot updates (voiceStartedAt + incidentClosed)
      // while NEVER receiving 'message' events or operator-only fields
      const callerUpdatedSnap = await callerStream.waitForEvent(
        (e) => e.event === 'snapshot' && e.data?.incidentClosed === true && e.data?.voiceStartedAt === voiceStart,
      );
      assertCallerSafeSnapshot(callerUpdatedSnap.data);
      assert.equal(
        callerStream.events.some((e) => e.event === 'message'),
        false,
        'Caller SSE stream must never receive operator/transcript message events',
      );
      const serializedCallerEvents = JSON.stringify(callerStream.events);
      assert.equal(serializedCallerEvents.includes('Internal operator assessment note'), false);
      assert.equal(serializedCallerEvents.includes('Disturbance at Tampines Block 421'), false);
      assert.equal(serializedCallerEvents.includes(operatorToken), false);

      // Inspect diagnostics while both subscribers are connected
      const diagRes = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
      assert.equal(diagRes.status, 200);
      assert.equal(diagRes.data.sessionId, id);
      assert.equal(diagRes.data.summary.sse.activeSubscribers, 2);
      assert.equal(diagRes.data.summary.sse.operatorSubscribers, 1);
      assert.equal(diagRes.data.summary.sse.callerSubscribers, 1);
      assert.ok(diagRes.data.summary.sse.totalBroadcasts >= 3);
      const eventNames = diagRes.data.events.map((e) => e.event);
      assert.ok(eventNames.includes('session.created'));
      assert.ok(eventNames.includes('sse.connect'));
      assert.ok(eventNames.includes('message.persisted'));
      assert.ok(eventNames.includes('sse.broadcast'));
      assert.ok(eventNames.includes('incident.updated'));

      // Raw tokens must never leak into diagnostics
      const serializedDiag = JSON.stringify(diagRes.data);
      assert.equal(serializedDiag.includes(operatorToken), false);
      assert.equal(serializedDiag.includes(callerToken), false);
    } finally {
      opStream.close();
      callerStream.close();
    }

    // Verify clean disconnect accounting
    await new Promise((r) => setTimeout(r, 80));
    const afterCloseDiag = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
    assert.equal(afterCloseDiag.data.summary.sse.activeSubscribers, 0);
    assert.ok(afterCloseDiag.data.events.some((e) => e.event === 'sse.disconnect'));

    // Reconnect Operator SSE stream and verify fresh persisted snapshot + subscriber count restoration
    const reconnectedOp = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    try {
      await reconnectedOp.readyPromise;
      const reconnectedSnap = await reconnectedOp.waitForEvent((e) => e.event === 'snapshot');
      assert.equal(reconnectedSnap.data.title, 'Disturbance at Tampines Block 421');
      assert.equal(reconnectedSnap.data.messages.length, 2);
      assert.equal(reconnectedSnap.data.incidentClosed, true);

      const reconnectedDiag = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
      assert.equal(reconnectedDiag.data.summary.sse.activeSubscribers, 1);
      assert.equal(reconnectedDiag.data.summary.sse.operatorSubscribers, 1);
    } finally {
      reconnectedOp.close();
    }
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('PATCH /api/sessions/:id/incident validates input types and rejects invalid payloads with 400', async () => {
  const { dir, dbPath } = createTempDbPath('validation');
  const app = createAtlasServer({ port: 0, dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await app.listen(0);
    const { id, operatorToken } = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;

    const badPayloads = [
      { title: '   ' },
      { fields: 'not-an-object' },
      { fields: ['array'] },
      { descriptions: 'bad' },
      { descriptions: { other: ['array'] } },
      { descriptions: { caller: 42 } },
      { distress: 'worried' },
      { map: 123 },
      { priorityAlert: 'critical' },
      { review: 99 },
      { locationNeedsReview: 'yes' },
      { incidentClosed: 'true' },
      { voiceHungUp: 1 },
      { voiceStartedAt: 'not-a-number' },
      { voiceStartedAt: -5 },
      { voiceEndedAt: 12.34 },
      { scenarioId: 42 },
    ];

    for (const payload of badPayloads) {
      const res = await apiJson(url, `/api/sessions/${id}/incident`, {
        method: 'PATCH',
        token: operatorToken,
        body: payload,
      });
      assert.equal(res.status, 400, `Expected 400 for payload ${JSON.stringify(payload)}, got ${res.status}`);
    }

    // Confirm valid persisted state remained untouched
    const snap = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
    assert.equal(snap.status, 200);
    assert.equal(snap.data.title, 'Active incident');
    assert.deepEqual(snap.data.incident.fields, {});
    assert.equal(snap.data.incident.revision.editSequence, 0);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Fresh incident isolation, metadata-only history listing, and persistence across server restart', async () => {
  const { dir, dbPath } = createTempDbPath('persist');
  let firstSession;
  let secondSession;

  // Instance 1: create session, add messages + facts, create fresh session
  const server1 = createAtlasServer({ port: 0, dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await server1.listen(0);

    const s1 = await apiJson(url, '/api/sessions', {
      method: 'POST',
      body: { title: 'First incident' },
    });
    assert.equal(s1.status, 201);
    firstSession = s1.data;

    await apiJson(url, `/api/sessions/${firstSession.id}/messages`, {
      method: 'POST',
      token: firstSession.callerToken,
      body: { text: 'Caller message in incident one.' },
    });
    await apiJson(url, `/api/sessions/${firstSession.id}/messages`, {
      method: 'POST',
      token: firstSession.operatorToken,
      body: { role: 'assistant', text: 'AI assistant question in incident one.' },
    });
    await apiJson(url, `/api/sessions/${firstSession.id}/incident`, {
      method: 'PATCH',
      token: firstSession.operatorToken,
      body: {
        fields: {
          location: { value: 'Block 108 Bishan Street 12' },
        },
      },
    });

    const freshRes = await apiJson(url, `/api/sessions/${firstSession.id}/fresh`, {
      method: 'POST',
      token: firstSession.operatorToken,
      body: { title: 'Second incident' },
    });
    assert.equal(freshRes.status, 201);
    secondSession = freshRes.data;

    assert.notEqual(secondSession.id, firstSession.id);
    assert.equal(secondSession.parentSessionId, firstSession.id);
    assert.deepEqual(secondSession.messages, []);
    assert.deepEqual(secondSession.incident.fields, {});

    // History with operator token returns both incidents metadata-only (no tokens)
    const historyOp = await apiJson(url, '/api/sessions', { token: secondSession.operatorToken });
    assert.equal(historyOp.status, 200);
    assert.equal(historyOp.data.sessions.length, 2);
    const histFirst = historyOp.data.sessions.find((s) => s.id === firstSession.id);
    const histSecond = historyOp.data.sessions.find((s) => s.id === secondSession.id);
    assert.equal(histFirst.messageCount, 2);
    assert.equal(histSecond.messageCount, 0);
    assert.equal('operatorToken' in histFirst, false);
    assert.equal('callerToken' in histFirst, false);

    // Unauthenticated history is rejected
    assert.equal((await apiJson(url, '/api/sessions')).status, 401);
  } finally {
    await server1.close();
  }

  // Instance 2: restart against the exact same SQLite file and verify full restoration
  const server2 = createAtlasServer({ port: 0, dbPath, sseKeepaliveMs: 0 });
  try {
    const { url } = await server2.listen(0);

    const restoredOp = await apiJson(url, `/api/sessions/${firstSession.id}`, {
      token: firstSession.operatorToken,
    });
    assert.equal(restoredOp.status, 200);
    assert.equal(restoredOp.data.title, 'First incident');
    assert.equal(restoredOp.data.messages.length, 2);
    assert.equal(restoredOp.data.messages[0].text, 'Caller message in incident one.');
    assert.equal(restoredOp.data.messages[1].text, 'AI assistant question in incident one.');
    assert.equal(restoredOp.data.incident.fields.location.value, 'Block 108 Bishan Street 12');

    const restoredCaller = await apiJson(url, `/api/sessions/${firstSession.id}`, {
      token: firstSession.callerToken,
    });
    assert.equal(restoredCaller.status, 200);
    assertCallerSafeSnapshot(restoredCaller.data);

    const restoredSecond = await apiJson(url, `/api/sessions/${secondSession.id}`, {
      token: secondSession.operatorToken,
    });
    assert.equal(restoredSecond.status, 200);
    assert.equal(restoredSecond.data.title, 'Second incident');
    assert.equal(restoredSecond.data.messages.length, 0);

    const restoredDiag = await apiJson(url, `/api/sessions/${firstSession.id}/diagnostics`, {
      token: firstSession.operatorToken,
    });
    assert.equal(restoredDiag.status, 200);
    assert.ok(restoredDiag.data.summary.totalEvents >= 4);
  } finally {
    await server2.close();
    cleanupTempDir(dir);
  }
});

test('Environment loader reads .env.local without overriding explicit env vars', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-t01-env-'));
  try {
    fs.writeFileSync(
      path.join(dir, '.env.local'),
      [
        '# Local config',
        'GEMINI_API_KEY="secret-test-key"',
        'GEMINI_LIVE_MODEL=gemini-4-live',
        'PORT=9123',
      ].join('\n'),
      'utf8',
    );
    const loaded = loadEnv({ cwd: dir, env: { PORT: '9999' }, applyToProcess: false });
    assert.equal(loaded.geminiApiKey, 'secret-test-key');
    assert.equal(loaded.hasGeminiApiKey, true);
    assert.equal(loaded.geminiLiveModel, 'gemini-4-live');
    assert.equal(loaded.port, 9999);
  } finally {
    cleanupTempDir(dir);
  }
});

test('A linked worktree uses the primary checkout CARTO key unless explicitly configured', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-t01-worktree-env-'));
  try {
    const primary = path.join(dir, 'primary');
    const linked = path.join(dir, 'linked');
    fs.mkdirSync(primary);
    const git = (...args) => execFileSync('git', ['-C', primary, ...args], { stdio: 'pipe' });
    git('init');
    git('-c', 'user.name=Atlas', '-c', 'user.email=atlas@example.com',
      '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--allow-empty', '-m', 'Fixture');
    git('worktree', 'add', '--detach', linked);

    const primaryLocal = path.join(primary, '.env.local');
    const linkedLocal = path.join(linked, '.env.local');
    fs.writeFileSync(primaryLocal, 'CARTO_BASEMAP_KEY=shared-carto\nOPENAI_API_KEY=primary-openai\nPORT=9999\n');
    fs.writeFileSync(path.join(primary, '.env'), 'CARTO_BASEMAP_KEY=secondary-carto\n');
    fs.writeFileSync(linkedLocal, 'OPENAI_API_KEY=linked-openai\n');
    const options = { cwd: linked, env: {}, applyToProcess: false };

    const shared = loadEnv(options);
    assert.equal(shared.cartoBasemapKey, 'shared-carto');
    assert.equal(shared.openaiApiKey, 'linked-openai');
    assert.equal(shared.port, 8787);
    assert.equal(loadEnv({ ...options, env: { CARTO_BASEMAP_KEY: 'process-carto' } }).cartoBasemapKey, 'process-carto');

    fs.writeFileSync(linkedLocal, 'CARTO_BASEMAP_KEY=linked-carto\n');
    assert.equal(loadEnv(options).cartoBasemapKey, 'linked-carto');
    fs.writeFileSync(linkedLocal, 'CARTO_BASEMAP_KEY=\n');
    assert.equal(loadEnv(options).cartoBasemapKey, '');

    fs.rmSync(linkedLocal);
    fs.rmSync(primaryLocal);
    assert.equal(loadEnv(options).cartoBasemapKey, 'secondary-carto');
    fs.rmSync(path.join(primary, '.env'));
    assert.equal(loadEnv(options).cartoBasemapKey, '');
  } finally {
    cleanupTempDir(dir);
  }
});

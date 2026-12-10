import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createAtlasServer } from '../server/index.js';
import { selectPriorityAlert } from '../server/priority-alert.js';

const OPERATOR_ONLY_FIELDS = [
  'operatorToken',
  'callerToken',
  'incident',
  'priorityAlert',
  'distress',
  'map',
  'messages',
  'dispatchActions',
  'guidanceActions',
  'routineGuidance',
  'locationConflict',
  'dispatchEvidenceKey',
  'parentSessionId',
  'title',
  'caseNumber',
];

function createTempDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-t05-${label}-`));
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
    assert.equal(res.status, 200);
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
            let event = 'message';
            const dataLines = [];
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              let parsed = dataLines.join('\n');
              try {
                parsed = JSON.parse(parsed);
              } catch {
                // Keep raw text.
              }
              events.push({ event, data: parsed });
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

  async function close() {
    closed = true;
    for (const w of waiters.splice(0)) clearTimeout(w.timer);
    controller.abort();
  }

  return { ready: readyPromise, events, waitForEvent, close };
}

async function createFakeGeminiServer() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((resolve) => wss.once('listening', resolve));
  const { port } = wss.address();
  const receivedFrames = [];
  const frameWaiters = [];
  let activeSocket = null;
  const socketWaiters = [];

  function notifyFrames() {
    while (frameWaiters.length > 0) {
      const idx = frameWaiters.findIndex((w) => receivedFrames.some(w.predicate));
      if (idx === -1) break;
      const [w] = frameWaiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(receivedFrames.find(w.predicate));
    }
  }

  wss.on('connection', (ws) => {
    activeSocket = ws;
    while (socketWaiters.length > 0) {
      socketWaiters.shift()(ws);
    }
    ws.on('message', (raw) => {
      let frame;
      try {
        frame = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      receivedFrames.push(frame);
      notifyFrames();
      if (frame.setup) {
        ws.send(JSON.stringify({ setupComplete: {} }));
      }
    });
  });

  function waitForConnection(timeoutMs = 4000) {
    if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
      return Promise.resolve(activeSocket);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for fake Gemini connection')), timeoutMs);
      socketWaiters.push((ws) => {
        clearTimeout(timer);
        resolve(ws);
      });
    });
  }

  function waitForFrame(predicate, timeoutMs = 4000) {
    const existing = receivedFrames.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = frameWaiters.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) frameWaiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for Gemini frame. Saw ${receivedFrames.length} frames.`));
      }, timeoutMs);
      frameWaiters.push({ predicate, resolve, timer });
    });
  }

  function sendToProxy(frame) {
    if (!activeSocket || activeSocket.readyState !== WebSocket.OPEN) {
      throw new Error('Fake Gemini socket is not open');
    }
    activeSocket.send(JSON.stringify(frame));
  }

  async function close() {
    for (const w of frameWaiters.splice(0)) clearTimeout(w.timer);
    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }
    await new Promise((resolve) => wss.close(() => resolve()));
  }

  return {
    wsUrl: `ws://127.0.0.1:${port}`,
    receivedFrames,
    waitForConnection,
    waitForFrame,
    sendToProxy,
    close,
  };
}

function createBrowserWsClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const messages = [];
  const waiters = [];

  function notify() {
    while (waiters.length > 0) {
      const idx = waiters.findIndex((w) => messages.some(w.predicate));
      if (idx === -1) break;
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(messages.find(w.predicate));
    }
  }

  ws.on('message', (raw) => {
    try {
      messages.push(JSON.parse(raw.toString('utf8')));
      notify();
    } catch {
      // ignore
    }
  });

  const ready = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  function waitForMessage(predicate, timeoutMs = 4000) {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for browser WS message')), timeoutMs);
      waiters.push({ predicate, resolve, timer });
    });
  }

  function close() {
    for (const w of waiters.splice(0)) clearTimeout(w.timer);
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }

  return { ws, ready, messages, waitForMessage, close };
}

test('T05-1: Operator-only auth, eligible SPF station checks, stale evidenceKey 409, closed session 409, and static UI markup', async () => {
  const { dir, dbPath } = createTempDbPath('guards');
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, mapFetcher: stubFetcher });

  try {
    const { url } = await app.listen();

    // Verify static HTML and dispatch.js UI assets serve cleanly
    const htmlRes = await fetch(`${url}/gemini`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /id="dispatch-conflict"/);
    assert.match(html, /id="dispatch-guidance"/);
    assert.match(html, /id="dispatch-guidance-approve"/);
    assert.match(html, /No emergency unit dispatched/);
    assert.match(html, /id="case-alert"/);
    assert.doesNotMatch(html, /dismiss-alert|alert-dismiss/i);

    const jsRes = await fetch(`${url}/dispatch.js`);
    assert.equal(jsRes.status, 200);
    assert.match(await jsRes.text(), /createDispatchPanel/);

    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    assert.equal(created.status, 201);
    const { id, operatorToken, callerToken } = created.data;

    // Caller token is strictly blocked (403) from /dispatch and /guidance
    assert.equal(
      (await apiJson(url, `/api/sessions/${id}/dispatch`, {
        method: 'POST',
        token: callerToken,
        body: { stationId: 'toa-payoh-npc' },
      })).status,
      403,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${id}/guidance`, {
        method: 'POST',
        token: callerToken,
        body: { guidanceType: 'scam-fraud-routine' },
      })).status,
      403,
    );

    // Unauthenticated returns 401
    assert.equal(
      (await apiJson(url, `/api/sessions/${id}/dispatch`, {
        method: 'POST',
        body: { stationId: 'toa-payoh-npc' },
      })).status,
      401,
    );

    // Dispatch before clarified location -> 409 location_unclarified
    const noLoc = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: { stationId: 'toa-payoh-npc' },
    });
    assert.equal(noLoc.status, 409);
    assert.equal(noLoc.data.code, 'location_unclarified');

    // Clarify Toa Payoh Blk 183
    const patched = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          location: { value: 'Blk 183 Toa Payoh Central' },
          threat: { kind: 'active', value: 'Threat ongoing', evidence: 'Intruder banging on door' },
        },
        review: 'immediate-threat',
      },
    });
    assert.equal(patched.status, 200);
    const validEvidenceKey = patched.data.snapshot.dispatchEvidenceKey;
    assert.equal(typeof validEvidenceKey, 'string');
    assert.equal(validEvidenceKey.length, 64);

    // Invalid mode -> 400
    const badMode = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: { stationId: 'toa-payoh-npc', mode: 'ambulance', evidenceKey: validEvidenceKey },
    });
    assert.equal(badMode.status, 400);

    // Ineligible distant SPF station -> 400 station_not_eligible
    const farStation = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: { stationId: 'jurong-east-npc', mode: 'urgent-dispatch', evidenceKey: validEvidenceKey },
    });
    assert.equal(farStation.status, 400);
    assert.equal(farStation.data.code, 'station_not_eligible');

    // Stale evidenceKey -> 409 stale_evidence
    const stale = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: { stationId: 'toa-payoh-npc', mode: 'urgent-dispatch', evidenceKey: '0'.repeat(64) },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, 'stale_evidence');
    assert.match(stale.data.error, /Incident facts changed/);

    // Closed session -> 409 on both /dispatch and /guidance
    await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { incidentClosed: true },
    });
    assert.equal(
      (await apiJson(url, `/api/sessions/${id}/dispatch`, {
        method: 'POST',
        token: operatorToken,
        body: { stationId: 'toa-payoh-npc', evidenceKey: validEvidenceKey },
      })).status,
      409,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${id}/guidance`, {
        method: 'POST',
        token: operatorToken,
        body: { guidanceType: 'scam-fraud-routine' },
      })).status,
      409,
    );
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('T05-2: Eligible SPF dispatch, duplicate-click idempotency, Sent -> En route -> Arrived live SSE progression, Caller banner, and Gemini Live WS injection', async () => {
  const { dir, dbPath } = createTempDbPath('dispatch-live');
  const fakeGemini = await createFakeGeminiServer();
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  const app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl: fakeGemini.wsUrl,
    geminiApiKey: 'test-key-secret',
    mapFetcher: stubFetcher,
    dispatchProgressMs: { enRouteAfterMs: 90, arrivesAfterMs: 200 },
  });

  let opStream;
  let callerStream;
  let browserWs;

  try {
    const { url } = await app.listen();
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken, callerToken } = created.data;

    opStream = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    callerStream = openSseClient(`${url}/api/sessions/${id}/events?token=${callerToken}`);
    await Promise.all([opStream.ready, callerStream.ready]);

    // Connect caller voice WS so Gemini Live upstream is live
    const wsUrl = `${url.replace('http://', 'ws://')}/api/sessions/${id}/voice-ws?token=${callerToken}`;
    browserWs = createBrowserWsClient(wsUrl);
    await browserWs.ready;
    await fakeGemini.waitForConnection();
    await browserWs.waitForMessage((m) => m.type === 'ready');

    // Fake Gemini emits caller speech + tool call for active threat at Blk 183 Toa Payoh Central
    fakeGemini.sendToProxy({
      serverContent: {
        inputTranscription: { text: 'Someone is banging on my door at Block 183 Toa Payoh Central, Lift Lobby B!' },
      },
    });
    fakeGemini.sendToProxy({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_1',
            name: 'update_incident_facts',
            args: {
              summary: 'Intruder banging on flat door',
              incidentCategory: 'active-threat',
              incidentLocation: 'Blk 183 Toa Payoh Central',
              unitOrLandmark: 'Lift Lobby B',
              ongoingThreat: 'active',
              threatDetail: 'Intruder trying to force flat door',
              injuries: 'none',
            },
          },
          {
            id: 'fc_2',
            name: 'propose_police_action',
            args: {
              type: 'urgent-dispatch',
              summary: 'Urgent SPF response to active threat at Blk 183 Toa Payoh Central',
              reason: 'Active intruder attempting forced entry',
            },
          },
        ],
      },
    });

    const threatSnap = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.priorityAlert?.code === 'ongoing-threat',
    );
    assert.equal(threatSnap.data.priorityAlert.severity, 'critical');
    assert.equal('dismiss' in threatSnap.data.priorityAlert, false);
    assert.equal('dismissible' in threatSnap.data.priorityAlert, false);
    assert.ok(threatSnap.data.priorityAlert.source?.messageId);

    const evidenceKey = threatSnap.data.dispatchEvidenceKey;

    // Operator approves dispatch to eligible Toa Payoh NPC
    const approveRes = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        id: 'dsp_decision_001',
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey,
      },
    });
    assert.equal(approveRes.status, 201);
    assert.equal(approveRes.data.idempotent, false);
    assert.equal(approveRes.data.voiceUpdateDelivered, true);
    assert.equal(approveRes.data.action.station.id, 'toa-payoh-npc');
    assert.equal(approveRes.data.action.station.name, 'Toa Payoh NPC');
    assert.equal(approveRes.data.action.mode, 'urgent-dispatch');
    assert.equal(approveRes.data.action.etaMinutes, 5);
    assert.equal(approveRes.data.action.progress, 'sent');
    assert.equal(approveRes.data.action.dispatched, true);
    assert.equal(approveRes.data.action.unitCount, 1);
    assert.equal(approveRes.data.action.incidentSnapshot.location, 'Blk 183 Toa Payoh Central');
    assert.equal(approveRes.data.action.incidentSnapshot.unit, 'Lift Lobby B');

    // Verify authoritative [OPERATOR SYSTEM UPDATE] injected into fake Gemini Live WS
    const voiceFrame = await fakeGemini.waitForFrame((frame) => {
      const txt = frame?.clientContent?.turns?.[0]?.parts?.[0]?.text ?? '';
      return txt.includes('[OPERATOR SYSTEM UPDATE — AUTHORIZED BY HUMAN OPERATOR]');
    });
    const injectedText = voiceFrame.clientContent.turns[0].parts[0].text;
    assert.match(injectedText, /Toa Payoh NPC/);
    assert.match(injectedText, /Blk 183 Toa Payoh Central/);
    assert.match(injectedText, /5 minutes/);

    // Duplicate clicks (same decisionId AND new decisionId with same evidenceKey) are ignored idempotently!
    const dupSameId = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        id: 'dsp_decision_001',
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey,
      },
    });
    assert.equal(dupSameId.status, 200);
    assert.equal(dupSameId.data.idempotent, true);
    assert.equal(dupSameId.data.duplicateIgnored, true);
    assert.equal(dupSameId.data.action.id, 'dsp_decision_001');
    assert.equal(dupSameId.data.voiceUpdateDelivered, false);

    const dupNewId = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        id: 'dsp_decision_002_dup',
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey,
      },
    });
    assert.equal(dupNewId.status, 200);
    assert.equal(dupNewId.data.idempotent, true);
    assert.equal(dupNewId.data.duplicateIgnored, true);
    assert.equal(dupNewId.data.action.id, 'dsp_decision_001');
    assert.equal(dupNewId.data.snapshot.dispatchActions.length, 1);

    // Still only ONE operator update frame sent to Gemini!
    const operatorFrames = fakeGemini.receivedFrames.filter((f) =>
      (f?.clientContent?.turns?.[0]?.parts?.[0]?.text ?? '').includes('[OPERATOR SYSTEM UPDATE'),
    );
    assert.equal(operatorFrames.length, 1);

    // Wait for live SSE progression: Sent -> En route -> Arrived on BOTH Operator and Caller streams
    const opEnRoute = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.dispatchActions?.[0]?.progress === 'en-route',
      3000,
    );
    assert.equal(opEnRoute.data.priorityAlert.code, 'dispatch-active');
    assert.equal(opEnRoute.data.priorityAlert.severity, 'information');

    const callerEnRoute = await callerStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.dispatchStatus?.progress === 'en-route',
      3000,
    );
    assertCallerSafeSnapshot(callerEnRoute.data);
    assert.equal(callerEnRoute.data.dispatchStatus.kind, 'dispatch');
    assert.match(callerEnRoute.data.dispatchStatus.headline, /en route/i);

    const opArrived = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.dispatchActions?.[0]?.progress === 'arrived',
      3000,
    );
    assert.equal(opArrived.data.dispatchActions[0].etaLabel, 'Arrived');

    const callerArrived = await callerStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.dispatchStatus?.progress === 'arrived',
      3000,
    );
    assertCallerSafeSnapshot(callerArrived.data);
    assert.equal(callerArrived.data.dispatchStatus.etaMinutes, 0);
    assert.match(callerArrived.data.dispatchStatus.headline, /arrived/i);

    // Diagnostics record dispatch.approved and dispatch.progress
    const diag = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
    const eventNames = diag.data.events.map((e) => e.event);
    assert.ok(eventNames.includes('dispatch.approved'));
    assert.ok(eventNames.includes('dispatch.progress'));
    const approvedEvent = diag.data.events.find((e) => e.event === 'dispatch.approved');
    assert.equal(approvedEvent.payload.voiceUpdateDelivered, true);
  } finally {
    await opStream?.close();
    await callerStream?.close();
    browserWs?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T05-3: Post-dispatch location correction keeps original snapshot intact, fires critical conflict alert, allows updated dispatch, injects Gemini Live update, and persists across restart', async () => {
  const { dir, dbPath } = createTempDbPath('conflict-redispatch');
  const fakeGemini = await createFakeGeminiServer();
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  let app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl: fakeGemini.wsUrl,
    geminiApiKey: 'test-key-secret',
    mapFetcher: stubFetcher,
    dispatchProgressMs: { enRouteAfterMs: 5000, arrivesAfterMs: 60000 },
  });

  let opStream;
  let callerStream;
  let browserWs;
  let sessionId;
  let operatorToken;

  try {
    const { url } = await app.listen();
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    sessionId = created.data.id;
    operatorToken = created.data.operatorToken;
    const callerToken = created.data.callerToken;

    opStream = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${operatorToken}`);
    callerStream = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${callerToken}`);
    await Promise.all([opStream.ready, callerStream.ready]);

    const wsUrl = `${url.replace('http://', 'ws://')}/api/sessions/${sessionId}/voice-ws?token=${callerToken}`;
    browserWs = createBrowserWsClient(wsUrl);
    await browserWs.ready;
    await fakeGemini.waitForConnection();
    await browserWs.waitForMessage((m) => m.type === 'ready');

    // Step 1: Initial report at Blk 183 Toa Payoh Central
    fakeGemini.sendToProxy({
      serverContent: { inputTranscription: { text: 'Help! Intruder at Block 183 Toa Payoh Central!' } },
    });
    fakeGemini.sendToProxy({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_loc1',
            name: 'update_incident_facts',
            args: {
              summary: 'Intruder outside flat',
              incidentLocation: 'Blk 183 Toa Payoh Central',
              ongoingThreat: 'active',
            },
          },
        ],
      },
    });
    const snap1 = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.incident?.fields?.location?.value === 'Blk 183 Toa Payoh Central',
    );

    // Step 2: Operator approves initial dispatch to Blk 183
    const disp1 = await apiJson(url, `/api/sessions/${sessionId}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey: snap1.data.dispatchEvidenceKey,
      },
    });
    assert.equal(disp1.status, 201);
    const originalDispatchId = disp1.data.action.id;

    // Step 3: Caller corrects address mid-call -> Blk 185 Toa Payoh Central
    fakeGemini.sendToProxy({
      serverContent: { inputTranscription: { text: 'Wait sorry, I looked outside, it is Block 185 Toa Payoh Central, not 183!' } },
    });
    fakeGemini.sendToProxy({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_loc2',
            name: 'update_incident_facts',
            args: {
              incidentLocation: 'Blk 185 Toa Payoh Central',
            },
          },
        ],
      },
    });

    // Operator immediately receives critical post-dispatch location conflict alert over SSE
    const conflictSnap = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.priorityAlert?.code === 'location-changed-after-dispatch',
    );
    assert.equal(conflictSnap.data.priorityAlert.severity, 'critical');
    assert.equal(conflictSnap.data.priorityAlert.title, 'Location changed after dispatch');
    assert.match(conflictSnap.data.priorityAlert.detail, /Blk 183 Toa Payoh Central/);
    assert.match(conflictSnap.data.priorityAlert.detail, /Blk 185 Toa Payoh Central/);
    assert.ok(conflictSnap.data.priorityAlert.source?.messageId);

    // Original dispatch snapshot MUST remain untouched (Blk 183)
    assert.equal(conflictSnap.data.dispatchActions.length, 1);
    assert.equal(conflictSnap.data.dispatchActions[0].id, originalDispatchId);
    assert.equal(conflictSnap.data.dispatchActions[0].incidentSnapshot.location, 'Blk 183 Toa Payoh Central');
    assert.equal(conflictSnap.data.locationConflict.originalLocation, 'Blk 183 Toa Payoh Central');
    assert.equal(conflictSnap.data.locationConflict.currentLocation, 'Blk 185 Toa Payoh Central');

    // Caller banner reflects updating location calmly
    const callerUpdating = await callerStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.dispatchStatus?.status === 'location-updating',
    );
    assertCallerSafeSnapshot(callerUpdating.data);
    assert.match(callerUpdating.data.dispatchStatus.headline, /corrected location/i);

    // Step 4: Operator approves UPDATED dispatch to Blk 185
    const disp2 = await apiJson(url, `/api/sessions/${sessionId}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey: conflictSnap.data.dispatchEvidenceKey,
      },
    });
    assert.equal(disp2.status, 201);
    assert.equal(disp2.data.action.isUpdate, true);
    assert.equal(disp2.data.action.supersedesDispatchId, originalDispatchId);
    assert.equal(disp2.data.action.incidentSnapshot.location, 'Blk 185 Toa Payoh Central');
    assert.equal(disp2.data.action.incidentSnapshot.previousLocation, 'Blk 183 Toa Payoh Central');
    assert.equal(disp2.data.snapshot.locationConflict, null);
    assert.equal(disp2.data.snapshot.priorityAlert.code, 'dispatch-active');
    assert.equal(disp2.data.snapshot.dispatchActions.length, 2);
    assert.equal(disp2.data.snapshot.dispatchActions[0].incidentSnapshot.location, 'Blk 183 Toa Payoh Central');
    assert.equal(disp2.data.snapshot.dispatchActions[1].incidentSnapshot.location, 'Blk 185 Toa Payoh Central');

    // Fake Gemini Live received authoritative updated-dispatch voice confirmation for Blk 185
    const updatedVoiceFrame = await fakeGemini.waitForFrame((frame) => {
      const txt = frame?.clientContent?.turns?.[0]?.parts?.[0]?.text ?? '';
      return txt.includes('[OPERATOR SYSTEM UPDATE') && txt.includes('Blk 185 Toa Payoh Central');
    });
    const updatedText = updatedVoiceFrame.clientContent.turns[0].parts[0].text;
    assert.match(updatedText, /updated/i);
    assert.match(updatedText, /Blk 183 Toa Payoh Central/);
    assert.match(updatedText, /Blk 185 Toa Payoh Central/);

    // Diagnostics recorded both conflict and updated dispatch
    const diag = await apiJson(url, `/api/sessions/${sessionId}/diagnostics`, { token: operatorToken });
    const events = diag.data.events.map((e) => e.event);
    assert.ok(events.includes('dispatch.location_conflict'));
    assert.ok(events.includes('dispatch.updated'));

    // Restart server against same SQLite DB and verify both dispatch snapshots persist intact
    await opStream.close();
    await callerStream.close();
    browserWs.close();
    await app.close();

    app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, mapFetcher: stubFetcher });
    const restarted = await app.listen();
    const reloaded = await apiJson(restarted.url, `/api/sessions/${sessionId}`, { token: operatorToken });
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.data.dispatchActions.length, 2);
    assert.equal(reloaded.data.dispatchActions[0].incidentSnapshot.location, 'Blk 183 Toa Payoh Central');
    assert.equal(reloaded.data.dispatchActions[1].incidentSnapshot.location, 'Blk 185 Toa Payoh Central');
    assert.equal(reloaded.data.dispatchActions[1].isUpdate, true);
    assert.equal(reloaded.data.locationConflict, null);
  } finally {
    await opStream?.close();
    await callerStream?.close();
    browserWs?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T05-4: Routine SPF Guidance (No Dispatch) records zero units, 3 SPF scam steps, idempotency, Caller SSE banner, Gemini Live injection, and SQLite persistence', async () => {
  const { dir, dbPath } = createTempDbPath('routine-guidance');
  const fakeGemini = await createFakeGeminiServer();
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  let app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl: fakeGemini.wsUrl,
    geminiApiKey: 'test-key-secret',
    mapFetcher: stubFetcher,
  });

  let opStream;
  let callerStream;
  let browserWs;

  try {
    const { url } = await app.listen();
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken, callerToken } = created.data;

    opStream = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    callerStream = openSseClient(`${url}/api/sessions/${id}/events?token=${callerToken}`);
    await Promise.all([opStream.ready, callerStream.ready]);

    const wsUrl = `${url.replace('http://', 'ws://')}/api/sessions/${id}/voice-ws?token=${callerToken}`;
    browserWs = createBrowserWsClient(wsUrl);
    await browserWs.ready;
    await fakeGemini.waitForConnection();
    await browserWs.waitForMessage((m) => m.type === 'ready');

    // Scam call with zero physical danger -> Gemini proposes routine-guidance
    fakeGemini.sendToProxy({
      serverContent: {
        inputTranscription: {
          text: 'I am safe at home in Tampines, nobody is hurting me, but I transferred $4,800 via PayNow from DBS 10 minutes ago to someone claiming to be police.',
        },
      },
    });
    fakeGemini.sendToProxy({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_scam_1',
            name: 'update_incident_facts',
            args: {
              summary: 'Suspected police/bank impersonation scam via PayNow',
              incidentCategory: 'scam-fraud',
              ongoingThreat: 'denied',
              injuries: 'none',
              scamBank: 'DBS',
              scamAmount: 'S$4,800',
              scamTransferTiming: '10 minutes ago',
            },
          },
          {
            id: 'fc_scam_2',
            name: 'propose_police_action',
            args: {
              type: 'routine-guidance',
              summary: 'Non-emergency suspected scam — provide Routine SPF Guidance (No Dispatch)',
              reason: 'Caller is physically safe with no ongoing threat; financial fraud requires bank freeze and e-Report',
            },
          },
        ],
      },
    });

    const scamSnap = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.priorityAlert?.code === 'routine-guidance',
    );
    assert.equal(scamSnap.data.priorityAlert.severity, 'information');

    // Operator approves Routine SPF Guidance (No Dispatch)
    const guidanceRes = await apiJson(url, `/api/sessions/${id}/guidance`, {
      method: 'POST',
      token: operatorToken,
      body: {
        guidanceType: 'scam-fraud-routine',
        evidenceKey: scamSnap.data.dispatchEvidenceKey,
      },
    });
    assert.equal(guidanceRes.status, 201);
    assert.equal(guidanceRes.data.idempotent, false);
    assert.equal(guidanceRes.data.voiceUpdateDelivered, true);
    assert.equal(guidanceRes.data.action.kind, 'guidance');
    assert.equal(guidanceRes.data.action.dispatched, false);
    assert.equal(guidanceRes.data.action.unitCount, 0);
    assert.equal(guidanceRes.data.action.station, null);
    assert.equal(guidanceRes.data.action.guidance.steps.length, 3);

    const stepText = guidanceRes.data.action.guidance.steps.map((s) => `${s.title} ${s.detail}`).join(' ');
    assert.match(stepText, /kill-switch/i);
    assert.match(stepText, /DBS/);
    assert.match(stepText, /e-Report/i);
    assert.match(stepText, /1799/);
    assert.match(stepText, /ScamShield/i);

    // Duplicate guidance approval is idempotent
    const dupGuidance = await apiJson(url, `/api/sessions/${id}/guidance`, {
      method: 'POST',
      token: operatorToken,
      body: { guidanceType: 'scam-fraud-routine' },
    });
    assert.equal(dupGuidance.status, 200);
    assert.equal(dupGuidance.data.idempotent, true);
    assert.equal(dupGuidance.data.voiceUpdateDelivered, false);
    assert.equal(dupGuidance.data.snapshot.guidanceActions.length, 1);

    // Caller SSE receives guidance banner (kind: 'guidance', zero dispatch)
    const callerGuidance = await callerStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.dispatchStatus?.kind === 'guidance',
    );
    assertCallerSafeSnapshot(callerGuidance.data);
    assert.equal(callerGuidance.data.dispatchStatus.dispatched, false);
    assert.equal(callerGuidance.data.dispatchStatus.unitCount, 0);
    assert.match(callerGuidance.data.dispatchStatus.headline, /no emergency dispatch/i);
    assert.match(callerGuidance.data.dispatchStatus.detail, /kill-switch/i);
    assert.match(callerGuidance.data.dispatchStatus.detail, /e-Report/i);
    assert.match(callerGuidance.data.dispatchStatus.detail, /1799/);

    // Fake Gemini Live received authoritative [OPERATOR SYSTEM UPDATE] with NO dispatch + 3 SPF steps
    const voiceFrame = await fakeGemini.waitForFrame((frame) => {
      const txt = frame?.clientContent?.turns?.[0]?.parts?.[0]?.text ?? '';
      return txt.includes('[OPERATOR SYSTEM UPDATE — AUTHORIZED BY HUMAN OPERATOR]') && txt.includes('ScamShield');
    });
    const voiceText = voiceFrame.clientContent.turns[0].parts[0].text;
    assert.match(voiceText, /NO emergency police unit/);
    assert.match(voiceText, /DBS/);
    assert.match(voiceText, /kill-switch/i);
    assert.match(voiceText, /e-Report/i);
    assert.match(voiceText, /1799/);

    // Verify diagnostics and persistence across server restart
    const diag = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
    const gEvent = diag.data.events.find((e) => e.event === 'guidance.approved');
    assert.ok(gEvent);
    assert.equal(gEvent.payload.dispatched, false);
    assert.equal(gEvent.payload.unitCount, 0);
    assert.equal(gEvent.payload.voiceUpdateDelivered, true);

    await opStream.close();
    await callerStream.close();
    browserWs.close();
    await app.close();

    app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, mapFetcher: stubFetcher });
    const restarted = await app.listen();
    const reloaded = await apiJson(restarted.url, `/api/sessions/${id}`, { token: operatorToken });
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.data.routineGuidance.dispatched, false);
    assert.equal(reloaded.data.routineGuidance.unitCount, 0);
    assert.equal(reloaded.data.dispatchStatus.kind, 'guidance');
    assert.equal(reloaded.data.priorityAlert.code, 'routine-guidance');
  } finally {
    await opStream?.close();
    await callerStream?.close();
    browserWs?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T05-5: Priority alert deterministic precedence across all severity tiers with zero dismiss action', () => {
  // 0. Empty incident -> null
  assert.equal(selectPriorityAlert({ incident: { fields: {} }, dispatchActions: [] }), null);

  // 1. Critical post-dispatch location conflict outranks everything
  const conflictAlert = selectPriorityAlert({
    incident: {
      fields: {
        location: { value: 'Blk 185 Toa Payoh Central', source: { messageId: 'msg_9' } },
        threat: { kind: 'active', evidence: 'Intruder on scene' },
      },
      locationNeedsReview: true,
      proposedAction: { type: 'priority-patrol', summary: 'Patrol' },
    },
    dispatchActions: [
      {
        id: 'dsp_1',
        kind: 'dispatch',
        status: 'confirmed',
        progress: 'en-route',
        station: { id: 'toa-payoh-npc', name: 'Toa Payoh NPC' },
        incidentSnapshot: { location: 'Blk 183 Toa Payoh Central' },
        requestedAt: 1000,
        arrivesAt: 61000,
      },
    ],
    now: 15000,
  });
  assert.equal(conflictAlert.severity, 'critical');
  assert.equal(conflictAlert.code, 'location-changed-after-dispatch');
  assert.equal(conflictAlert.source.messageId, 'msg_9');
  assert.equal('dismiss' in conflictAlert, false);

  // 2. Critical ongoing threat (no dispatch) outranks location-needs-review & patrol-review
  const threatAlert = selectPriorityAlert({
    incident: {
      fields: {
        location: { value: 'somewhere near Toa Payoh', uncertain: true },
        threat: { kind: 'active', evidence: 'Forced entry attempt', source: { messageId: 'msg_2' } },
      },
      locationNeedsReview: true,
      proposedAction: { type: 'priority-patrol', summary: 'Send patrol' },
    },
    dispatchActions: [],
  });
  assert.equal(threatAlert.severity, 'critical');
  assert.equal(threatAlert.code, 'ongoing-threat');
  assert.equal(threatAlert.source.messageId, 'msg_2');

  // 3. Warning location-needs-review outranks patrol-review & routine-guidance
  const locReviewAlert = selectPriorityAlert({
    incident: {
      fields: {
        location: { value: 'Blk 183 or Blk 185 Toa Payoh', uncertain: true, source: { messageId: 'msg_3' } },
      },
      locationNeedsReview: true,
      proposedAction: { type: 'priority-patrol', summary: 'Witness break-in' },
    },
    dispatchActions: [],
  });
  assert.equal(locReviewAlert.severity, 'warning');
  assert.equal(locReviewAlert.code, 'location-needs-review');
  assert.equal(locReviewAlert.source.messageId, 'msg_3');

  // 4. Warning patrol-review when location is clear and no unit dispatched
  const patrolAlert = selectPriorityAlert({
    incident: {
      fields: { location: { value: '200 Victoria Street' } },
      locationNeedsReview: false,
      proposedAction: { type: 'priority-patrol', summary: 'Break-in in progress at Bugis', source: { messageId: 'msg_4' } },
    },
    dispatchActions: [],
  });
  assert.equal(patrolAlert.severity, 'warning');
  assert.equal(patrolAlert.code, 'patrol-review');
  assert.equal(patrolAlert.source.messageId, 'msg_4');

  // 5. Information dispatch-active when active dispatch exists with no location conflict
  const activeAlert = selectPriorityAlert({
    incident: { fields: { location: { value: '200 Victoria Street' } } },
    dispatchActions: [
      {
        id: 'dsp_2',
        kind: 'dispatch',
        status: 'confirmed',
        progress: 'sent',
        station: { id: 'rochor-npc', name: 'Rochor NPC' },
        incidentSnapshot: { location: '200 Victoria Street', enRouteAt: 9000, etaMinutes: 5 },
        requestedAt: 1000,
        arrivesAt: 61000,
      },
    ],
    now: 20000,
  });
  assert.equal(activeAlert.severity, 'information');
  assert.equal(activeAlert.code, 'dispatch-active');
  assert.equal(activeAlert.title, 'SPF dispatch en route');

  // 6. Information routine-guidance when proposed or approved
  const guidanceProposed = selectPriorityAlert({
    incident: {
      fields: { category: { kind: 'scam-fraud' } },
      proposedAction: { type: 'routine-guidance', summary: 'Scam guidance', source: { messageId: 'msg_5' } },
    },
    dispatchActions: [],
  });
  assert.equal(guidanceProposed.severity, 'information');
  assert.equal(guidanceProposed.code, 'routine-guidance');
});


test('T05-6: Different-station duplicate rejection, non-location drift duplicate rejection, cross-kind ID collision, guidance-while-dispatched 409, guidance->dispatch escalation, and offline voice delivery', async () => {
  const { dir, dbPath } = createTempDbPath('guard-edges');
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, mapFetcher: stubFetcher });

  try {
    const { url } = await app.listen();

    // Session A: Dispatch first (with NO live voice WS open -> voiceUpdateDelivered: false)
    const sA = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: idA, operatorToken: tokA } = sA.data;

    const pA = await apiJson(url, `/api/sessions/${idA}/incident`, {
      method: 'PATCH',
      token: tokA,
      body: {
        fields: {
          location: { value: 'Blk 183 Toa Payoh Central' },
          threat: { kind: 'active', value: 'Threat ongoing', evidence: 'Door banging' },
        },
        review: 'immediate-threat',
      },
    });
    const evKeyA = pA.data.snapshot.dispatchEvidenceKey;

    const firstDisp = await apiJson(url, `/api/sessions/${idA}/dispatch`, {
      method: 'POST',
      token: tokA,
      body: {
        id: 'dsp_active_a',
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey: evKeyA,
      },
    });
    assert.equal(firstDisp.status, 201);
    assert.equal(firstDisp.data.voiceUpdateDelivered, false);

    // Second dispatch to a DIFFERENT eligible station (bishan-npc) for the SAME location -> 409 duplicate_dispatch
    const diffStation = await apiJson(url, `/api/sessions/${idA}/dispatch`, {
      method: 'POST',
      token: tokA,
      body: {
        id: 'dsp_other_station',
        stationId: 'bishan-npc',
        mode: 'urgent-dispatch',
        evidenceKey: evKeyA,
      },
    });
    assert.equal(diffStation.status, 409);
    assert.equal(diffStation.data.code, 'duplicate_dispatch');

    // Non-location fact drift (injuries updated, location unchanged) + omitting evidenceKey -> 409 duplicate_dispatch
    await apiJson(url, `/api/sessions/${idA}/incident`, {
      method: 'PATCH',
      token: tokA,
      body: {
        fields: {
          injuries: { kind: 'reported', value: 'Injuries reported', evidence: 'Sprained wrist' },
        },
      },
    });
    const driftedDup = await apiJson(url, `/api/sessions/${idA}/dispatch`, {
      method: 'POST',
      token: tokA,
      body: {
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
      },
    });
    assert.equal(driftedDup.status, 409);
    assert.equal(driftedDup.data.code, 'duplicate_dispatch');

    // POST /guidance while emergency dispatch is active -> 409 dispatch_already_active
    const guidanceBlocked = await apiJson(url, `/api/sessions/${idA}/guidance`, {
      method: 'POST',
      token: tokA,
      body: { guidanceType: 'scam-fraud-routine' },
    });
    assert.equal(guidanceBlocked.status, 409);
    assert.equal(guidanceBlocked.data.code, 'dispatch_already_active');

    // Cross-kind ID collision: passing active dispatch ID to POST /guidance -> 409
    const crossKindGuidance = await apiJson(url, `/api/sessions/${idA}/guidance`, {
      method: 'POST',
      token: tokA,
      body: { id: 'dsp_active_a', guidanceType: 'scam-fraud-routine' },
    });
    assert.equal(crossKindGuidance.status, 409);
    assert.equal(crossKindGuidance.data.code, 'action_id_conflict');

    // Session B: Routine SPF Guidance first -> cross-kind ID collision on /dispatch -> escalation to emergency dispatch (201)
    const sB = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: idB, operatorToken: tokB } = sB.data;

    const gRes = await apiJson(url, `/api/sessions/${idB}/guidance`, {
      method: 'POST',
      token: tokB,
      body: { id: 'gdn_first_b', guidanceType: 'scam-fraud-routine' },
    });
    assert.equal(gRes.status, 201);
    assert.equal(gRes.data.voiceUpdateDelivered, false);

    // Clarify location in case situation escalates
    const pB = await apiJson(url, `/api/sessions/${idB}/incident`, {
      method: 'PATCH',
      token: tokB,
      body: {
        fields: {
          location: { value: '200 Victoria Street' },
          threat: { kind: 'active', value: 'Threat ongoing', evidence: 'Scammer arrived outside shop' },
        },
        review: 'immediate-threat',
      },
    });

    // Passing existing guidance ID to POST /dispatch -> 409 action_id_conflict
    const crossKindDispatch = await apiJson(url, `/api/sessions/${idB}/dispatch`, {
      method: 'POST',
      token: tokB,
      body: {
        id: 'gdn_first_b',
        stationId: 'rochor-npc',
        mode: 'urgent-dispatch',
        evidenceKey: pB.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(crossKindDispatch.status, 409);
    assert.equal(crossKindDispatch.data.code, 'action_id_conflict');

    // Escalation from routine guidance to emergency SPF dispatch with a fresh decision ID succeeds (201)
    const escalated = await apiJson(url, `/api/sessions/${idB}/dispatch`, {
      method: 'POST',
      token: tokB,
      body: {
        id: 'dsp_escalated_b',
        stationId: 'rochor-npc',
        mode: 'urgent-dispatch',
        evidenceKey: pB.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(escalated.status, 201);
    assert.equal(escalated.data.action.station.id, 'rochor-npc');
    assert.equal(escalated.data.action.dispatched, true);
    assert.equal(escalated.data.snapshot.dispatchActions.length, 2);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('T05-7: Post-dispatch PATCH /incident location conflict & post-dispatch uncertain locations refuse guessed pin, keep priority alert active, and block unclarified re-dispatch', async () => {
  const { dir, dbPath } = createTempDbPath('post-dispatch-uncertain');
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  const app = createAtlasServer({ port: 0, host: '127.0.0.1', dbPath, mapFetcher: stubFetcher });

  try {
    const { url } = await app.listen();
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken } = created.data;

    // Initial clarified incident & dispatch at Blk 183 Toa Payoh Central
    const p1 = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          location: { value: 'Blk 183 Toa Payoh Central' },
          threat: { kind: 'active', value: 'Threat ongoing', evidence: 'Aggressive knocking' },
        },
        review: 'immediate-threat',
      },
    });
    const d1 = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey: p1.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(d1.status, 201);

    // Case A: Post-dispatch uncertainty WITHOUT changing location text (locationNeedsReview: true)
    const pUncertainSame = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { locationNeedsReview: true },
    });
    assert.equal(pUncertainSame.status, 200);
    assert.equal(pUncertainSame.data.snapshot.locationConflict, null);
    assert.equal(pUncertainSame.data.snapshot.priorityAlert.severity, 'warning');
    assert.equal(pUncertainSame.data.snapshot.priorityAlert.code, 'location-needs-review');
    assert.match(pUncertainSame.data.snapshot.priorityAlert.detail, /Toa Payoh NPC/);
    assert.match(pUncertainSame.data.snapshot.priorityAlert.detail, /Clarify the exact Singapore address/i);

    const mapUncertainSame = await apiJson(url, `/api/sessions/${id}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(mapUncertainSame.status, 200);
    assert.equal(mapUncertainSame.data.needsReview, true);
    assert.equal(mapUncertainSame.data.incident, null);

    // Case B: Post-dispatch location changed via PATCH /incident to an UNCERTAIN address ("Blk 185 or Blk 187")
    const pUncertainChanged = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          location: { value: 'Blk 185 or Blk 187 Toa Payoh Central', uncertain: true, status: 'needs-clarification' },
        },
        locationNeedsReview: true,
      },
    });
    assert.equal(pUncertainChanged.status, 200);
    assert.equal(pUncertainChanged.data.snapshot.priorityAlert.severity, 'critical');
    assert.equal(pUncertainChanged.data.snapshot.priorityAlert.code, 'location-changed-after-dispatch');
    assert.match(pUncertainChanged.data.snapshot.priorityAlert.detail, /Clarify the exact Singapore address before sending an updated dispatch/i);
    assert.equal(pUncertainChanged.data.snapshot.dispatchActions[0].incidentSnapshot.location, 'Blk 183 Toa Payoh Central');

    // POST /map refuses guessed pin for ambiguous updated address
    const mapUncertainChanged = await apiJson(url, `/api/sessions/${id}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(mapUncertainChanged.status, 200);
    assert.equal(mapUncertainChanged.data.needsReview, true);
    assert.equal(mapUncertainChanged.data.incident, null);
    assert.deepEqual(mapUncertainChanged.data.stations, []);

    // Attempting updated dispatch while address is uncertain returns 409 location_unclarified
    const blockedRedispatch = await apiJson(url, `/api/sessions/${id}/dispatch`, {
      method: 'POST',
      token: operatorToken,
      body: {
        stationId: 'toa-payoh-npc',
        mode: 'urgent-dispatch',
        evidenceKey: pUncertainChanged.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(blockedRedispatch.status, 409);
    assert.equal(blockedRedispatch.data.code, 'location_unclarified');

    // Diagnostics recorded dispatch.location_conflict from PATCH /incident
    const diag = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
    assert.ok(diag.data.events.some((e) => e.event === 'dispatch.location_conflict'));
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('T05-8: Progress timers cancel cleanly on session close and when superseded by an updated dispatch', async () => {
  const { dir, dbPath } = createTempDbPath('timer-cancel');
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  const app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    mapFetcher: stubFetcher,
    dispatchProgressMs: { enRouteAfterMs: 60, arrivesAfterMs: 140 },
  });

  try {
    const { url } = await app.listen();

    // Case 1: Close session immediately after dispatch -> zero dispatch.progress events emitted
    const sClose = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: closeId, operatorToken: closeTok } = sClose.data;
    const pClose = await apiJson(url, `/api/sessions/${closeId}/incident`, {
      method: 'PATCH',
      token: closeTok,
      body: { fields: { location: { value: 'Blk 183 Toa Payoh Central' } } },
    });
    const dClose = await apiJson(url, `/api/sessions/${closeId}/dispatch`, {
      method: 'POST',
      token: closeTok,
      body: {
        id: 'dsp_closed_session',
        stationId: 'toa-payoh-npc',
        evidenceKey: pClose.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(dClose.status, 201);

    await apiJson(url, `/api/sessions/${closeId}/incident`, {
      method: 'PATCH',
      token: closeTok,
      body: { incidentClosed: true },
    });

    await new Promise((resolve) => setTimeout(resolve, 220));
    const closeDiag = await apiJson(url, `/api/sessions/${closeId}/diagnostics`, { token: closeTok });
    const closedProgressEvents = closeDiag.data.events.filter((e) => e.event === 'dispatch.progress');
    assert.equal(closedProgressEvents.length, 0, 'Closed session must not emit spurious dispatch.progress events');

    // Case 2: Supersede active dispatch before its timers fire -> zero progress events for superseded action
    const sSup = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id: supId, operatorToken: supTok } = sSup.data;
    const pSup1 = await apiJson(url, `/api/sessions/${supId}/incident`, {
      method: 'PATCH',
      token: supTok,
      body: { fields: { location: { value: 'Blk 183 Toa Payoh Central' } } },
    });
    const dSup1 = await apiJson(url, `/api/sessions/${supId}/dispatch`, {
      method: 'POST',
      token: supTok,
      body: {
        id: 'dsp_superseded_1',
        stationId: 'toa-payoh-npc',
        evidenceKey: pSup1.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(dSup1.status, 201);

    // Immediately change location and send updated dispatch before 60ms timer fires
    const pSup2 = await apiJson(url, `/api/sessions/${supId}/incident`, {
      method: 'PATCH',
      token: supTok,
      body: { fields: { location: { value: 'Blk 185 Toa Payoh Central' } } },
    });
    const dSup2 = await apiJson(url, `/api/sessions/${supId}/dispatch`, {
      method: 'POST',
      token: supTok,
      body: {
        id: 'dsp_updated_2',
        stationId: 'toa-payoh-npc',
        evidenceKey: pSup2.data.snapshot.dispatchEvidenceKey,
      },
    });
    assert.equal(dSup2.status, 201);
    assert.equal(dSup2.data.action.supersedesDispatchId, 'dsp_superseded_1');

    await new Promise((resolve) => setTimeout(resolve, 240));
    const supDiag = await apiJson(url, `/api/sessions/${supId}/diagnostics`, { token: supTok });
    const progressEvents = supDiag.data.events.filter((e) => e.event === 'dispatch.progress');
    assert.ok(progressEvents.length >= 2, 'Updated dispatch should emit en-route and arrived progress events');
    assert.equal(
      progressEvents.some((e) => e.payload.actionId === 'dsp_superseded_1'),
      false,
      'Superseded dispatch timers must be cancelled and never emit progress events',
    );
    assert.ok(progressEvents.some((e) => e.payload.actionId === 'dsp_updated_2' && e.payload.progress === 'en-route'));
    assert.ok(progressEvents.some((e) => e.payload.actionId === 'dsp_updated_2' && e.payload.progress === 'arrived'));
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

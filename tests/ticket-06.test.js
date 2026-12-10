import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createAtlasServer } from '../server/index.js';
import { SCENARIOS, SCENARIO_IDS, getScenarioById } from '../public/scenarios.js';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-t06-${label}-`));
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
  assert.equal('scenarioId' in snap, true);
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

  const ready = (async () => {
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

  return { ready, events, waitForEvent, close };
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
      const idx = frameWaiters.findIndex((w) => receivedFrames.some((f, i) => w.predicate(f, i)));
      if (idx === -1) break;
      const [w] = frameWaiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(receivedFrames.find((f, i) => w.predicate(f, i)));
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
    const existing = receivedFrames.find((f, i) => predicate(f, i));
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

function callerBeat(scenarioId, beatNumber) {
  const scenario = getScenarioById(scenarioId);
  assert.ok(scenario, `Scenario "${scenarioId}" must exist`);
  const beat = scenario.beats.find((item) => item.type === 'caller' && item.beatNumber === beatNumber);
  assert.ok(beat, `Scenario "${scenarioId}" beat ${beatNumber} must exist`);
  return beat.line;
}

test('T06-1: Scenario assets, UI wiring, strict scenarioId validation, and zero script/fact leakage', async () => {
  const { dir, dbPath } = createTempDbPath('assets');
  const fakeGemini = await createFakeGeminiServer();
  const stubFetcher = async () => ({ ok: true, json: async () => [] });
  const app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl: fakeGemini.wsUrl,
    mapFetcher: stubFetcher,
  });

  try {
    // Validate SCENARIOS definitions are strictly SPF-only (3 scenarios, 4 spoken caller beats each)
    assert.deepEqual(SCENARIO_IDS, [
      'active-threat-toa-payoh',
      'witness-breakin-bugis',
      'scam-fraud-guidance',
    ]);
    assert.equal(SCENARIOS.length, 3);
    for (const scenario of SCENARIOS) {
      const callerBeats = scenario.beats.filter((b) => b.type === 'caller');
      const checkpoints = scenario.beats.filter((b) => b.type === 'operator');
      assert.equal(callerBeats.length, 4, `${scenario.id} should have 4 caller beats`);
      assert.ok(checkpoints.length >= 1, `${scenario.id} should have >=1 operator checkpoint`);
      for (const cp of checkpoints) {
        assert.equal('line' in cp, false, 'Operator checkpoint must not carry a sendable caller line');
      }
      const serialized = JSON.stringify(scenario);
      assert.doesNotMatch(serialized, /\bSCDF\b|NurseFirst|ambulance|fire engine/i);
    }

    const { url } = await app.listen();
    const wsBaseUrl = url.replace(/^http:/, 'ws:');

    // Static HTML, CSS, and JS modules serve cleanly
    const [indexRes, callerRes, jsRes, cssRes, clientRes] = await Promise.all([
      fetch(`${url}/gemini`),
      fetch(`${url}/caller`),
      fetch(`${url}/scenarios.js`),
      fetch(`${url}/scenarios.css`),
      fetch(`${url}/client.js`),
    ]);
    assert.equal(indexRes.status, 200);
    assert.equal(callerRes.status, 200);
    assert.equal(jsRes.status, 200);
    assert.equal(cssRes.status, 200);
    assert.equal(clientRes.status, 200);

    const html = await indexRes.text();
    assert.match(html, /href="\/scenarios\.css"/);
    assert.match(html, /id="scenario-launcher"/);
    assert.match(html, /id="setup-scenario-grid"/);
    assert.match(html, /id="caller-cue-card"/);
    assert.match(await clientRes.text(), /from '\.\/scenarios\.js'/);

    // Invalid scenarioId rejected with 400 on POST /api/sessions, /fresh, and PATCH /incident
    const badCreate = await apiJson(url, '/api/sessions', {
      method: 'POST',
      body: { scenarioId: 'non-existent-scdf-fire' },
    });
    assert.equal(badCreate.status, 400);

    const badTypeCreate = await apiJson(url, '/api/sessions', {
      method: 'POST',
      body: { scenarioId: 999 },
    });
    assert.equal(badTypeCreate.status, 400);

    // Create Scenario 1 session and confirm ZERO leakage in Operator state, Caller snapshot, and Gemini setup
    const created = await apiJson(url, '/api/sessions', {
      method: 'POST',
      body: { scenarioId: 'active-threat-toa-payoh' },
    });
    assert.equal(created.status, 201);
    const { id, operatorToken, callerToken } = created.data;
    assert.equal(created.data.scenarioId, 'active-threat-toa-payoh');
    assert.deepEqual(created.data.incident.fields, {});
    assert.deepEqual(created.data.incident.descriptions, { caller: {}, other: {} });
    assert.equal(created.data.distress.stated, null);
    assert.equal(created.data.distress.observation, null);
    assert.deepEqual(created.data.messages, []);
    assert.deepEqual(created.data.dispatchActions, []);
    assert.equal(created.data.priorityAlert, null);

    // Caller snapshot carries scenarioId for automatic Cue Card loading on /caller link, without operator fields
    const callerSnap = await apiJson(url, `/api/sessions/${id}`, { token: callerToken });
    assert.equal(callerSnap.status, 200);
    assertCallerSafeSnapshot(callerSnap.data);
    assert.equal(callerSnap.data.scenarioId, 'active-threat-toa-payoh');

    // Invalid scenarioId also rejected on /fresh and PATCH /incident
    const badFresh = await apiJson(url, `/api/sessions/${id}/fresh`, {
      method: 'POST',
      token: operatorToken,
      body: { scenarioId: 'unknown-scenario' },
    });
    assert.equal(badFresh.status, 400);

    const badPatch = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: { scenarioId: 'unknown-scenario' },
    });
    assert.equal(badPatch.status, 400);

    // Connect caller WS for Scenario 1 session AND a blank session and verify Gemini setup is byte-for-byte identical (zero leakage)
    const blankCreated = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    assert.equal(blankCreated.status, 201);

    const browserWs = createBrowserWsClient(
      `${wsBaseUrl}/api/sessions/${id}/voice-ws?token=${encodeURIComponent(callerToken)}`,
    );
    let setupScenario;
    try {
      await browserWs.ready;
      setupScenario = await fakeGemini.waitForFrame((f) => Boolean(f.setup));
      const systemText = setupScenario.setup.systemInstruction.parts[0].text;
      assert.doesNotMatch(systemText, /active-threat-toa-payoh/i);
      assert.doesNotMatch(systemText, /Block 183|Block 185|Toa Payoh/i);
      assert.doesNotMatch(systemText, /red cap|navy hoodie|tan trousers/i);
      assert.doesNotMatch(systemText, /shouting and banging/i);
      await browserWs.waitForMessage((m) => m.type === 'ready');
    } finally {
      browserWs.close();
    }

    const prevFrameCount = fakeGemini.receivedFrames.length;
    const blankWs = createBrowserWsClient(
      `${wsBaseUrl}/api/sessions/${blankCreated.data.id}/voice-ws?token=${encodeURIComponent(blankCreated.data.callerToken)}`,
    );
    try {
      await blankWs.ready;
      const setupBlank = await fakeGemini.waitForFrame(
        (f, idx) => idx >= prevFrameCount && Boolean(f.setup),
      );
      assert.deepEqual(setupScenario, setupBlank, 'Gemini setup frame must not vary by scenarioId');
      await blankWs.waitForMessage((m) => m.type === 'ready');
    } finally {
      blankWs.close();
    }
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T06-2: Scenario 1 full cycle (active-threat-toa-payoh) — Initial area, Blk 183 + SVG + fear + quiet cue, Toa Payoh NPC dispatch, Blk 185 conflict + updated dispatch, and restart persistence', async () => {
  const { dir, dbPath } = createTempDbPath('s1');
  const fakeGemini = await createFakeGeminiServer();
  let nominatimCalls = 0;
  const stubFetcher = async () => {
    nominatimCalls += 1;
    return { ok: true, json: async () => [] };
  };

  let app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl: fakeGemini.wsUrl,
    mapFetcher: stubFetcher,
    dispatchProgressMs: { enRouteAfterMs: 60, arrivesAfterMs: 140 },
  });

  let sessionId;
  let operatorToken;
  let callerToken;
  let firstDispatchId;
  let secondDispatchId;

  try {
    const { url } = await app.listen();
    const wsBaseUrl = url.replace(/^http:/, 'ws:');

    const created = await apiJson(url, '/api/sessions', {
      method: 'POST',
      body: { scenarioId: 'active-threat-toa-payoh' },
    });
    assert.equal(created.status, 201);
    sessionId = created.data.id;
    operatorToken = created.data.operatorToken;
    callerToken = created.data.callerToken;

    const opSse = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${encodeURIComponent(operatorToken)}`);
    const callerSse = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${encodeURIComponent(callerToken)}`);
    const browserWs = createBrowserWsClient(
      `${wsBaseUrl}/api/sessions/${sessionId}/voice-ws?token=${encodeURIComponent(callerToken)}`,
    );

    try {
      await Promise.all([opSse.ready, callerSse.ready, browserWs.ready]);
      await fakeGemini.waitForFrame((f) => Boolean(f.setup));
      await browserWs.waitForMessage((m) => m.type === 'ready');

      // Beat 1: Approximate Toa Payoh area + ongoing threat + stated fear
      const beat1 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('active-threat-toa-payoh', 1), channel: 'voice' },
      });
      assert.equal(beat1.status, 201);
      assert.equal(beat1.data.deliveredLive, true);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's1_b1_facts',
              name: 'update_incident_facts',
              args: {
                summary: 'Someone shouting and banging aggressively on flat door',
                incidentCategory: 'active-threat',
                initialArea: 'Toa Payoh',
                ongoingThreat: 'active',
                threatDetail: 'Aggressive person trying to force entry into flat',
              },
            },
            {
              id: 's1_b1_feeling',
              name: 'record_caller_feeling',
              args: {
                feeling: 'worried',
                rawFeeling: 'scared',
                quote: "I'm really scared he's going to force his way in.",
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's1_b1_feeling'));

      // Map shows Initial area only (no clarified pin yet)
      const map1 = await apiJson(url, `/api/sessions/${sessionId}/map`, {
        method: 'POST',
        token: operatorToken,
        body: {},
      });
      assert.equal(map1.status, 200);
      assert.equal(map1.data.status, 'initial_area');
      assert.ok(map1.data.area);
      assert.equal(map1.data.incident, null);
      assert.equal(nominatimCalls, 0);

      // Beat 2: Clarifies Blk 183 Toa Payoh Central, Lift Lobby B, no injuries
      const beat2 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('active-threat-toa-payoh', 2), channel: 'voice' },
      });
      assert.equal(beat2.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's1_b2_facts',
              name: 'update_incident_facts',
              args: {
                incidentLocation: 'Block 183 Toa Payoh Central',
                unitOrLandmark: 'Lift Lobby B',
                callerLocation: 'Block 183 Toa Payoh Central, Lift Lobby B',
                injuries: 'none',
                injuryDetail: 'Nobody hurt yet, caller alone inside flat',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's1_b2_facts'));

      // Beat 3: Suspect clothing description + quiet-voice cue + urgent-dispatch proposal
      const beat3 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('active-threat-toa-payoh', 3), channel: 'voice' },
      });
      assert.equal(beat3.status, 201);

      const voiceCueRes = await apiJson(url, `/api/sessions/${sessionId}/voice-cue`, {
        method: 'POST',
        token: callerToken,
        body: { voiceCue: 'quieter', voiceLevelDropDb: 9, messageId: beat3.data.message.id },
      });
      assert.equal(voiceCueRes.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's1_b3_desc_hat',
              name: 'record_person_description',
              args: {
                subject: 'other',
                slot: 'headwear',
                color: 'red',
                garment: 'cap',
              },
            },
            {
              id: 's1_b3_desc_hoodie',
              name: 'record_person_description',
              args: {
                subject: 'other',
                slot: 'outerwear',
                color: 'navy',
                garment: 'hoodie',
              },
            },
            {
              id: 's1_b3_desc_pants',
              name: 'record_person_description',
              args: {
                subject: 'other',
                slot: 'bottom',
                color: 'tan',
                garment: 'trousers',
              },
            },
            {
              id: 's1_b3_action',
              name: 'propose_police_action',
              args: {
                type: 'urgent-dispatch',
                summary: 'Active forced-entry threat at Blk 183 Toa Payoh Central',
                reason: 'Aggressive subject banging on flat door trying to force entry',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's1_b3_action'));

      const snapBeforeDispatch = await opSse.waitForEvent(
        (ev) =>
          ev.event === 'snapshot' &&
          ev.data.incident?.descriptions?.other?.headwear?.label === 'red cap' &&
          ev.data.incident?.descriptions?.other?.bottom?.label === 'tan trousers' &&
          ev.data.distress?.observation?.voiceCue === 'quieter',
      );
      assert.equal(snapBeforeDispatch.data.incident.descriptions.other.outerwear.label, 'navy hoodie');
      assert.equal(snapBeforeDispatch.data.incident.descriptions.other.bottom.label, 'tan trousers');
      assert.equal(snapBeforeDispatch.data.distress.stated.feeling, 'worried');
      assert.equal(snapBeforeDispatch.data.distress.stated.rawFeeling, 'scared');
      assert.equal(snapBeforeDispatch.data.priorityAlert?.severity, 'critical');
      assert.equal(snapBeforeDispatch.data.priorityAlert?.code, 'ongoing-threat');

      // Map pins Blk 183 and surfaces Toa Payoh NPC (~0.16 km)
      const map2 = await apiJson(url, `/api/sessions/${sessionId}/map`, {
        method: 'POST',
        token: operatorToken,
        body: {},
      });
      assert.equal(map2.status, 200);
      assert.equal(map2.data.status, 'clarified');
      assert.ok(map2.data.incident);
      assert.equal(map2.data.stations[0].id, 'toa-payoh-npc');
      assert.ok(map2.data.stations[0].distanceKm < 0.3);
      assert.equal(nominatimCalls, 0);

      // Operator Checkpoint 1: Dispatch Toa Payoh NPC (~5 min ETA)
      const dispatch1 = await apiJson(url, `/api/sessions/${sessionId}/dispatch`, {
        method: 'POST',
        token: operatorToken,
        body: {
          stationId: 'toa-payoh-npc',
          mode: 'urgent-dispatch',
          evidenceKey: snapBeforeDispatch.data.dispatchEvidenceKey,
        },
      });
      assert.equal(dispatch1.status, 201);
      assert.equal(dispatch1.data.voiceUpdateDelivered, true);
      firstDispatchId = dispatch1.data.action.id;
      assert.equal(dispatch1.data.action.station.id, 'toa-payoh-npc');
      assert.match(dispatch1.data.action.incidentSnapshot.location, /183/);

      // Gemini Live receives authoritative [OPERATOR SYSTEM UPDATE] & Caller SSE receives banner
      const opUpdate1 = await fakeGemini.waitForFrame((f) => {
        const text = f.clientContent?.turns?.[0]?.parts?.[0]?.text || '';
        return text.includes('[OPERATOR SYSTEM UPDATE') && text.includes('Toa Payoh NPC');
      });
      assert.match(opUpdate1.clientContent.turns[0].parts[0].text, /183/);

      const callerBanner1 = await callerSse.waitForEvent(
        (ev) => ev.event === 'snapshot' && ev.data.dispatchStatus?.stationName === 'Toa Payoh NPC',
      );
      assertCallerSafeSnapshot(callerBanner1.data);

      // Beat 4: Post-dispatch location correction to Block 185 Toa Payoh Central
      const beat4 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('active-threat-toa-payoh', 4), channel: 'voice' },
      });
      assert.equal(beat4.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's1_b4_correction',
              name: 'update_incident_facts',
              args: {
                incidentLocation: 'Block 185 Toa Payoh Central',
                unitOrLandmark: 'Lift Lobby B',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's1_b4_correction'));

      const conflictSnap = await opSse.waitForEvent(
        (ev) =>
          ev.event === 'snapshot' &&
          ev.data.priorityAlert?.code === 'location-changed-after-dispatch',
      );
      assert.equal(conflictSnap.data.priorityAlert.severity, 'critical');
      assert.ok(conflictSnap.data.locationConflict);
      // Original Blk 183 snapshot stays immutable
      const origAction = conflictSnap.data.dispatchActions.find((a) => a.id === firstDispatchId);
      assert.match(origAction.incidentSnapshot.location, /183/);
      assert.match(conflictSnap.data.incident.fields.location.value, /185/);

      // Map moves pin to Blk 185 Toa Payoh Central
      const map3 = await apiJson(url, `/api/sessions/${sessionId}/map`, {
        method: 'POST',
        token: operatorToken,
        body: {},
      });
      assert.equal(map3.status, 200);
      assert.equal(map3.data.status, 'clarified');
      assert.notEqual(map3.data.incident.lat, map2.data.incident.lat);
      assert.equal(map3.data.stations[0].id, 'toa-payoh-npc');

      // Operator Checkpoint 2: Send updated dispatch for Block 185
      const dispatch2 = await apiJson(url, `/api/sessions/${sessionId}/dispatch`, {
        method: 'POST',
        token: operatorToken,
        body: {
          stationId: 'toa-payoh-npc',
          mode: 'urgent-dispatch',
          evidenceKey: conflictSnap.data.dispatchEvidenceKey,
        },
      });
      assert.equal(dispatch2.status, 201);
      assert.equal(dispatch2.data.voiceUpdateDelivered, true);
      secondDispatchId = dispatch2.data.action.id;
      assert.equal(dispatch2.data.action.incidentSnapshot.isUpdate, true);
      assert.equal(dispatch2.data.action.incidentSnapshot.supersedesDispatchId, firstDispatchId);
      assert.match(dispatch2.data.action.incidentSnapshot.location, /185/);
      assert.equal(dispatch2.data.snapshot.locationConflict, null);

      const opUpdate2 = await fakeGemini.waitForFrame((f) => {
        const text = f.clientContent?.turns?.[0]?.parts?.[0]?.text || '';
        return text.includes('[OPERATOR SYSTEM UPDATE') && text.includes('185');
      });
      assert.match(opUpdate2.clientContent.turns[0].parts[0].text, /Toa Payoh NPC/);
    } finally {
      browserWs.close();
      await opSse.close();
      await callerSse.close();
    }

    // Restart server against same SQLite DB and verify full Scenario 1 persistence
    await app.close();
    app = createAtlasServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      geminiWsUrl: fakeGemini.wsUrl,
      mapFetcher: stubFetcher,
    });
    const { url: reloadedUrl } = await app.listen();

    const reloadedOp = await apiJson(reloadedUrl, `/api/sessions/${sessionId}`, { token: operatorToken });
    assert.equal(reloadedOp.status, 200);
    assert.equal(reloadedOp.data.scenarioId, 'active-threat-toa-payoh');
    assert.equal(reloadedOp.data.messages.filter((m) => m.role === 'caller').length, 4);
    assert.match(reloadedOp.data.incident.fields.location.value, /185/);
    assert.equal(reloadedOp.data.incident.descriptions.other.headwear.label, 'red cap');
    assert.equal(reloadedOp.data.distress.stated.feeling, 'worried');
    assert.equal(reloadedOp.data.distress.stated.rawFeeling, 'scared');
    assert.equal(reloadedOp.data.distress.observation.voiceCue, 'quieter');
    assert.equal(reloadedOp.data.dispatchActions.length, 2);
    assert.match(
      reloadedOp.data.dispatchActions.find((a) => a.id === firstDispatchId).incidentSnapshot.location,
      /183/,
    );
    assert.match(
      reloadedOp.data.dispatchActions.find((a) => a.id === secondDispatchId).incidentSnapshot.location,
      /185/,
    );

    const reloadedCaller = await apiJson(reloadedUrl, `/api/sessions/${sessionId}`, { token: callerToken });
    assert.equal(reloadedCaller.status, 200);
    assertCallerSafeSnapshot(reloadedCaller.data);
    assert.equal(reloadedCaller.data.scenarioId, 'active-threat-toa-payoh');
    assert.equal(reloadedCaller.data.dispatchStatus?.stationName, 'Toa Payoh NPC');
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T06-3: Scenario 2 full cycle (witness-breakin-bugis) — Separate caller/incident locations, BOTH Other & Caller SVG clothing, Rochor NPC Priority Patrol dispatch, and reload persistence', async () => {
  const { dir, dbPath } = createTempDbPath('s2');
  const fakeGemini = await createFakeGeminiServer();
  const stubFetcher = async () => ({ ok: true, json: async () => [] });

  let app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl: fakeGemini.wsUrl,
    mapFetcher: stubFetcher,
  });

  let sessionId;
  let operatorToken;
  let callerToken;

  try {
    const { url } = await app.listen();
    const wsBaseUrl = url.replace(/^http:/, 'ws:');

    const created = await apiJson(url, '/api/sessions', {
      method: 'POST',
      body: { scenarioId: 'witness-breakin-bugis' },
    });
    assert.equal(created.status, 201);
    sessionId = created.data.id;
    operatorToken = created.data.operatorToken;
    callerToken = created.data.callerToken;

    const opSse = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${encodeURIComponent(operatorToken)}`);
    const callerSse = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${encodeURIComponent(callerToken)}`);
    const browserWs = createBrowserWsClient(
      `${wsBaseUrl}/api/sessions/${sessionId}/voice-ws?token=${encodeURIComponent(callerToken)}`,
    );

    try {
      await Promise.all([opSse.ready, callerSse.ready, browserWs.ready]);
      await fakeGemini.waitForFrame((f) => Boolean(f.setup));
      await browserWs.waitForMessage((m) => m.type === 'ready');

      // Beat 1: Ambiguous third-party opening near Bugis
      const b1 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('witness-breakin-bugis', 1), channel: 'voice' },
      });
      assert.equal(b1.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's2_b1_facts',
              name: 'update_incident_facts',
              args: {
                summary: 'Attempted break-in at shuttered shopfront across road',
                incidentCategory: 'property-crime',
                initialArea: 'Bugis',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's2_b1_facts'));

      // Beat 2: Separate caller location vs incident location (200 Victoria Street / Bugis Junction)
      const b2 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('witness-breakin-bugis', 2), channel: 'voice' },
      });
      assert.equal(b2.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's2_b2_facts',
              name: 'update_incident_facts',
              args: {
                incidentLocation: 'Bugis Junction, 200 Victoria Street',
                callerLocation: 'Kopitiam at Raffles Hospital side',
                ongoingThreat: 'active',
                threatDetail: 'Suspect prying back shutter with a metal bar',
                suspectOnScene: 'yes',
                weaponMentioned: 'metal bar',
                injuries: 'none',
                injuryDetail: 'None observed',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's2_b2_facts'));

      // Beat 3: BOTH Other person AND Caller SVG clothing tabs + Priority Patrol proposal
      const b3 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('witness-breakin-bugis', 3), channel: 'voice' },
      });
      assert.equal(b3.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's2_b3_other_cap',
              name: 'record_person_description',
              args: { subject: 'other', slot: 'headwear', color: 'black', garment: 'cap' },
            },
            {
              id: 's2_b3_other_jacket',
              name: 'record_person_description',
              args: { subject: 'other', slot: 'outerwear', color: 'grey', garment: 'jacket' },
            },
            {
              id: 's2_b3_other_jeans',
              name: 'record_person_description',
              args: { subject: 'other', slot: 'bottom', color: 'black', garment: 'jeans', detail: 'dark jeans' },
            },
            {
              id: 's2_b3_caller_shirt',
              name: 'record_person_description',
              args: { subject: 'caller', slot: 'top', color: 'green', garment: 'shirt' },
            },
            {
              id: 's2_b3_caller_shoes',
              name: 'record_person_description',
              args: { subject: 'caller', slot: 'footwear', color: 'white', garment: 'shoes' },
            },
            {
              id: 's2_b3_action',
              name: 'propose_police_action',
              args: {
                type: 'priority-patrol',
                summary: 'Third-party witnessed attempted break-in at 200 Victoria Street',
                reason: 'Suspect prying shuttered shopfront with metal bar across from witness',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's2_b3_action'));

      const readySnap = await opSse.waitForEvent(
        (ev) =>
          ev.event === 'snapshot' &&
          ev.data.incident?.descriptions?.other?.headwear?.label === 'black cap' &&
          ev.data.incident?.descriptions?.caller?.footwear?.label === 'white shoes' &&
          ev.data.incident?.proposedAction?.type === 'priority-patrol',
      );
      assert.equal(readySnap.data.incident.descriptions.other.outerwear.label, 'grey jacket');
      assert.equal(readySnap.data.incident.descriptions.other.bottom.garment, 'jeans');
      assert.equal(readySnap.data.incident.descriptions.caller.top.label, 'green shirt');
      assert.equal(readySnap.data.incident.descriptions.caller.footwear.label, 'white shoes');
      assert.equal(readySnap.data.incident.proposedAction?.type, 'priority-patrol');

      // Map pins Bugis Junction (200 Victoria Street), keeps caller separate, and plots Rochor NPC
      const mapRes = await apiJson(url, `/api/sessions/${sessionId}/map`, {
        method: 'POST',
        token: operatorToken,
        body: {},
      });
      assert.equal(mapRes.status, 200);
      assert.equal(mapRes.data.status, 'clarified');
      assert.ok(mapRes.data.incident);
      assert.ok(mapRes.data.caller, 'Third-party caller location must be tracked separately');
      assert.equal(mapRes.data.stations[0].id, 'rochor-npc');

      // Operator approves Priority Patrol via Rochor NPC
      const dispatchRes = await apiJson(url, `/api/sessions/${sessionId}/dispatch`, {
        method: 'POST',
        token: operatorToken,
        body: {
          stationId: 'rochor-npc',
          mode: 'priority-patrol',
          evidenceKey: readySnap.data.dispatchEvidenceKey,
        },
      });
      assert.equal(dispatchRes.status, 201);
      assert.equal(dispatchRes.data.action.station.id, 'rochor-npc');
      assert.equal(dispatchRes.data.action.mode, 'priority-patrol');
      assert.equal(dispatchRes.data.voiceUpdateDelivered, true);

      const opUpdate = await fakeGemini.waitForFrame((f) => {
        const text = f.clientContent?.turns?.[0]?.parts?.[0]?.text || '';
        return text.includes('[OPERATOR SYSTEM UPDATE') && text.includes('Rochor NPC');
      });
      assert.match(opUpdate.clientContent.turns[0].parts[0].text, /priority SPF patrol/i);

      const callerBanner = await callerSse.waitForEvent(
        (ev) => ev.event === 'snapshot' && ev.data.dispatchStatus?.stationName === 'Rochor NPC',
      );
      assertCallerSafeSnapshot(callerBanner.data);

      // Beat 4: Post-dispatch safe witness update
      const b4 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('witness-breakin-bugis', 4), channel: 'voice' },
      });
      assert.equal(b4.status, 201);
    } finally {
      browserWs.close();
      await opSse.close();
      await callerSse.close();
    }

    // Restart server and confirm full Scenario 2 reload persistence
    await app.close();
    app = createAtlasServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      geminiWsUrl: fakeGemini.wsUrl,
      mapFetcher: stubFetcher,
    });
    const { url: reloadedUrl } = await app.listen();

    const reloaded = await apiJson(reloadedUrl, `/api/sessions/${sessionId}`, { token: operatorToken });
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.data.scenarioId, 'witness-breakin-bugis');
    assert.equal(reloaded.data.messages.filter((m) => m.role === 'caller').length, 4);
    assert.match(reloaded.data.incident.fields.location.value, /200 Victoria Street/i);
    assert.match(reloaded.data.incident.fields.callerLocation.value, /Raffles Hospital/i);
    assert.equal(reloaded.data.incident.descriptions.other.headwear.label, 'black cap');
    assert.equal(reloaded.data.incident.descriptions.caller.top.label, 'green shirt');
    assert.equal(reloaded.data.dispatchActions.length, 1);
    assert.equal(reloaded.data.dispatchActions[0].station.id, 'rochor-npc');
    assert.equal(reloaded.data.dispatchActions[0].mode, 'priority-patrol');
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T06-4: Scenario 3 full cycle (scam-fraud-guidance) — Non-emergency PayNow scam, Routine SPF Guidance (No Dispatch, 0 units, 3 SPF steps), Gemini briefing, and reload persistence', async () => {
  const { dir, dbPath } = createTempDbPath('s3');
  const fakeGemini = await createFakeGeminiServer();
  const stubFetcher = async () => ({ ok: true, json: async () => [] });

  let app = createAtlasServer({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    geminiWsUrl: fakeGemini.wsUrl,
    mapFetcher: stubFetcher,
  });

  let sessionId;
  let operatorToken;
  let callerToken;

  try {
    const { url } = await app.listen();
    const wsBaseUrl = url.replace(/^http:/, 'ws:');

    const created = await apiJson(url, '/api/sessions', {
      method: 'POST',
      body: { scenarioId: 'scam-fraud-guidance' },
    });
    assert.equal(created.status, 201);
    sessionId = created.data.id;
    operatorToken = created.data.operatorToken;
    callerToken = created.data.callerToken;

    const opSse = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${encodeURIComponent(operatorToken)}`);
    const callerSse = openSseClient(`${url}/api/sessions/${sessionId}/events?token=${encodeURIComponent(callerToken)}`);
    const browserWs = createBrowserWsClient(
      `${wsBaseUrl}/api/sessions/${sessionId}/voice-ws?token=${encodeURIComponent(callerToken)}`,
    );

    try {
      await Promise.all([opSse.ready, callerSse.ready, browserWs.ready]);
      await fakeGemini.waitForFrame((f) => Boolean(f.setup));
      await browserWs.waitForMessage((m) => m.type === 'ready');

      // Beat 1: Uncertain WhatsApp impersonation opening
      const b1 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('scam-fraud-guidance', 1), channel: 'voice' },
      });
      assert.equal(b1.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's3_b1_facts',
              name: 'update_incident_facts',
              args: {
                summary: 'Suspected SPF officer & bank investigator impersonation scam via WhatsApp',
                incidentCategory: 'scam-fraud',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's3_b1_facts'));

      // Beat 2: Safe at home in Tampines + $4,800 DBS PayNow transfer 10 minutes ago
      const b2 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('scam-fraud-guidance', 2), channel: 'voice' },
      });
      assert.equal(b2.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's3_b2_facts',
              name: 'update_incident_facts',
              args: {
                initialArea: 'Tampines',
                ongoingThreat: 'denied',
                threatDetail: 'Caller is safely at home with no physical threat',
                injuries: 'none',
                injuryDetail: 'Nobody hurt',
                scamBank: 'DBS (PayNow)',
                scamAmount: '$4,800',
                scamTransferTiming: 'About 10 minutes ago',
              },
            },
            {
              id: 's3_b2_feeling',
              name: 'record_caller_feeling',
              args: {
                feeling: 'worried',
                rawFeeling: 'worried',
                quote: "I'm worried because I actually transferred $4,800 via PayNow from my DBS account",
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's3_b2_feeling'));

      // Beat 3: Evidence preserved, no Singpass disclosed, Gemini proposes Routine SPF Guidance
      const b3 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('scam-fraud-guidance', 3), channel: 'voice' },
      });
      assert.equal(b3.status, 201);

      fakeGemini.sendToProxy({
        toolCall: {
          functionCalls: [
            {
              id: 's3_b3_action',
              name: 'propose_police_action',
              args: {
                type: 'routine-guidance',
                summary: 'Non-emergency suspected PayNow scam ($4,800 DBS) — no emergency patrol needed',
                reason: 'Caller safe at home in Tampines with no physical danger or injuries',
              },
            },
          ],
        },
      });
      await fakeGemini.waitForFrame((f) => f.toolResponse?.functionResponses?.some((r) => r.id === 's3_b3_action'));

      const preGuidanceSnap = await opSse.waitForEvent(
        (ev) =>
          ev.event === 'snapshot' &&
          ev.data.incident?.proposedAction?.type === 'routine-guidance',
      );
      assert.equal(preGuidanceSnap.data.incident.fields.scamBank.value, 'DBS (PayNow)');
      assert.equal(preGuidanceSnap.data.incident.fields.scamAmount.value, '$4,800');
      assert.equal(preGuidanceSnap.data.incident.fields.scamTransferTiming.value, 'About 10 minutes ago');
      assert.equal(preGuidanceSnap.data.dispatchActions.length, 0);

      // Operator approves Routine SPF Guidance (No Dispatch)
      const guidanceRes = await apiJson(url, `/api/sessions/${sessionId}/guidance`, {
        method: 'POST',
        token: operatorToken,
        body: {
          guidanceType: 'routine-guidance',
          evidenceKey: preGuidanceSnap.data.dispatchEvidenceKey,
        },
      });
      assert.equal(guidanceRes.status, 201);
      assert.equal(guidanceRes.data.voiceUpdateDelivered, true);
      assert.equal(guidanceRes.data.action.kind, 'guidance');
      assert.equal(guidanceRes.data.action.guidance.dispatched, false);
      assert.equal(guidanceRes.data.action.guidance.unitCount, 0);
      const stepText = JSON.stringify(guidanceRes.data.action.guidance.steps);
      assert.match(stepText, /kill-switch/i);
      assert.match(stepText, /SPF e-Report/i);
      assert.match(stepText, /1799/);
      assert.match(stepText, /ScamShield/i);

      // Gemini Live receives authoritative routine guidance briefing & Caller SSE receives No-Dispatch banner
      const opUpdate = await fakeGemini.waitForFrame((f) => {
        const text = f.clientContent?.turns?.[0]?.parts?.[0]?.text || '';
        return text.includes('[OPERATOR SYSTEM UPDATE') && text.includes('1799');
      });
      assert.match(opUpdate.clientContent.turns[0].parts[0].text, /kill-switch/i);
      assert.match(opUpdate.clientContent.turns[0].parts[0].text, /SPF e-Report/i);
      assert.match(opUpdate.clientContent.turns[0].parts[0].text, /NO emergency police unit/i);

      const callerBanner = await callerSse.waitForEvent(
        (ev) => ev.event === 'snapshot' && ev.data.dispatchStatus?.kind === 'guidance',
      );
      assertCallerSafeSnapshot(callerBanner.data);
      assert.equal(callerBanner.data.dispatchStatus.dispatched, false);
      assert.equal(callerBanner.data.dispatchStatus.unitCount, 0);

      // Beat 4: Caller acknowledgement & closure
      const b4 = await apiJson(url, `/api/sessions/${sessionId}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: callerBeat('scam-fraud-guidance', 4), channel: 'voice' },
      });
      assert.equal(b4.status, 201);
    } finally {
      browserWs.close();
      await opSse.close();
      await callerSse.close();
    }

    // Restart server and verify full Scenario 3 persistence with zero emergency units dispatched
    await app.close();
    app = createAtlasServer({
      port: 0,
      host: '127.0.0.1',
      dbPath,
      geminiWsUrl: fakeGemini.wsUrl,
      mapFetcher: stubFetcher,
    });
    const { url: reloadedUrl } = await app.listen();

    const reloaded = await apiJson(reloadedUrl, `/api/sessions/${sessionId}`, { token: operatorToken });
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.data.scenarioId, 'scam-fraud-guidance');
    assert.equal(reloaded.data.messages.filter((m) => m.role === 'caller').length, 4);
    assert.equal(reloaded.data.routineGuidance?.guidance?.dispatched, false);
    assert.equal(reloaded.data.routineGuidance?.guidance?.unitCount, 0);
    assert.equal(
      reloaded.data.dispatchActions.filter((a) => a.kind !== 'guidance').length,
      0,
      'Zero physical emergency units may be dispatched for Scenario 3',
    );
    assert.equal(reloaded.data.incident.fields.scamBank.value, 'DBS (PayNow)');
    assert.equal(reloaded.data.incident.fields.scamAmount.value, '$4,800');
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

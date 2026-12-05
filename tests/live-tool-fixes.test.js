import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createAtlasServer } from '../server/index.js';
import { applyToolCall, EXTRACTION_TOOL_DECLARATIONS } from '../server/extraction.js';
import { extractPromotableAddressFromUnit, resolveIncidentMap } from '../server/sg-geocoder.js';
import { SPF_INTAKE_SYSTEM_INSTRUCTION } from '../server/gemini-live.js';

function createTempDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-livefix-${label}-`));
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
            reject(new Error(`Timed out waiting for Gemini upstream message. Saw ${messages.length} frames.`));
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

function openBrowserVoiceWs(baseUrl, sessionId, token) {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + `/api/sessions/${sessionId}/voice-ws?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(wsUrl);
  const messages = [];
  const waiters = [];

  ws.on('message', (data) => {
    const parsed = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : String(data));
    messages.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (waiters[i].predicate(parsed)) {
        const [waiter] = waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      }
    }
  });

  const openPromise = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  function waitForMessage(predicate, timeoutMs = 4000) {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === resolve);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for browser message. Saw ${messages.length} messages.`));
      }, timeoutMs);
      waiters.push({ predicate, resolve, timer });
    });
  }

  return {
    ws,
    openPromise,
    messages,
    waitForMessage,
    close() {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    },
  };
}

test('Live Fix 1: Multi-frame toolCall bursts coalesce into ONE single toolResponse frame on empty turnComplete and debounce fallback', async () => {
  const { dir, dbPath } = createTempDbPath('batching');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    geminiWsUrl,
    geminiApiKey: 'test-key-batch',
    toolResponseBatchMs: 120,
  });

  let browser;
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken, callerToken } = created.data;

    browser = openBrowserVoiceWs(url, id, callerToken);
    await browser.openPromise;

    const geminiConn = await fakeGemini.waitForConnection(0);
    const setupMsg = await geminiConn.waitForMessage((m) => Boolean(m.setup));

    // Verify conservative automaticActivityDetection is configured in setup frame
    assert.equal(setupMsg.setup.realtimeInputConfig?.automaticActivityDetection?.disabled, false);
    assert.equal(
      setupMsg.setup.realtimeInputConfig?.automaticActivityDetection?.startOfSpeechSensitivity,
      'START_SENSITIVITY_LOW',
    );
    assert.equal(
      setupMsg.setup.realtimeInputConfig?.automaticActivityDetection?.endOfSpeechSensitivity,
      'END_SENSITIVITY_LOW',
    );
    assert.equal(
      setupMsg.setup.realtimeInputConfig?.automaticActivityDetection?.silenceDurationMs,
      700,
    );

    // Verify record_person_description schema uses single-call items array
    const personDecl = setupMsg.setup.tools[0].functionDeclarations.find(
      (d) => d.name === 'record_person_description',
    );
    assert.ok(personDecl.parameters.properties.items);
    assert.equal(personDecl.parameters.properties.items.type, 'ARRAY');
    assert.deepEqual(personDecl.parameters.required, ['subject', 'items']);

    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    // Burst 1 (mimics real Beat 1): 3 SEPARATE toolCall WS frames spaced ~25ms apart + empty turnComplete
    geminiConn.sendJson({
      serverContent: {
        inputTranscription: {
          text: "Someone is shouting and banging aggressively on my flat door in Toa Payoh. I'm really scared.",
        },
      },
    });
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'b1_call_1',
            name: 'update_incident_facts',
            args: {
              summary: 'Person shouting and banging on flat door',
              incidentCategory: 'active-threat',
              initialArea: 'Toa Payoh',
              ongoingThreat: 'active',
            },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 25));
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'b1_call_2',
            name: 'record_caller_feeling',
            args: { feeling: 'scared', rawFeeling: 'scared', quote: "I'm really scared." },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 25));
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'b1_call_3',
            name: 'propose_police_action',
            args: {
              type: 'urgent-dispatch',
              summary: 'Urgent SPF response for active door threat',
              reason: 'Intruder banging on flat door while caller is inside',
            },
          },
        ],
      },
    });

    // Before empty turnComplete arrives (and before 120ms debounce), ZERO toolResponse frames should be sent!
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length,
      0,
      'Must buffer multi-frame toolCall burst instead of sending per-frame toolResponse',
    );

    // Empty turnComplete immediately flushes ONE single batched toolResponse containing all 3 calls
    geminiConn.sendJson({ serverContent: { turnComplete: true } });
    const batch1 = await geminiConn.waitForMessage((m) => Boolean(m.toolResponse));
    await new Promise((r) => setTimeout(r, 150));

    const toolRespFramesAfterBurst1 = geminiConn.messages.filter((m) => Boolean(m.toolResponse));
    assert.equal(
      toolRespFramesAfterBurst1.length,
      1,
      'Burst of 3 separate toolCall frames MUST produce EXACTLY ONE toolResponse frame',
    );
    assert.deepEqual(
      batch1.toolResponse.functionResponses.map((r) => r.id),
      ['b1_call_1', 'b1_call_2', 'b1_call_3'],
    );

    // Verify propose_police_action response explicitly flags pending_operator_review + dispatched: false
    const proposeResp = batch1.toolResponse.functionResponses[2].response.output;
    assert.equal(proposeResp.ok, true);
    assert.equal(proposeResp.status, 'pending_operator_review');
    assert.equal(proposeResp.dispatched, false);
    assert.match(proposeResp.message, /do NOT tell the caller officers are en route/i);

    // Empty turnComplete must not be forwarded to browser
    assert.equal(browser.messages.some((m) => m.type === 'turn_complete'), false);

    // Burst 2 (no empty turnComplete): 2 separate toolCall frames flush as ONE frame via debounce fallback
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'b2_call_1',
            name: 'record_person_description',
            args: {
              subject: 'other',
              items: [
                { slot: 'headwear', garment: 'cap', color: 'red' },
                { slot: 'outerwear', garment: 'hoodie', color: 'navy' },
                { slot: 'bottom', garment: 'trousers', color: 'tan' },
              ],
            },
          },
        ],
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'b2_call_2',
            name: 'update_incident_facts',
            args: { additionalDetail: 'Suspect still pounding on door' },
          },
        ],
      },
    });

    const batch2 = await geminiConn.waitForMessage((m) =>
      m.toolResponse?.functionResponses?.some((r) => r.id === 'b2_call_2'),
    );
    assert.equal(geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length, 2);
    assert.deepEqual(
      batch2.toolResponse.functionResponses.map((r) => r.id),
      ['b2_call_1', 'b2_call_2'],
    );

    // Verify all 3 suspect garments were recorded by the single record_person_description items call
    const snap = (await apiJson(url, `/api/sessions/${id}`, { token: operatorToken })).data;
    assert.equal(snap.incident.descriptions.other.headwear.label, 'red cap');
    assert.equal(snap.incident.descriptions.other.outerwear.label, 'navy hoodie');
    assert.equal(snap.incident.descriptions.other.bottom.label, 'tan trousers');

    // Burst 3: toolCallCancellation removes already-buffered responses before flush
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [{ id: 'b3_cancel_1', name: 'update_incident_facts', args: { additionalDetail: 'temp' } }],
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    geminiConn.sendJson({
      toolCallCancellation: { ids: ['b3_cancel_1'] },
    });
    geminiConn.sendJson({ serverContent: { turnComplete: true } });
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(
      geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length,
      2,
      'Cancelled buffered toolCall must never be flushed in a toolResponse frame',
    );
  } finally {
    browser?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('Live Fix 2: unitOrLandmark block/street promotion pins Blk 183 + Toa Payoh NPC cleanly without false positives', async () => {
  const { dir, dbPath } = createTempDbPath('loc-promote');
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    mapFetcher: async () => {
      throw new Error('Curated SG addresses should resolve locally without Nominatim');
    },
  });

  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken } = created.data;

    // 1. Unit-level checks on extractPromotableAddressFromUnit
    assert.deepEqual(extractPromotableAddressFromUnit('Block 183 Toa Payoh Central, Lift Lobby B'), {
      address: 'Block 183 Toa Payoh Central',
      unit: 'Lift Lobby B',
      hasExplicitStreetOrBlock: true,
      isCuratedLandmark: true,
    });
    assert.deepEqual(extractPromotableAddressFromUnit('200 Victoria Street, #02-11'), {
      address: '200 Victoria Street',
      unit: '#02-11',
      hasExplicitStreetOrBlock: true,
      isCuratedLandmark: true,
    });
    assert.deepEqual(extractPromotableAddressFromUnit('Block 183 Toa Payoh Central #08-142'), {
      address: 'Block 183 Toa Payoh Central',
      unit: '#08-142',
      hasExplicitStreetOrBlock: true,
      isCuratedLandmark: true,
    });

    // Negative cases MUST return null (no false promotions, including generic road/directional words)
    for (const nonPromotable of [
      'Lift Lobby B',
      '#08-142',
      'Void Deck',
      'Level 3 carpark',
      'Toa Payoh',
      'Blk 183',
      'maybe Block 183 Toa Payoh Central',
      'Block 183 or 185 Toa Payoh Central',
      'back lane',
      'close to lift',
      'central corridor',
      'service road',
      'way out',
      'turn left at lift',
      'meeting place',
      'side road',
      'void deck ring',
    ]) {
      assert.equal(
        extractPromotableAddressFromUnit(nonPromotable),
        null,
        `Must NOT promote "${nonPromotable}"`,
      );
    }

    // Unnumbered named roads / curated landmarks have hasExplicitStreetOrBlock=false so they never clobber a pinned address
    assert.deepEqual(extractPromotableAddressFromUnit('North Bridge Road, Level 2'), {
      address: 'North Bridge Road',
      unit: 'Level 2',
      hasExplicitStreetOrBlock: false,
      isCuratedLandmark: false,
    });
    assert.deepEqual(extractPromotableAddressFromUnit('Bugis Junction, Level 2'), {
      address: 'Bugis Junction',
      unit: 'Level 2',
      hasExplicitStreetOrBlock: false,
      isCuratedLandmark: true,
    });

    // 2. End-to-end extraction resilience: Beat 1 sets initialArea='Toa Payoh', Beat 2 puts full address in unitOrLandmark
    const beat1 = applyToolCall(null, 'update_incident_facts', {
      summary: 'Person banging aggressively on flat door',
      incidentCategory: 'active-threat',
      initialArea: 'Toa Payoh',
      ongoingThreat: 'active',
    });
    assert.equal(beat1.ok, true);
    assert.equal(beat1.incident.fields.location, undefined);

    const beat2 = applyToolCall(beat1.incident, 'update_incident_facts', {
      unitOrLandmark: 'Block 183 Toa Payoh Central, Lift Lobby B',
      injuries: 'none',
    });
    assert.equal(beat2.ok, true);
    assert.equal(beat2.incident.fields.location.value, 'Block 183 Toa Payoh Central');
    assert.equal(beat2.incident.fields.unit.value, 'Lift Lobby B');
    assert.equal(beat2.incident.locationNeedsReview, false);

    const resolvedBeat2 = await resolveIncidentMap(beat2.incident);
    assert.equal(resolvedBeat2.status, 'clarified');
    assert.equal(resolvedBeat2.incident.id, 'blk-183-toa-payoh-central');
    assert.equal(resolvedBeat2.incident.unit, 'Lift Lobby B');
    assert.equal(resolvedBeat2.stations[0].id, 'toa-payoh-npc');
    assert.equal(resolvedBeat2.stations[0].name, 'Toa Payoh NPC');

    // Follow-up generic or unnumbered unitOrLandmark phrases MUST NEVER overwrite pinned Blk 183
    for (const followUpUnit of ['back lane', 'close to lift', 'service road', 'North Bridge Road']) {
      const followUp = applyToolCall(beat2.incident, 'update_incident_facts', {
        unitOrLandmark: followUpUnit,
      });
      assert.equal(followUp.ok, true);
      assert.equal(
        followUp.incident.fields.location.value,
        'Block 183 Toa Payoh Central',
        `Follow-up unitOrLandmark "${followUpUnit}" must NOT overwrite clarified Blk 183 location`,
      );
      assert.equal(followUp.incident.fields.unit.value, followUpUnit);
    }

    // Beat 4 correction via unitOrLandmark also shifts location to Blk 185 cleanly
    const beat4 = applyToolCall(beat2.incident, 'update_incident_facts', {
      unitOrLandmark: 'Block 185 Toa Payoh Central, Lift Lobby B',
    });
    assert.equal(beat4.ok, true);
    assert.equal(beat4.incident.fields.location.value, 'Block 185 Toa Payoh Central');
    assert.equal(beat4.incident.fields.unit.value, 'Lift Lobby B');
    const resolvedBeat4 = await resolveIncidentMap(beat4.incident);
    assert.equal(resolvedBeat4.incident.id, 'blk-185-toa-payoh-central');
    assert.equal(resolvedBeat4.stations[0].id, 'toa-payoh-npc');

    // 3. Direct geocoder resilience when PATCH /incident stores full address in unit with area='Toa Payoh' & location=null
    const patchRes = await apiJson(url, `/api/sessions/${id}/incident`, {
      method: 'PATCH',
      token: operatorToken,
      body: {
        fields: {
          area: { value: 'Toa Payoh' },
          unit: { value: 'Block 183 Toa Payoh Central, Lift Lobby B' },
        },
      },
    });
    assert.equal(patchRes.status, 200);

    const mapRes = await apiJson(url, `/api/sessions/${id}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(mapRes.status, 200);
    assert.equal(mapRes.data.status, 'clarified');
    assert.equal(mapRes.data.incident.id, 'blk-183-toa-payoh-central');
    assert.equal(mapRes.data.incident.unit, 'Lift Lobby B');
    assert.equal(mapRes.data.stations[0].id, 'toa-payoh-npc');
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Live Fix 3: propose_police_action returns pending_operator_review with dispatched:false and system prompt blocks premature claims', () => {
  const res = applyToolCall(null, 'propose_police_action', {
    type: 'urgent-dispatch',
    summary: 'Urgent SPF response requested',
    reason: 'Active intruder attempting forced entry',
  });
  assert.equal(res.ok, true);
  assert.equal(res.toolResponse.ok, true);
  assert.equal(res.toolResponse.status, 'pending_operator_review');
  assert.equal(res.toolResponse.dispatched, false);
  assert.match(res.toolResponse.message, /human operator review only/i);
  assert.match(res.toolResponse.message, /do NOT tell the caller officers are en route/i);

  assert.match(SPF_INTAKE_SYSTEM_INSTRUCTION, /dispatched: false/i);
  assert.match(SPF_INTAKE_SYSTEM_INSTRUCTION, /en route/i);
  assert.match(SPF_INTAKE_SYSTEM_INSTRUCTION, /\[OPERATOR SYSTEM UPDATE\]/);

  const updateDecl = EXTRACTION_TOOL_DECLARATIONS.find((d) => d.name === 'update_incident_facts');
  assert.match(updateDecl.parameters.properties.incidentLocation.description, /MUST contain any block number/i);
  assert.match(updateDecl.parameters.properties.unitOrLandmark.description, /Do NOT put block numbers or street addresses/i);
});

test('Live Fix 4: In-flight cancellation after empty turnComplete does not poison next burst, and close() cancels pending debounce cleanly', async () => {
  const { dir, dbPath } = createTempDbPath('cancel-and-close');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();

  let releaseFirstCall;
  let firstCallStartedResolve;
  const firstCallStarted = new Promise((resolve) => {
    firstCallStartedResolve = resolve;
  });

  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    geminiWsUrl,
    geminiApiKey: 'test-key-cancel-close',
    toolResponseBatchMs: 140,
    onGeminiToolCall: async ({ callId }) => {
      if (callId === 'inflight_cancel_1') {
        firstCallStartedResolve();
        await new Promise((resolve) => {
          releaseFirstCall = resolve;
        });
      }
      return { output: { ok: true, callId } };
    },
  });

  let browser;
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, callerToken } = created.data;

    browser = openBrowserVoiceWs(url, id, callerToken);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    // 1. Start an async toolCall, receive empty turnComplete while in-flight, then cancel it while still in-flight
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [{ id: 'inflight_cancel_1', name: 'update_incident_facts', args: {} }],
      },
    });
    await firstCallStarted;
    geminiConn.sendJson({ serverContent: { turnComplete: true } });
    await new Promise((r) => setTimeout(r, 15));
    geminiConn.sendJson({ toolCallCancellation: { ids: ['inflight_cancel_1'] } });
    await new Promise((r) => setTimeout(r, 15));
    releaseFirstCall();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(
      geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length,
      0,
      'Cancelled in-flight tool call must send zero toolResponse frames',
    );

    // 2. Next turn emits a 2-frame burst spaced 30ms apart -> MUST still coalesce into ONE frame (no stale flushToolResponsesOnIdle!)
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [{ id: 'next_burst_1', name: 'update_incident_facts', args: {} }],
      },
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(
      geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length,
      0,
      'Frame 1 of next burst must NOT flush prematurely due to stale flushToolResponsesOnIdle',
    );
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [{ id: 'next_burst_2', name: 'record_caller_feeling', args: {} }],
      },
    });
    geminiConn.sendJson({ serverContent: { turnComplete: true } });

    const nextBatch = await geminiConn.waitForMessage((m) => Boolean(m.toolResponse));
    assert.equal(geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length, 1);
    assert.deepEqual(
      nextBatch.toolResponse.functionResponses.map((r) => r.id),
      ['next_burst_1', 'next_burst_2'],
    );

    // 3. Trigger a toolCall whose debounce timer is pending, then close session before debounce fires -> zero extra toolResponse sent
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [{ id: 'pending_before_close', name: 'update_incident_facts', args: {} }],
      },
    });
    await new Promise((r) => setTimeout(r, 25));
    app.voiceProxy.closeSession(id, { hungUp: false, reason: 'test_close_during_debounce' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(
      geminiConn.messages.filter((m) => Boolean(m.toolResponse)).length,
      1,
      'Closing session while debounce timer is pending must cancel timer and never send after close',
    );
  } finally {
    browser?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

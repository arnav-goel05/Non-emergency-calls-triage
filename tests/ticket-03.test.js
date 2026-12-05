import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createAtlasServer } from '../server/index.js';
import {
  compareVoiceLevels,
  createVoiceLevelMeter,
  hasSpokenWords,
  measureSpeech,
} from '../public/voice-level.js';

function createTempDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-t03-${label}-`));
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
                // Keep raw string.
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

  function close() {
    closed = true;
    controller.abort();
  }

  return { readyPromise, events, waitForEvent, close };
}

function createFakeGeminiServer() {
  const server = http.createServer();
  const wss = new WebSocketServer({ server });
  const connections = [];
  const connWaiters = [];

  wss.on('connection', (ws, req) => {
    const messages = [];
    const msgWaiters = [];

    const conn = {
      ws,
      req,
      messages,
      sendJson(payload, { binary = true } = {}) {
        const raw = JSON.stringify(payload);
        if (binary) {
          ws.send(Buffer.from(raw, 'utf8'), { binary: true });
        } else {
          ws.send(raw);
        }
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

    ws.on('message', (data) => {
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return;
      }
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

  async function listen() {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    return `ws://127.0.0.1:${addr.port}/ws/fake-gemini`;
  }

  async function close() {
    for (const c of connections) {
      try {
        c.ws.close();
      } catch {
        // Ignore.
      }
    }
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  }

  return { connections, waitForConnection, listen, close };
}

function openBrowserVoiceWs(baseUrl, sessionId, token) {
  const wsUrl = baseUrl.replace(/^http/, 'ws') + `/api/sessions/${sessionId}/voice-ws?token=${encodeURIComponent(token)}`;
  const ws = new WebSocket(wsUrl);
  const messages = [];
  const waiters = [];

  ws.on('message', (data) => {
    const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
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
        reject(new Error(`Timed out waiting for browser WS message. Saw ${messages.length} messages.`));
      }, timeoutMs);
      waiters.push({ predicate, resolve, timer });
    });
  }

  function sendJson(payload) {
    ws.send(JSON.stringify(payload));
  }

  async function close() {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }

  return { ws, openPromise, messages, waitForMessage, sendJson, close };
}

test('T03-1: Gemini 4 Live setup includes all 4 SPF extraction tool declarations and static extraction UI modules serve cleanly', async () => {
  const { dir, dbPath } = createTempDbPath('setup');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    geminiWsUrl,
    geminiApiKey: 'test-key-t03',
  });

  let browser;
  try {
    const { url } = await app.listen(0, '127.0.0.1');

    // Verify all 4 brand-new frontend modules serve cleanly with JS MIME type
    for (const asset of ['/incident.js', '/person-description.js', '/distress.js', '/voice-level.js']) {
      const res = await fetch(`${url}${asset}`);
      assert.equal(res.status, 200, `${asset} should serve 200`);
      assert.match(res.headers.get('content-type') || '', /javascript/);
    }

    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    assert.equal(created.status, 201);
    const { id, callerToken } = created.data;

    browser = openBrowserVoiceWs(url, id, callerToken);
    await browser.openPromise;

    const geminiConn = await fakeGemini.waitForConnection(0);
    const setupMsg = await geminiConn.waitForMessage((m) => Boolean(m.setup));

    // Verify 4 structured SPF function declarations in Gemini 4 Live setup frame
    assert.ok(Array.isArray(setupMsg.setup.tools) && setupMsg.setup.tools.length === 1);
    const decls = setupMsg.setup.tools[0].functionDeclarations;
    assert.ok(Array.isArray(decls) && decls.length === 4);
    assert.deepEqual(
      decls.map((d) => d.name),
      [
        'update_incident_facts',
        'record_person_description',
        'record_caller_feeling',
        'propose_police_action',
      ],
    );

    // Verify propose_police_action is strictly SPF police-only
    const proposeDecl = decls.find((d) => d.name === 'propose_police_action');
    assert.deepEqual(proposeDecl.parameters.properties.type.enum, [
      'urgent-dispatch',
      'priority-patrol',
      'routine-guidance',
    ]);

    // Verify system instruction instructs tool calling AND keeps human-only dispatch authority rule
    const sysText = setupMsg.setup.systemInstruction.parts[0].text;
    assert.match(sysText, /update_incident_facts/);
    assert.match(sysText, /record_person_description/);
    assert.match(sysText, /record_caller_feeling/);
    assert.match(sysText, /propose_police_action/);
    assert.match(sysText, /\[OPERATOR SYSTEM UPDATE\]/);
  } finally {
    await browser?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T03-2: Mid-call Gemini tool calls extract incident facts, location history, separate other/caller clothing, stated feeling, and SPF action proposal with source-turn attribution and Caller SSE isolation', async () => {
  const { dir, dbPath } = createTempDbPath('extraction');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    geminiWsUrl,
    geminiApiKey: 'test-key-t03',
  });

  let opStream;
  let callerStream;
  let browser;
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    assert.equal(created.status, 201);
    const { id, operatorToken, callerToken } = created.data;

    opStream = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    callerStream = openSseClient(`${url}/api/sessions/${id}/events?token=${callerToken}`);
    await Promise.all([opStream.readyPromise, callerStream.readyPromise]);

    browser = openBrowserVoiceWs(url, id, callerToken);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    // Turn 1: Caller speaks uncertain location + active threat -> Gemini calls update_incident_facts
    geminiConn.sendJson({
      serverContent: {
        inputTranscription: {
          text: 'Someone is shouting and banging on my door near Toa Payoh, not sure the block number.',
        },
      },
    });
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_01',
            name: 'update_incident_facts',
            args: {
              summary: 'Man shouting and banging on flat door',
              incidentCategory: 'active-threat',
              initialArea: 'Toa Payoh',
              incidentLocation: 'Near Toa Payoh Central',
              locationUncertain: true,
              ongoingThreat: 'active',
              threatDetail: 'Banging loudly on front door',
              injuries: 'none',
              injuryDetail: 'Caller uninjured inside flat',
              evidenceQuote: 'banging on my door near Toa Payoh',
            },
          },
        ],
      },
    });

    const resp1 = await geminiConn.waitForMessage(
      (m) => m.toolResponse?.functionResponses?.[0]?.id === 'fc_01',
    );
    assert.equal(resp1.toolResponse.functionResponses[0].response.output.ok, true);

    const snap1 = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.incident?.fields?.location?.value === 'Near Toa Payoh Central',
    );
    const turn1Msg = snap1.data.messages.find((m) => m.role === 'caller');
    assert.ok(turn1Msg, 'Caller Turn 1 must be persisted BEFORE tool attribution');
    assert.equal(snap1.data.incident.locationNeedsReview, true);
    assert.equal(snap1.data.incident.review, 'immediate-threat');
    assert.equal(snap1.data.incident.fields.location.uncertain, true);
    assert.equal(snap1.data.incident.fields.location.source.messageId, turn1Msg.id);
    assert.equal(snap1.data.incident.fields.threat.kind, 'active');
    assert.equal(snap1.data.incident.fields.injuries.kind, 'none');
    assert.equal(snap1.data.incident.changes.length, 1);
    assert.equal(snap1.data.incident.changes[0].from, null);
    assert.equal(snap1.data.incident.changes[0].to, 'Near Toa Payoh Central');

    // Turn 2: Caller clarifies exact block, separate caller whereabouts, suspect on scene, and suspect clothing
    geminiConn.sendJson({
      serverContent: {
        inputTranscription: {
          text: 'Actually it is Blk 183 Toa Payoh Central #08-142. I am calling from my neighbour flat at Blk 184. He is still outside wearing a red hoodie and black cap.',
        },
      },
    });
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_02',
            name: 'update_incident_facts',
            args: {
              incidentLocation: 'Blk 183 Toa Payoh Central',
              unitOrLandmark: '#08-142',
              callerLocation: 'Blk 184 Toa Payoh Central',
              locationUncertain: false,
              suspectOnScene: 'yes',
              weaponMentioned: 'None reported',
            },
          },
          {
            id: 'fc_03',
            name: 'record_person_description',
            args: {
              subject: 'other',
              slot: 'outerwear',
              garment: 'hoodie',
              color: 'red',
            },
          },
          {
            id: 'fc_04',
            name: 'record_person_description',
            args: {
              subject: 'other',
              slot: 'headwear',
              garment: 'cap',
              color: 'black',
            },
          },
        ],
      },
    });

    const resp2 = await geminiConn.waitForMessage(
      (m) => m.toolResponse?.functionResponses?.some((r) => r.id === 'fc_04'),
    );
    assert.equal(resp2.toolResponse.functionResponses.length, 3);
    assert.ok(resp2.toolResponse.functionResponses.every((r) => r.response.output.ok === true));

    const snap2 = await opStream.waitForEvent(
      (e) =>
        e.event === 'snapshot' &&
        e.data?.incident?.descriptions?.other?.headwear?.garment === 'cap' &&
        e.data?.incident?.fields?.location?.value === 'Blk 183 Toa Payoh Central',
    );
    const callerMsgs2 = snap2.data.messages.filter((m) => m.role === 'caller');
    assert.equal(callerMsgs2.length, 2);
    const turn2Msg = callerMsgs2[1];

    assert.equal(snap2.data.incident.locationNeedsReview, false);
    assert.equal(snap2.data.incident.fields.location.source.messageId, turn2Msg.id);
    assert.equal(snap2.data.incident.fields.unit.value, '#08-142');
    assert.equal(snap2.data.incident.fields.callerLocation.value, 'Blk 184 Toa Payoh Central');
    assert.equal(snap2.data.incident.fields.suspectOnScene.kind, 'yes');
    assert.equal(snap2.data.incident.fields.weapon.value, 'None reported');
    assert.equal(snap2.data.incident.changes.length, 2);
    assert.equal(snap2.data.incident.changes[1].from, 'Near Toa Payoh Central');
    assert.equal(snap2.data.incident.changes[1].to, 'Blk 183 Toa Payoh Central');
    assert.equal(snap2.data.incident.descriptions.other.outerwear.colorHex, '#9e4148');
    assert.equal(snap2.data.incident.descriptions.other.headwear.colorHex, '#34353b');
    assert.equal(snap2.data.incident.descriptions.other.outerwear.source.messageId, turn2Msg.id);
    assert.deepEqual(snap2.data.incident.descriptions.caller, {}, 'Caller clothing must stay empty until caller clothing is described');

    // Turn 3: Caller describes their own clothing + explicitly states feeling + Gemini proposes SPF action
    geminiConn.sendJson({
      serverContent: {
        inputTranscription: {
          text: 'I am wearing a white t-shirt and navy jeans. Honestly I am really scared right now.',
        },
      },
    });
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_05',
            name: 'record_person_description',
            args: { subject: 'caller', slot: 'top', garment: 't-shirt', color: 'white' },
          },
          {
            id: 'fc_06',
            name: 'record_person_description',
            args: { subject: 'caller', slot: 'bottom', garment: 'jeans', color: 'navy' },
          },
          {
            id: 'fc_07',
            name: 'record_caller_feeling',
            args: {
              feeling: 'scared',
              rawFeeling: 'scared',
              quote: 'Honestly I am really scared right now.',
            },
          },
          {
            id: 'fc_08',
            name: 'propose_police_action',
            args: {
              type: 'urgent-dispatch',
              summary: 'Urgent SPF response to Blk 183 Toa Payoh Central',
              reason: 'Active intruder banging on flat door with suspect still on scene',
            },
          },
        ],
      },
    });

    await geminiConn.waitForMessage((m) => m.toolResponse?.functionResponses?.some((r) => r.id === 'fc_08'));

    const snap3 = await opStream.waitForEvent(
      (e) =>
        e.event === 'snapshot' &&
        e.data?.incident?.proposedAction?.type === 'urgent-dispatch' &&
        e.data?.distress?.stated?.feeling === 'worried',
    );
    const turn3Msg = snap3.data.messages.filter((m) => m.role === 'caller')[2];
    assert.ok(turn3Msg);

    // Separate caller vs other descriptions
    assert.equal(snap3.data.incident.descriptions.caller.top.garment, 't-shirt');
    assert.equal(snap3.data.incident.descriptions.caller.top.colorHex, '#ffffff');
    assert.equal(snap3.data.incident.descriptions.caller.bottom.colorHex, '#375475');
    assert.equal(snap3.data.incident.descriptions.other.outerwear.garment, 'hoodie');
    assert.equal(snap3.data.incident.descriptions.other.top, undefined);

    // Stated feeling strictly separate from tentative acoustic observation
    assert.equal(snap3.data.distress.stated.feeling, 'worried');
    assert.equal(snap3.data.distress.stated.portrait, 'worried');
    assert.equal(snap3.data.distress.stated.quote, 'Honestly I am really scared right now.');
    assert.equal(snap3.data.distress.stated.turnId, turn3Msg.id);
    assert.equal(snap3.data.distress.stated.source.messageId, turn3Msg.id);
    assert.equal(snap3.data.distress.observation, null, 'Stated feeling must NEVER create an acoustic cue');

    // Proposed police action NEVER mutates approved dispatch state
    assert.equal(snap3.data.incident.proposedAction.status, 'proposed');
    assert.equal(snap3.data.incident.proposedAction.requiresOperatorApproval, true);
    assert.equal(snap3.data.incident.proposedAction.source.messageId, turn3Msg.id);
    assert.deepEqual(snap3.data.dispatchActions, [], 'Tool call must NEVER auto-dispatch units');
    assert.equal(snap3.data.dispatchStatus, null);

    // Strict Caller SSE isolation: caller must NEVER see operator incident facts, distress, or transcripts
    for (const evt of callerStream.events) {
      assert.equal(evt.event, 'snapshot');
      assert.equal(evt.data.role, 'caller');
      assert.equal(evt.data.incident, undefined);
      assert.equal(evt.data.distress, undefined);
      assert.equal(evt.data.messages, undefined);
      assert.equal(evt.data.proposedAction, undefined);
    }
  } finally {
    opStream?.close();
    callerStream?.close();
    await browser?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T03-3: Malformed tool calls and non-police actions are rejected without corrupting state, and scam nitty-gritties extract cleanly', async () => {
  const { dir, dbPath } = createTempDbPath('malformed');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    geminiWsUrl,
    geminiApiKey: 'test-key-t03',
  });

  let browser;
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken, callerToken } = created.data;

    browser = openBrowserVoiceWs(url, id, callerToken);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    // First record valid scam facts so we can confirm malformed calls never corrupt existing state
    geminiConn.sendJson({
      serverContent: {
        inputTranscription: {
          text: 'I just transferred S$4,800 via DBS PayNow 10 minutes ago to a caller claiming to be from MAS. No one is here, I am safe at home.',
        },
      },
    });
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_scam_valid',
            name: 'update_incident_facts',
            args: {
              summary: 'Suspected MAS impersonation bank scam',
              incidentCategory: 'scam-fraud',
              ongoingThreat: 'denied',
              injuries: 'none',
              scamBank: 'DBS PayNow',
              scamTransferTiming: '10 minutes ago',
              scamAmount: 'S$4,800',
            },
          },
          {
            id: 'fc_scam_action',
            name: 'propose_police_action',
            args: {
              type: 'routine-guidance',
              summary: 'Routine SPF scam guidance (no dispatch)',
              reason: 'Recent bank scam transfer with no physical danger',
              guidanceSteps: ['Trigger DBS kill-switch', 'File SPF e-Report', 'Call 1799 ScamShield'],
            },
          },
        ],
      },
    });
    await geminiConn.waitForMessage((m) => m.toolResponse?.functionResponses?.some((r) => r.id === 'fc_scam_action'));

    // Now send a batch of malformed / disallowed tool calls
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          { id: 'bad_1', name: 'update_incident_facts', args: {} },
          { id: 'bad_2', name: 'update_incident_facts', args: { ongoingThreat: 'nuclear' } },
          { id: 'bad_3', name: 'record_person_description', args: { subject: 'other', slot: 'wings', garment: 'cloak' } },
          {
            id: 'bad_4',
            name: 'record_person_description',
            args: { subject: 'other', slot: 'top', garment: 'shirt', color: 'red; background:url(evil)' },
          },
          { id: 'bad_5', name: 'record_caller_feeling', args: { feeling: 'worried', quote: '   ' } },
          {
            id: 'bad_6',
            name: 'propose_police_action',
            args: { type: 'ambulance', summary: 'Dispatch SCDF ambulance', reason: 'Non-police agency' },
          },
          { id: 'bad_7', name: 'auto_dispatch_officers', args: { stationId: 'toa-payoh-npc' } },
        ],
      },
    });

    const badResp = await geminiConn.waitForMessage(
      (m) => m.toolResponse?.functionResponses?.some((r) => r.id === 'bad_7'),
    );
    const list = badResp.toolResponse.functionResponses;
    assert.equal(list.length, 7);
    for (const item of list) {
      assert.equal(item.response.output.ok, false, `${item.id} (${item.name}) must fail validation`);
      assert.equal(typeof item.response.output.error, 'string');
    }

    // Confirm valid scam state survived untouched
    const snap = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
    assert.equal(snap.status, 200);
    assert.equal(snap.data.incident.fields.scamBank.value, 'DBS PayNow');
    assert.equal(snap.data.incident.fields.scamTransferTiming.value, '10 minutes ago');
    assert.equal(snap.data.incident.fields.scamAmount.value, 'S$4,800');
    assert.equal(snap.data.incident.fields.threat.kind, 'denied');
    assert.equal(snap.data.incident.proposedAction.type, 'routine-guidance');
    assert.equal(snap.data.incident.proposedAction.guidanceSteps.length, 3);
    assert.deepEqual(snap.data.incident.descriptions.other, {});
    assert.equal(snap.data.distress.stated, null);
    assert.deepEqual(snap.data.dispatchActions, []);

    // Confirm diagnostics recorded both valid and failed tool calls
    const diag = await apiJson(url, `/api/sessions/${id}/diagnostics?limit=100`, { token: operatorToken });
    assert.equal(diag.status, 200);
    const toolEvents = diag.data.events.filter((e) => e.event === 'tool.call');
    assert.ok(toolEvents.some((e) => e.payload.ok === true && e.payload.toolName === 'update_incident_facts'));
    assert.ok(toolEvents.some((e) => e.payload.ok === true && e.payload.toolName === 'propose_police_action'));
    assert.equal(toolEvents.filter((e) => e.payload.ok === false).length, 7);
  } finally {
    await browser?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T03-4: Acoustic quiet-voice cue (/voice-cue and WS voice_cue) stays strictly separate from stated feeling, enforces caller auth, and voice-level meter avoids silence false positives', async () => {
  const { dir, dbPath } = createTempDbPath('acoustic');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    geminiWsUrl,
    geminiApiKey: 'test-key-t03',
  });

  let opStream;
  let browser;
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const createdA = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const createdB = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const { id, operatorToken, callerToken } = createdA.data;

    opStream = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    await opStream.readyPromise;

    // Auth enforcement on POST /api/sessions/:id/voice-cue
    const noAuth = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
      method: 'POST',
      body: { voiceCue: 'quieter', voiceLevelDropDb: 12 },
    });
    assert.equal(noAuth.status, 401);

    const opAuth = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
      method: 'POST',
      token: operatorToken,
      body: { voiceCue: 'quieter', voiceLevelDropDb: 12 },
    });
    assert.equal(opAuth.status, 403);

    const crossAuth = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
      method: 'POST',
      token: createdB.data.callerToken,
      body: { voiceCue: 'quieter', voiceLevelDropDb: 12 },
    });
    assert.equal(crossAuth.status, 403);

    // Validation enforcement
    const badCue = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
      method: 'POST',
      token: callerToken,
      body: { voiceCue: 'louder', voiceLevelDropDb: 12 },
    });
    assert.equal(badCue.status, 400);

    const badDrop = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
      method: 'POST',
      token: callerToken,
      body: { voiceCue: 'quieter', voiceLevelDropDb: 1 },
    });
    assert.equal(badDrop.status, 400);

    // Record a caller turn first so sourceTurnId links cleanly
    const msgRes = await apiJson(url, `/api/sessions/${id}/messages`, {
      method: 'POST',
      token: callerToken,
      body: { text: 'Please hurry he is right outside my flat door now', channel: 'voice' },
    });
    assert.equal(msgRes.status, 201);
    const callerMsgId = msgRes.data.message.id;

    // Post valid acoustic cue via HTTP
    const cueRes = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
      method: 'POST',
      token: callerToken,
      body: { voiceCue: 'quieter', voiceLevelDropDb: 13.4, messageId: callerMsgId },
    });
    assert.equal(cueRes.status, 201);
    assert.equal(cueRes.data.ok, true);
    assert.equal(cueRes.data.voiceCue, 'quieter');
    assert.equal(cueRes.data.voiceLevelDropDb, 13);
    assert.equal(cueRes.data.sourceTurnId, callerMsgId);
    assert.equal(cueRes.data.incident, undefined, 'Caller /voice-cue response must never leak operator incident state');

    const opCueSnap = await opStream.waitForEvent(
      (e) => e.event === 'snapshot' && e.data?.distress?.observation?.dropDb === 13,
    );
    assert.equal(opCueSnap.data.distress.observation.voiceCue, 'quieter');
    assert.equal(opCueSnap.data.distress.observation.turnId, callerMsgId);
    assert.equal(opCueSnap.data.distress.stated, null, 'Acoustic cue must NEVER fabricate a stated feeling');

    // Now test WS voice_cue frame alongside an existing stated feeling
    browser = openBrowserVoiceWs(url, id, callerToken);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'fc_feel',
            name: 'record_caller_feeling',
            args: { feeling: 'overwhelmed', quote: 'I am panicking I cannot think straight' },
          },
        ],
      },
    });
    await geminiConn.waitForMessage((m) => m.toolResponse?.functionResponses?.[0]?.id === 'fc_feel');

    browser.sendJson({ type: 'voice_cue', voiceCue: 'quieter', voiceLevelDropDb: 11, messageId: callerMsgId });
    const ack = await browser.waitForMessage((m) => m.type === 'voice_cue_ack');
    assert.equal(ack.ok, true);
    assert.equal(ack.voiceLevelDropDb, 11);

    const bothSnap = await opStream.waitForEvent(
      (e) =>
        e.event === 'snapshot' &&
        e.data?.distress?.stated?.feeling === 'overwhelmed' &&
        e.data?.distress?.observation?.dropDb === 11,
    );
    assert.equal(bothSnap.data.distress.stated.quote, 'I am panicking I cannot think straight');
    assert.equal(bothSnap.data.distress.observation.voiceCue, 'quieter');

    // Pure acoustic signal-processing verification on public/voice-level.js
    assert.equal(hasSpokenWords('hello there friend'), true);
    assert.equal(hasSpokenWords('[inaudible] ok'), false);

    const emitted = [];
    const meter = createVoiceLevelMeter({ onCue: (c) => emitted.push(c) });
    for (let t = 0; t < 500; t += 40) meter.observeRms(0.0003, { at: t });
    let idx = 0;
    for (let t = 500; t <= 1600; t += 40, idx += 1) {
      meter.observeRms([0.08, 0.16, 0.30][idx % 3], { at: t });
    }
    assert.equal(meter.completeInterval(500, 1600, 'Someone is banging on my door', false, 'm1'), undefined);
    for (let t = 1640; t < 2200; t += 40) meter.observeRms(0.0003, { at: t });
    idx = 0;
    for (let t = 2200; t <= 3300; t += 40, idx += 1) {
      meter.observeRms([0.016, 0.032, 0.060][idx % 3], { at: t });
    }
    const drop = meter.completeInterval(2200, 3300, 'He is right outside the flat', false, 'm2');
    assert.ok(drop >= 10 && drop <= 18, `Expected sustained drop ~14 dB, got ${drop}`);
    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].voiceCue, 'quieter');

    // Pure silence & steady tone must NOT trigger false cues
    for (let t = 3340; t < 5000; t += 40) meter.observeRms(0.00025, { at: t });
    assert.equal(meter.completeInterval(3800, 4900, 'silence should not trigger', false, 'm3'), undefined);
    assert.equal(measureSpeech([], 0, 1000), undefined);
    assert.equal(compareVoiceLevels({ dB: -20, noiseFloor: -65, at: 1000 }, { dB: -23, noiseFloor: -65, at: 4000 }), undefined);
    meter.close();
  } finally {
    opStream?.close();
    await browser?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('T03-5: Extracted facts, descriptions, stated feeling, acoustic cue, location history, proposed action, and diagnostics persist across server restart', async () => {
  const { dir, dbPath } = createTempDbPath('reload');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();

  let id;
  let operatorToken;
  let callerToken;
  let turnId;

  // Phase 1: Run server, ingest live tool calls + acoustic cue, then shut down
  {
    const app1 = createAtlasServer({
      dbPath,
      port: 0,
      host: '127.0.0.1',
      logJson: false,
      geminiWsUrl,
      geminiApiKey: 'test-key-t03',
    });
    let browser;
    try {
      const { url } = await app1.listen(0, '127.0.0.1');
      const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
      ({ id, operatorToken, callerToken } = created.data);

      browser = openBrowserVoiceWs(url, id, callerToken);
      await browser.openPromise;
      const geminiConn = await fakeGemini.waitForConnection(0);
      await geminiConn.waitForMessage((m) => Boolean(m.setup));
      geminiConn.sendJson({ setupComplete: {} });
      await browser.waitForMessage((m) => m.type === 'ready');

      geminiConn.sendJson({
        serverContent: {
          inputTranscription: {
            text: 'I saw a man forcing open the back door of a shop at Bugis Junction. I am across the street wearing a green jacket. He has a black backpack and yellow hoodie. I am quite shaken.',
          },
        },
      });
      geminiConn.sendJson({
        toolCall: {
          functionCalls: [
            {
              id: 'r_1',
              name: 'update_incident_facts',
              args: {
                summary: 'Suspected break-in at shop back door',
                incidentCategory: 'property-crime',
                incidentLocation: 'Bugis Junction',
                callerLocation: 'Across Victoria Street',
                ongoingThreat: 'ended',
                injuries: 'none',
                suspectOnScene: 'yes',
              },
            },
            {
              id: 'r_2',
              name: 'record_person_description',
              args: { subject: 'other', slot: 'outerwear', garment: 'hoodie', color: 'yellow', detail: 'with black backpack' },
            },
            {
              id: 'r_3',
              name: 'record_person_description',
              args: { subject: 'caller', slot: 'outerwear', garment: 'jacket', color: 'green' },
            },
            {
              id: 'r_4',
              name: 'record_caller_feeling',
              args: { feeling: 'shaken', quote: 'I am quite shaken.' },
            },
            {
              id: 'r_5',
              name: 'propose_police_action',
              args: {
                type: 'priority-patrol',
                summary: 'Priority SPF patrol to Bugis Junction back lane',
                reason: 'Witness observed suspect forcing shophouse back door',
              },
            },
          ],
        },
      });
      await geminiConn.waitForMessage((m) => m.toolResponse?.functionResponses?.some((r) => r.id === 'r_5'));

      const beforeReload = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
      turnId = beforeReload.data.messages.find((m) => m.role === 'caller').id;

      const cueRes = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
        method: 'POST',
        token: callerToken,
        body: { voiceCue: 'quieter', voiceLevelDropDb: 10, messageId: turnId },
      });
      assert.equal(cueRes.status, 201);
    } finally {
      await browser?.close();
      await app1.close();
    }
  }

  // Phase 2: Fresh server instance against same SQLite DB verifies complete reload fidelity
  {
    const app2 = createAtlasServer({
      dbPath,
      port: 0,
      host: '127.0.0.1',
      logJson: false,
      geminiWsUrl,
      geminiApiKey: 'test-key-t03',
    });
    try {
      const { url } = await app2.listen(0, '127.0.0.1');
      const reloaded = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
      assert.equal(reloaded.status, 200);

      const { incident, distress } = reloaded.data;
      assert.equal(incident.fields.incident.value, 'Suspected break-in at shop back door');
      assert.equal(incident.fields.location.value, 'Bugis Junction');
      assert.equal(incident.fields.location.source.messageId, turnId);
      assert.equal(incident.fields.callerLocation.value, 'Across Victoria Street');
      assert.equal(incident.fields.suspectOnScene.kind, 'yes');
      assert.equal(incident.changes.length, 1);
      assert.equal(incident.descriptions.other.outerwear.colorHex, '#b7963f');
      assert.equal(incident.descriptions.other.outerwear.detail, 'with black backpack');
      assert.equal(incident.descriptions.caller.outerwear.colorHex, '#527b59');
      assert.equal(incident.proposedAction.type, 'priority-patrol');
      assert.equal(incident.proposedAction.requiresOperatorApproval, true);

      assert.equal(distress.stated.feeling, 'worried');
      assert.equal(distress.stated.quote, 'I am quite shaken.');
      assert.equal(distress.stated.turnId, turnId);
      assert.equal(distress.observation.voiceCue, 'quieter');
      assert.equal(distress.observation.dropDb, 10);
      assert.equal(distress.observation.turnId, turnId);

      // Diagnostics persisted in SQLite too
      const diag = await apiJson(url, `/api/sessions/${id}/diagnostics?limit=100`, { token: operatorToken });
      assert.equal(diag.status, 200);
      assert.equal(diag.data.events.filter((e) => e.event === 'tool.call' && e.payload.ok).length, 5);
      assert.equal(diag.data.events.filter((e) => e.event === 'voice.cue' && e.payload.ok).length, 1);
    } finally {
      await app2.close();
      await fakeGemini.close();
      cleanupTempDir(dir);
    }
  }
});

test('T03-6: Extraction <-> sg-geocoder integration, /voice-text attribution, 409 closed/ended /voice-cue guard, and voice-level multi-burst/masked-noise regressions', async () => {
  const { dir, dbPath } = createTempDbPath('integration');
  const fakeGemini = createFakeGeminiServer();
  const geminiWsUrl = await fakeGemini.listen();
  const app = createAtlasServer({
    dbPath,
    port: 0,
    host: '127.0.0.1',
    logJson: false,
    geminiWsUrl,
    geminiApiKey: 'test-key-t03',
  });

  let browser;
  try {
    const { url } = await app.listen(0, '127.0.0.1');
    const created = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    assert.equal(created.status, 201);
    const { id, operatorToken, callerToken } = created.data;

    browser = openBrowserVoiceWs(url, id, callerToken);
    await browser.openPromise;
    const geminiConn = await fakeGemini.waitForConnection(0);
    await geminiConn.waitForMessage((m) => Boolean(m.setup));
    geminiConn.sendJson({ setupComplete: {} });
    await browser.waitForMessage((m) => m.type === 'ready');

    // (a1) Ambiguous location "Blk 183 or Blk 185 Toa Payoh Central" with locationUncertain: null
    // must be accepted (null treated as omitted), flagged uncertain by sg-geocoder's isUncertainLocationText,
    // and refused by POST /api/sessions/:id/map with zero guessed pin.
    geminiConn.sendJson({
      serverContent: {
        inputTranscription: { text: 'It is at Blk 183 or Blk 185 Toa Payoh Central.' },
      },
    });
    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'int_1',
            name: 'update_incident_facts',
            args: {
              incidentLocation: 'Blk 183 or Blk 185 Toa Payoh Central',
              locationUncertain: null,
            },
          },
        ],
      },
    });
    const resp1 = await geminiConn.waitForMessage(
      (m) => m.toolResponse?.functionResponses?.[0]?.id === 'int_1',
    );
    assert.equal(resp1.toolResponse.functionResponses[0].response.output.ok, true);

    const uncertainSnap = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
    assert.equal(uncertainSnap.data.incident.locationNeedsReview, true);
    assert.equal(uncertainSnap.data.incident.fields.location.uncertain, true);
    assert.equal(typeof uncertainSnap.data.incident.fields.location.source.createdAt, 'number');

    const mapUncertain = await apiJson(url, `/api/sessions/${id}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(mapUncertain.status, 200);
    assert.equal(mapUncertain.data.needsReview, true);
    assert.equal(mapUncertain.data.incident, null);
    assert.deepEqual(mapUncertain.data.stations, []);

    // (b) POST /voice-text -> Gemini toolCall must attribute source.messageId & source.createdAt
    // to that exact /voice-text caller turn, and POST /map must resolve pin + verified SPF NPCs + separate caller.
    const voiceTextRes = await apiJson(url, `/api/sessions/${id}/voice-text`, {
      method: 'POST',
      token: callerToken,
      body: { text: 'Confirmed it is Blk 183 Toa Payoh Central #08-142. I am calling from Blk 184 Toa Payoh Central.' },
    });
    assert.equal(voiceTextRes.status, 201);
    const voiceTextMsgId = voiceTextRes.data.message.id;
    const voiceTextCreatedAt = voiceTextRes.data.message.createdAt;

    await geminiConn.waitForMessage(
      (m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('Blk 183 Toa Payoh Central #08-142'),
    );

    geminiConn.sendJson({
      toolCall: {
        functionCalls: [
          {
            id: 'int_2',
            name: 'update_incident_facts',
            args: {
              incidentLocation: 'Blk 183 Toa Payoh Central',
              unitOrLandmark: '#08-142',
              callerLocation: 'Blk 184 Toa Payoh Central',
              locationUncertain: false,
            },
          },
        ],
      },
    });
    const resp2 = await geminiConn.waitForMessage(
      (m) => m.toolResponse?.functionResponses?.[0]?.id === 'int_2',
    );
    assert.equal(resp2.toolResponse.functionResponses[0].response.output.ok, true);

    const clarifiedSnap = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
    assert.equal(clarifiedSnap.data.incident.locationNeedsReview, false);
    assert.equal(clarifiedSnap.data.incident.fields.location.source.messageId, voiceTextMsgId);
    assert.equal(clarifiedSnap.data.incident.fields.location.source.createdAt, voiceTextCreatedAt);

    const mapClarified = await apiJson(url, `/api/sessions/${id}/map`, {
      method: 'POST',
      token: operatorToken,
      body: {},
    });
    assert.equal(mapClarified.status, 200);
    assert.equal(mapClarified.data.needsReview, false);
    assert.ok(mapClarified.data.incident, 'Clarified Blk 183 Toa Payoh Central must pin cleanly');
    assert.equal(mapClarified.data.incident.unit, '#08-142');
    assert.equal(mapClarified.data.reported.source.messageId, voiceTextMsgId);
    assert.equal(mapClarified.data.reported.source.createdAt, voiceTextCreatedAt);
    assert.equal(mapClarified.data.caller.text, 'Blk 184 Toa Payoh Central');
    assert.equal(mapClarified.data.caller.separateFromIncident, true);
    assert.ok(mapClarified.data.stations.length >= 3);
    assert.match(mapClarified.data.stations[0].name, /Toa Payoh/i);

    // (c) Closed/ended session guard (409) on POST /api/sessions/:id/voice-cue
    browser.sendJson({ type: 'end' });
    await browser.waitForMessage((m) => m.type === 'ended');

    const cueAfterHangup = await apiJson(url, `/api/sessions/${id}/voice-cue`, {
      method: 'POST',
      token: callerToken,
      body: { voiceCue: 'quieter', voiceLevelDropDb: 12 },
    });
    assert.equal(cueAfterHangup.status, 409);

    // Also test incidentClosed: true on a fresh session without hang-up
    const createdClosed = await apiJson(url, '/api/sessions', { method: 'POST', body: {} });
    const closePatch = await apiJson(url, `/api/sessions/${createdClosed.data.id}/incident`, {
      method: 'PATCH',
      token: createdClosed.data.operatorToken,
      body: { incidentClosed: true },
    });
    assert.equal(closePatch.status, 200);
    const cueAfterClose = await apiJson(url, `/api/sessions/${createdClosed.data.id}/voice-cue`, {
      method: 'POST',
      token: createdClosed.data.callerToken,
      body: { voiceCue: 'quieter', voiceLevelDropDb: 12 },
    });
    assert.equal(cueAfterClose.status, 409);

    // Verify neither rejected call mutated distress
    const closedSnap = await apiJson(url, `/api/sessions/${createdClosed.data.id}`, {
      token: createdClosed.data.operatorToken,
    });
    assert.equal(closedSnap.data.distress.observation, null);

    // (d) voice-level.js regressions: masked noise filtering, multi-burst turn isolation, and setMuted
    // 1. Masked frames in noise window must NOT pollute noiseFloor (filtered out -> insufficient clean noise frames -> undefined)
    const maskedNoiseFrames = [];
    for (let t = 0; t < 450; t += 40) {
      maskedNoiseFrames.push({ at: t, dB: -20, clipped: false, masked: true });
    }
    for (let t = 450; t <= 1200; t += 40) {
      maskedNoiseFrames.push({ at: t, dB: t % 80 === 0 ? -10 : -18, clipped: false, masked: false });
    }
    assert.equal(measureSpeech(maskedNoiseFrames, 450, 1200), undefined);

    // 2. Multi-burst Turn 1 (mid-sentence pause creates 2 bursts) must NOT leak burst 1 into Turn 2
    const emitted = [];
    const meter = createVoiceLevelMeter({ onCue: (c) => emitted.push(c) });
    // Ambient noise before burst 1A
    for (let t = 0; t < 500; t += 40) meter.observeRms(0.0003, { at: t });
    // Turn 1 Burst A (loud)
    let idx = 0;
    for (let t = 500; t <= 1200; t += 40, idx += 1) {
      meter.observeRms([0.08, 0.16, 0.30][idx % 3], { at: t });
    }
    // Mid-sentence pause (>= 400ms) -> commits Burst A into completedIntervals
    for (let t = 1240; t < 1800; t += 40) meter.observeRms(0.0003, { at: t });
    // Turn 1 Burst B (also loud)
    idx = 0;
    for (let t = 1800; t <= 2500; t += 40, idx += 1) {
      meter.observeRms([0.08, 0.16, 0.30][idx % 3], { at: t });
    }
    // End of Turn 1 pause -> commits Burst B into completedIntervals
    for (let t = 2540; t < 3100; t += 40) meter.observeRms(0.0003, { at: t });
    assert.equal(meter.completeTurn({ transcript: 'He is outside my door right now', messageId: 't1' }), null);

    // Turn 2 has NO speech frames (silence only) — must return null (MUST NOT pop stale Burst A!)
    for (let t = 3140; t < 3600; t += 40) meter.observeRms(0.0003, { at: t });
    assert.equal(meter.completeTurn({ transcript: 'silent second turn check', messageId: 't2' }), null);
    assert.equal(emitted.length, 0);

    // 3. setMuted(true) pauses frame ingestion & resets state
    meter.setMuted(true);
    for (let t = 3640; t < 4800; t += 40) meter.observeRms(0.2, { at: t });
    assert.equal(meter.completeTurn({ transcript: 'muted audio should be ignored', messageId: 't3' }), null);
    meter.close();
  } finally {
    await browser?.close();
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

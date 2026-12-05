import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import { createAtlasServer } from '../server/index.js';

function createTempDbPath(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `atlas-t02-${label}-`));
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
    let closedResolve;
    const closedPromise = new Promise((resolve) => {
      closedResolve = resolve;
    });

    const conn = {
      ws,
      req,
      url: new URL(req.url || '/', 'http://127.0.0.1'),
      messages,
      closedPromise,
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

    ws.on('message', (raw) => {
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      const parsed = JSON.parse(text);
      messages.push(parsed);
      while (msgWaiters.length > 0) {
        const idx = msgWaiters.findIndex((w) => w.predicate(parsed));
        if (idx === -1) break;
        const [waiter] = msgWaiters.splice(idx, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
      }
    });

    ws.on('close', (code, reason) => {
      closedResolve({ code, reason: reason.toString('utf8') });
    });

    connections.push(conn);
    while (connWaiters.length > 0) {
      const [waiter] = connWaiters.splice(0, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(conn);
    }
  });

  function waitForConnection(index = 0, timeoutMs = 4000) {
    if (connections[index]) return Promise.resolve(connections[index]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for fake Gemini connection #${index}.`));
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
      return { port, url: `ws://127.0.0.1:${port}/ws/gemini` };
    },
    async close() {
      for (const conn of connections) {
        try {
          conn.ws.close();
        } catch {
          // Ignore close errors.
        }
      }
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function connectBrowserWs(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const messages = [];
  const waiters = [];
  let closedResolve;
  const closedPromise = new Promise((resolve) => {
    closedResolve = resolve;
  });

  const openPromise = new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('unexpected-response', (_req, res) => {
      reject(Object.assign(new Error(`Unexpected HTTP ${res.statusCode}`), { statusCode: res.statusCode }));
    });
    ws.once('error', (err) => reject(err));
  });

  ws.on('message', (raw) => {
    const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
    const parsed = JSON.parse(text);
    messages.push(parsed);
    while (waiters.length > 0) {
      const idx = waiters.findIndex((w) => w.predicate(parsed));
      if (idx === -1) break;
      const [waiter] = waiters.splice(idx, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(parsed);
    }
  });

  ws.on('close', (code, reason) => {
    closedResolve({ code, reason: reason.toString('utf8') });
  });

  return {
    ws,
    messages,
    openPromise,
    closedPromise,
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
          reject(new Error(`Timed out waiting for browser WS message. Saw ${messages.length} frames.`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, timer });
      });
    },
  };
}

test('Static voice assets and CSP headers allow WebSocket and AudioWorklet', async () => {
  const { dir, dbPath } = createTempDbPath('assets');
  const app = createAtlasServer({ port: 0, dbPath, sseKeepaliveMs: 0, geminiApiKey: 'test-key' });
  try {
    const { url } = await app.listen(0);
    const rootRes = await fetch(`${url}/`);
    assert.equal(rootRes.status, 200);
    const csp = rootRes.headers.get('content-security-policy') || '';
    assert.match(csp, /connect-src 'self' ws: wss:/);
    assert.match(csp, /worker-src 'self'/);

    const voiceRes = await fetch(`${url}/voice.js`);
    assert.equal(voiceRes.status, 200);
    assert.match(voiceRes.headers.get('content-type') || '', /text\/javascript/);
    assert.match(await voiceRes.text(), /createVoiceClient/);

    const workletRes = await fetch(`${url}/audio-capture-worklet.js`);
    assert.equal(workletRes.status, 200);
    assert.match(workletRes.headers.get('content-type') || '', /text\/javascript/);
    assert.match(await workletRes.text(), /atlas-pcm-capture/);
  } finally {
    await app.close();
    cleanupTempDir(dir);
  }
});

test('Voice WS proxy & /voice-text strictly enforce caller-only, per-session, and open-session auth', async () => {
  const { dir, dbPath } = createTempDbPath('auth');
  const fakeGemini = createFakeGeminiServer();
  const gemini = await fakeGemini.listen();
  const app = createAtlasServer({
    port: 0,
    dbPath,
    sseKeepaliveMs: 0,
    geminiWsUrl: gemini.url,
    geminiApiKey: 'test-secret-key',
  });

  try {
    const { url } = await app.listen(0);
    const wsBase = url.replace(/^http/, 'ws');

    const sessionA = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const sessionB = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;

    // Missing token -> 401
    await assert.rejects(
      connectBrowserWs(`${wsBase}/api/sessions/${sessionA.id}/voice-ws`).openPromise,
      (err) => err.statusCode === 401,
    );

    // Invalid token -> 403
    await assert.rejects(
      connectBrowserWs(`${wsBase}/api/sessions/${sessionA.id}/voice-ws?token=${'0'.repeat(64)}`).openPromise,
      (err) => err.statusCode === 403,
    );

    // Operator token -> 403 (strictly caller-only)
    await assert.rejects(
      connectBrowserWs(`${wsBase}/api/sessions/${sessionA.id}/voice-ws?token=${sessionA.operatorToken}`).openPromise,
      (err) => err.statusCode === 403,
    );

    // Cross-session caller token -> 403
    await assert.rejects(
      connectBrowserWs(`${wsBase}/api/sessions/${sessionA.id}/voice-ws?token=${sessionB.callerToken}`).openPromise,
      (err) => err.statusCode === 403,
    );

    // Unknown session -> 404
    await assert.rejects(
      connectBrowserWs(`${wsBase}/api/sessions/${'a'.repeat(24)}/voice-ws?token=${sessionA.callerToken}`).openPromise,
      (err) => err.statusCode === 404,
    );

    // Closed session -> 409
    const closeRes = await apiJson(url, `/api/sessions/${sessionB.id}/incident`, {
      method: 'PATCH',
      token: sessionB.operatorToken,
      body: { incidentClosed: true },
    });
    assert.equal(closeRes.status, 200);
    await assert.rejects(
      connectBrowserWs(`${wsBase}/api/sessions/${sessionB.id}/voice-ws?token=${sessionB.callerToken}`).openPromise,
      (err) => err.statusCode === 409,
    );

    // POST /voice-text auth & validation
    assert.equal((await apiJson(url, `/api/sessions/${sessionA.id}/voice-text`, { method: 'POST', body: { text: 'Hi' } })).status, 401);
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/voice-text`, {
        method: 'POST',
        token: sessionA.operatorToken,
        body: { text: 'Operator cannot inject as caller' },
      })).status,
      403,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/voice-text`, {
        method: 'POST',
        token: sessionB.callerToken,
        body: { text: 'Cross session' },
      })).status,
      403,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionA.id}/voice-text`, {
        method: 'POST',
        token: sessionA.callerToken,
        body: { text: '   ' },
      })).status,
      400,
    );
    assert.equal(
      (await apiJson(url, `/api/sessions/${sessionB.id}/voice-text`, {
        method: 'POST',
        token: sessionB.callerToken,
        body: { text: 'Closed session text' },
      })).status,
      409,
    );

    // Fake Gemini should never have been contacted by any rejected request
    assert.equal(fakeGemini.connections.length, 0);
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('Full-duplex Gemini 4 Live proxy: setup handshake, PCM audio relay, mute, barge-in, transcription + SSE, empty turnComplete after toolCall, hang-up, and diagnostics', async () => {
  const { dir, dbPath } = createTempDbPath('full');
  const fakeGemini = createFakeGeminiServer();
  const gemini = await fakeGemini.listen();
  const secretKey = 'super-secret-gemini-api-key-9999';

  const app = createAtlasServer({
    port: 0,
    dbPath,
    sseKeepaliveMs: 0,
    geminiWsUrl: gemini.url,
    geminiApiKey: secretKey,
    voiceMetricsIntervalMs: 0,
  });

  try {
    const { url } = await app.listen(0);
    const wsBase = url.replace(/^http/, 'ws');

    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken, callerToken } = created;

    const opStream = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    const callerStream = openSseClient(`${url}/api/sessions/${id}/events?token=${callerToken}`);
    await Promise.all([opStream.readyPromise, callerStream.readyPromise]);

    const browser = connectBrowserWs(`${wsBase}/api/sessions/${id}/voice-ws?token=${callerToken}`);
    try {
      const [geminiConn] = await Promise.all([fakeGemini.waitForConnection(0), browser.openPromise]);

      // Verify upstream received API key server-side
      assert.equal(geminiConn.url.searchParams.get('key'), secretKey);

      // Verify setup frame matches Gemini 4 Live spec
      const setupMsg = await geminiConn.waitForMessage((m) => Boolean(m.setup));
      assert.equal(setupMsg.setup.model, 'models/gemini-4-live');
      assert.deepEqual(setupMsg.setup.generationConfig.responseModalities, ['AUDIO']);
      assert.equal(setupMsg.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
      assert.deepEqual(setupMsg.setup.inputAudioTranscription, {});
      assert.deepEqual(setupMsg.setup.outputAudioTranscription, {});
      const sysPrompt = setupMsg.setup.systemInstruction.parts[0].text;
      assert.match(sysPrompt, /Singapore Police Force/i);
      assert.match(sysPrompt, /at most ONE short/i);
      assert.match(sysPrompt, /\[OPERATOR SYSTEM UPDATE\]/);

      // Send setupComplete in a WebSocket BINARY frame to test binary-frame JSON decoding
      geminiConn.sendJson({ setupComplete: {} }, { binary: true });

      const readyMsg = await browser.waitForMessage((m) => m.type === 'ready');
      assert.equal(readyMsg.model, 'models/gemini-4-live');
      assert.equal(readyMsg.voiceName, 'Kore');
      assert.equal(typeof readyMsg.voiceStartedAt, 'number');

      // 1. Bidirectional 16kHz PCM audio relay (browser -> Gemini)
      const pcmIn = Buffer.alloc(1280, 0x11).toString('base64');
      browser.sendJson({ type: 'audio', mimeType: 'audio/pcm;rate=16000', data: pcmIn });
      const upstreamAudio = await geminiConn.waitForMessage((m) => Boolean(m.realtimeInput?.audio));
      assert.equal(upstreamAudio.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
      assert.equal(upstreamAudio.realtimeInput.audio.data, pcmIn);

      // 2. Mute suppresses outgoing mic frames and flushes audioStreamEnd
      browser.sendJson({ type: 'mute', muted: true });
      const streamEnd = await geminiConn.waitForMessage((m) => m.realtimeInput?.audioStreamEnd === true);
      assert.equal(streamEnd.realtimeInput.audioStreamEnd, true);

      const mutedPcm = Buffer.alloc(640, 0x22).toString('base64');
      browser.sendJson({ type: 'audio', data: mutedPcm });
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(
        geminiConn.messages.some((m) => m.realtimeInput?.audio?.data === mutedPcm),
        false,
        'Muted audio must not be forwarded to Gemini',
      );
      browser.sendJson({ type: 'mute', muted: false });

      // 3. Upstream 24kHz PCM audio relay (Gemini -> browser)
      const pcmOut = Buffer.alloc(960, 0x33).toString('base64');
      geminiConn.sendJson(
        {
          serverContent: {
            modelTurn: {
              parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: pcmOut } }],
            },
          },
        },
        { binary: true },
      );
      const browserAudio = await browser.waitForMessage((m) => m.type === 'audio' && m.data === pcmOut);
      assert.equal(browserAudio.mimeType, 'audio/pcm;rate=24000');

      // 4. Barge-in interruption forwarding & suppressing stale audio in same interrupted frame
      const staleAfterInterrupt = Buffer.alloc(320, 0x44).toString('base64');
      geminiConn.sendJson(
        {
          serverContent: {
            interrupted: true,
            modelTurn: {
              parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: staleAfterInterrupt } }],
            },
          },
        },
        { binary: true },
      );
      const interruptedMsg = await browser.waitForMessage((m) => m.type === 'interrupted');
      assert.equal(interruptedMsg.type, 'interrupted');
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(
        browser.messages.some((m) => m.type === 'audio' && m.data === staleAfterInterrupt),
        false,
        'Audio parts in an interrupted frame must not be forwarded to browser',
      );

      // 5. Caller inputTranscription + toolCall + empty turnComplete (MUST be ignored!) + post-tool outputTranscription
      geminiConn.sendJson({
        serverContent: { inputTranscription: { text: 'Someone is banging on my door ' } },
      });
      geminiConn.sendJson({
        serverContent: { inputTranscription: { text: 'at Block 183 Toa Payoh Central.' } },
      });

      // Gemini emits toolCall -> proxy must flush caller transcript BEFORE tool handling and send toolResponse
      geminiConn.sendJson({
        toolCall: {
          functionCalls: [
            {
              id: 'call_001',
              name: 'update_incident_facts',
              args: { incidentLocation: 'Block 183 Toa Payoh Central' },
            },
          ],
        },
      });

      const toolResp = await geminiConn.waitForMessage((m) => Boolean(m.toolResponse));
      assert.equal(toolResp.toolResponse.functionResponses[0].id, 'call_001');
      assert.equal(toolResp.toolResponse.functionResponses[0].name, 'update_incident_facts');

      // Gemini emits empty turnComplete right after toolCall — proxy MUST ignore it!
      geminiConn.sendJson({ serverContent: { turnComplete: true } });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(
        browser.messages.some((m) => m.type === 'turn_complete'),
        false,
        'Empty turnComplete right after toolCall must be ignored',
      );

      // Now Gemini emits real post-tool audio + outputTranscription + turnComplete
      const replyPcm = Buffer.alloc(480, 0x55).toString('base64');
      geminiConn.sendJson({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: replyPcm } }] },
          outputTranscription: { text: 'Stay inside and keep the door locked. ' },
        },
      });
      geminiConn.sendJson({
        serverContent: {
          outputTranscription: { text: 'Are you injured?' },
          turnComplete: true,
        },
      });

      await browser.waitForMessage((m) => m.type === 'turn_complete');

      // Verify chronological transcript persisted in SQLite and pushed instantaneously to Operator SSE
      const opSnap = await opStream.waitForEvent(
        (e) => e.event === 'snapshot' && e.data?.messages?.length >= 2,
      );
      assert.equal(opSnap.data.messages.length, 2);
      assert.equal(opSnap.data.messages[0].role, 'caller');
      assert.equal(opSnap.data.messages[0].channel, 'voice');
      assert.equal(opSnap.data.messages[0].text, 'Someone is banging on my door at Block 183 Toa Payoh Central.');
      assert.equal(opSnap.data.messages[1].role, 'assistant');
      assert.equal(opSnap.data.messages[1].channel, 'voice');
      assert.equal(opSnap.data.messages[1].text, 'Stay inside and keep the door locked. Are you injured?');

      // Caller SSE stream must NEVER receive transcript message events
      assert.equal(callerStream.events.some((e) => e.event === 'message'), false);

      // 6. Caller POST /voice-text injects text turn straight into active Gemini Live session
      const textTurnRes = await apiJson(url, `/api/sessions/${id}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: 'No injuries, he is wearing a red cap at Lift Lobby B.' },
      });
      assert.equal(textTurnRes.status, 201);
      assert.equal(textTurnRes.data.deliveredLive, true);
      assert.equal(textTurnRes.data.message.role, 'caller');
      assert.equal(textTurnRes.data.snapshot.role, 'caller');

      const injectedFrame = await geminiConn.waitForMessage(
        (m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.includes('Lift Lobby B'),
      );
      assert.equal(injectedFrame.clientContent.turnComplete, true);

      // Gemini responds to the text turn with audio + outputTranscription
      const textReplyPcm = Buffer.alloc(320, 0x66).toString('base64');
      geminiConn.sendJson({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: textReplyPcm } }] },
          outputTranscription: { text: 'Thank you, I have noted the red cap at Lift Lobby B.' },
          turnComplete: true,
        },
      });
      await browser.waitForMessage((m) => m.type === 'audio' && m.data === textReplyPcm);
      await opStream.waitForEvent((e) => e.event === 'snapshot' && e.data?.messages?.length >= 4);

      // 7. Operator system update injection (Ticket 05 readiness)
      const opInject = app.voiceProxy.injectOperatorSystemUpdate(
        id,
        'Simulated SPF dispatch approved from Toa Payoh NPC, ETA 4 minutes.',
        { actionType: 'dispatch' },
      );
      assert.equal(opInject.ok, true);
      assert.equal(opInject.deliveredLive, true);
      const opUpdateFrame = await geminiConn.waitForMessage(
        (m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.startsWith('[OPERATOR SYSTEM UPDATE]'),
      );
      assert.match(opUpdateFrame.clientContent.turns[0].parts[0].text, /Toa Payoh NPC/);

      // 8. Upstream error sanitizes API key before forwarding or logging
      geminiConn.sendJson({
        error: { code: 500, message: `Upstream error with key=${secretKey}` },
      });
      const errMsg = await browser.waitForMessage((m) => m.type === 'error');
      assert.equal(errMsg.message.includes(secretKey), false, 'API key must never leak to browser');

      // 9. Clean caller hang-up freezes timer on both Caller and Operator SSE views
      browser.sendJson({ type: 'end' });
      const endedMsg = await browser.waitForMessage((m) => m.type === 'ended');
      assert.equal(typeof endedMsg.voiceEndedAt, 'number');

      const [opEndedSnap, callerEndedSnap] = await Promise.all([
        opStream.waitForEvent((e) => e.event === 'snapshot' && e.data?.voiceHungUp === true),
        callerStream.waitForEvent((e) => e.event === 'snapshot' && e.data?.voiceHungUp === true),
        geminiConn.closedPromise,
        browser.closedPromise,
      ]);

      assert.equal(opEndedSnap.data.voiceHungUp, true);
      assert.equal(typeof opEndedSnap.data.voiceStartedAt, 'number');
      assert.equal(typeof opEndedSnap.data.voiceEndedAt, 'number');
      assert.equal(callerEndedSnap.data.voiceHungUp, true);
      assert.equal(callerEndedSnap.data.voiceEndedAt, opEndedSnap.data.voiceEndedAt);

      // Reconnecting to a hung-up call is rejected with 409
      await assert.rejects(
        connectBrowserWs(`${wsBase}/api/sessions/${id}/voice-ws?token=${callerToken}`).openPromise,
        (err) => err.statusCode === 409,
      );

      // 10. Diagnostics record complete structured voice observability with zero secret leakage
      const diagRes = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
      assert.equal(diagRes.status, 200);
      const eventNames = diagRes.data.events.map((e) => e.event);
      for (const expected of [
        'ws.browser_connected',
        'ws.gemini_connected',
        'ws.gemini_setup_complete',
        'voice.started',
        'voice.mute_changed',
        'voice.interrupted',
        'gemini.tool_call',
        'gemini.tool_response',
        'voice.empty_turn_complete_ignored',
        'voice.transcript_saved',
        'voice.turn_complete',
        'voice.text_turn_injected',
        'operator.update_injected',
        'ws.gemini_error',
        'audio.metrics',
        'voice.ended',
      ]) {
        assert.ok(eventNames.includes(expected), `Expected diagnostic event "${expected}" in ${JSON.stringify(eventNames)}`);
      }

      const audioMetric = diagRes.data.events.find((e) => e.event === 'audio.metrics');
      assert.ok(audioMetric.payload.micChunksIn >= 1);
      assert.ok(audioMetric.payload.micBytesIn >= 1280);
      assert.ok(audioMetric.payload.audioChunksOut >= 3);
      assert.ok(audioMetric.payload.audioBytesOut >= 1760);
      assert.ok(audioMetric.payload.interruptions >= 1);

      // Ensure API key NEVER leaks in diagnostics or browser frames
      assert.equal(JSON.stringify(diagRes.data).includes(secretKey), false);
      assert.equal(JSON.stringify(browser.messages).includes(secretKey), false);
    } finally {
      opStream.close();
      callerStream.close();
      try {
        browser.ws.close();
      } catch {
        // Already closed.
      }
    }
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('POST /voice-text starts upstream Gemini session cleanly when no browser WS is open, and toolCallCancellation suppresses orphan toolResponse', async () => {
  const { dir, dbPath } = createTempDbPath('headless-and-cancel');
  const fakeGemini = createFakeGeminiServer();
  const gemini = await fakeGemini.listen();

  let releaseTool;
  const toolStarted = new Promise((resolve) => {
    releaseTool = resolve;
  });
  let finishTool;
  const toolGate = new Promise((resolve) => {
    finishTool = resolve;
  });
  let onCancelled;
  const cancelProcessed = new Promise((resolve) => {
    onCancelled = resolve;
  });

  const app = createAtlasServer({
    port: 0,
    dbPath,
    sseKeepaliveMs: 0,
    geminiWsUrl: gemini.url,
    geminiApiKey: 'test-key',
    geminiLiveModel: 'gemini-4-live-custom',
    onGeminiToolCall: async () => {
      releaseTool();
      await toolGate;
      return { output: { ok: true } };
    },
    onGeminiToolCallCancellation: ({ ids }) => {
      onCancelled(ids);
    },
  });

  try {
    const { url } = await app.listen(0);
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken, callerToken } = created;

    const opStream = openSseClient(`${url}/api/sessions/${id}/events?token=${operatorToken}`);
    await opStream.readyPromise;

    try {
      // Inject caller text turn without an active browser WS
      const textRes = await apiJson(url, `/api/sessions/${id}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: 'I received a suspicious scam call claiming to be from a bank.' },
      });
      assert.equal(textRes.status, 201);
      assert.equal(textRes.data.startedUpstream, true);
      assert.equal(textRes.data.deliveredLive, true);

      const geminiConn = await fakeGemini.waitForConnection(0);
      const setupMsg = await geminiConn.waitForMessage((m) => Boolean(m.setup));
      assert.equal(setupMsg.setup.model, 'models/gemini-4-live-custom');

      // Complete setup -> queued text turn must be delivered immediately
      geminiConn.sendJson({ setupComplete: {} });
      const deliveredText = await geminiConn.waitForMessage((m) => Boolean(m.clientContent));
      assert.match(deliveredText.clientContent.turns[0].parts[0].text, /suspicious scam call/);

      // Trigger a toolCall, wait for it to start, then cancel it before it finishes
      geminiConn.sendJson({
        toolCall: {
          functionCalls: [{ id: 'cancel_me_1', name: 'propose_police_action', args: {} }],
        },
      });
      await toolStarted;
      geminiConn.sendJson({
        toolCallCancellation: { ids: ['cancel_me_1'] },
      });
      const cancelledIds = await cancelProcessed;
      assert.deepEqual(cancelledIds, ['cancel_me_1']);
      finishTool();
      await new Promise((r) => setTimeout(r, 50));

      assert.equal(
        geminiConn.messages.some((m) =>
          m.toolResponse?.functionResponses?.some((r) => r.id === 'cancel_me_1'),
        ),
        false,
        'Cancelled toolCall must never receive an orphan toolResponse',
      );

      // Gemini sends spoken reply -> persisted & pushed to Operator SSE
      geminiConn.sendJson({
        serverContent: {
          outputTranscription: { text: 'Thank you for letting us know. Have you transferred any money?' },
          turnComplete: true,
        },
      });

      const opSnap = await opStream.waitForEvent(
        (e) => e.event === 'snapshot' && e.data?.messages?.length === 2,
      );
      assert.equal(opSnap.data.messages[0].role, 'caller');
      assert.equal(opSnap.data.messages[1].role, 'assistant');
      assert.match(opSnap.data.messages[1].text, /transferred any money/);

      const diag = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
      assert.ok(diag.data.events.some((e) => e.event === 'gemini.tool_cancelled'));
    } finally {
      opStream.close();
    }
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('Barge-in preserves chronology without splitting caller speech, and multi-call toolCallCancellation suppresses all cancelled calls', async () => {
  const { dir, dbPath } = createTempDbPath('bargein-multicancel');
  const fakeGemini = createFakeGeminiServer();
  const gemini = await fakeGemini.listen();

  const executedCallIds = [];
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let finishFirst;
  const firstGate = new Promise((resolve) => {
    finishFirst = resolve;
  });
  let onCancelled;
  const cancelProcessed = new Promise((resolve) => {
    onCancelled = resolve;
  });

  const app = createAtlasServer({
    port: 0,
    dbPath,
    sseKeepaliveMs: 0,
    geminiWsUrl: gemini.url,
    geminiApiKey: 'secret+key/with=special&chars',
    onGeminiToolCall: async ({ callId }) => {
      executedCallIds.push(callId);
      if (callId === 'batch_1') {
        releaseFirst();
        await firstGate;
      }
      return { output: { ok: true } };
    },
    onGeminiToolCallCancellation: ({ ids }) => {
      onCancelled(ids);
    },
  });

  try {
    const { url } = await app.listen(0);
    const wsBase = url.replace(/^http/, 'ws');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken, callerToken } = created;

    const browser = connectBrowserWs(`${wsBase}/api/sessions/${id}/voice-ws?token=${callerToken}`);
    try {
      const [geminiConn] = await Promise.all([fakeGemini.waitForConnection(0), browser.openPromise]);
      await geminiConn.waitForMessage((m) => Boolean(m.setup));
      geminiConn.sendJson({ setupComplete: {} });
      await browser.waitForMessage((m) => m.type === 'ready');

      // 1. Barge-in chronology: assistant speaking -> caller starts interrupting -> interrupted:true -> caller finishes -> assistant replies
      geminiConn.sendJson({
        serverContent: {
          modelTurn: {
            parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: Buffer.alloc(320, 1).toString('base64') } }],
          },
          outputTranscription: { text: 'Can you confirm the block number—' },
        },
      });
      // Caller begins speaking during assistant output, before interrupted arrives
      geminiConn.sendJson({
        serverContent: {
          inputTranscription: { text: 'Wait, it is Block 185 ' },
        },
      });
      geminiConn.sendJson({
        serverContent: {
          interrupted: true,
        },
      });
      await browser.waitForMessage((m) => m.type === 'interrupted');

      // Caller finishes their barge-in utterance after interrupted:true
      geminiConn.sendJson({
        serverContent: {
          inputTranscription: { text: 'Toa Payoh Central, not 183.' },
        },
      });
      // Assistant replies to the full unsplit caller utterance
      geminiConn.sendJson({
        serverContent: {
          outputTranscription: { text: 'Understood, updating to Block 185 Toa Payoh Central.' },
          turnComplete: true,
        },
      });
      await browser.waitForMessage((m) => m.type === 'turn_complete');

      const snapAfterBargeIn = await apiJson(url, `/api/sessions/${id}`, { token: operatorToken });
      assert.equal(snapAfterBargeIn.status, 200);
      assert.equal(snapAfterBargeIn.data.messages.length, 3);
      assert.equal(snapAfterBargeIn.data.messages[0].role, 'assistant');
      assert.equal(snapAfterBargeIn.data.messages[0].text, 'Can you confirm the block number—');
      assert.equal(snapAfterBargeIn.data.messages[0].meta?.interrupted, true);
      assert.equal(snapAfterBargeIn.data.messages[1].role, 'caller');
      assert.equal(snapAfterBargeIn.data.messages[1].text, 'Wait, it is Block 185 Toa Payoh Central, not 183.');
      assert.equal(snapAfterBargeIn.data.messages[2].role, 'assistant');
      assert.equal(snapAfterBargeIn.data.messages[2].text, 'Understood, updating to Block 185 Toa Payoh Central.');

      // 2. Multi-call toolCallCancellation: [batch_1, batch_2] cancelled while batch_1 is awaiting onToolCall
      geminiConn.sendJson({
        toolCall: {
          functionCalls: [
            { id: 'batch_1', name: 'update_incident_facts', args: { incidentLocation: 'Block 185' } },
            { id: 'batch_2', name: 'record_caller_feeling', args: { feeling: 'worried', quote: 'hurry' } },
          ],
        },
      });
      await firstStarted;
      geminiConn.sendJson({
        toolCallCancellation: { ids: ['batch_1', 'batch_2'] },
      });
      const cancelledIds = await cancelProcessed;
      assert.deepEqual(cancelledIds, ['batch_1', 'batch_2']);
      finishFirst();
      await new Promise((r) => setTimeout(r, 50));

      assert.deepEqual(executedCallIds, ['batch_1'], 'Cancelled batch_2 must not execute');
      assert.equal(
        geminiConn.messages.some((m) => Boolean(m.toolResponse)),
        false,
        'Neither batch_1 nor batch_2 should emit an orphan toolResponse',
      );

      // 3. Encoded API key redaction check
      const encodedSecret = encodeURIComponent('secret+key/with=special&chars');
      geminiConn.sendJson({
        error: { code: 500, message: `Upstream failure key=${encodedSecret}` },
      });
      const errFrame = await browser.waitForMessage((m) => m.type === 'error');
      assert.equal(errFrame.message.includes(encodedSecret), false);
      assert.equal(errFrame.message.includes('secret+key'), false);
    } finally {
      try {
        browser.ws.close();
      } catch {
        // Ignore.
      }
    }
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

test('Backpressure drops stale audio chunks without dropping control/transcript frames, /voice-text validates inputs, and closing incident tears down active voice relay', async () => {
  const { dir, dbPath } = createTempDbPath('backpressure-close');
  const fakeGemini = createFakeGeminiServer();
  const gemini = await fakeGemini.listen();

  const app = createAtlasServer({
    port: 0,
    dbPath,
    sseKeepaliveMs: 0,
    geminiWsUrl: gemini.url,
    geminiApiKey: 'test-key',
    voiceMetricsIntervalMs: 0,
    maxAudioBufferedBytes: 1024,
  });

  try {
    const { url } = await app.listen(0);
    const wsBase = url.replace(/^http/, 'ws');
    const created = (await apiJson(url, '/api/sessions', { method: 'POST', body: {} })).data;
    const { id, operatorToken, callerToken } = created;

    // 1. /voice-text rejects >4000 chars and non-string text values with 400
    for (const badText of ['a'.repeat(4001), 123, { text: 'nested' }, null, ['arr']]) {
      const res = await apiJson(url, `/api/sessions/${id}/voice-text`, {
        method: 'POST',
        token: callerToken,
        body: { text: badText },
      });
      assert.equal(res.status, 400, `Expected 400 for text=${JSON.stringify(badText).slice(0, 30)}`);
    }

    // 2. Backpressure drop protection: saturate browser socket buffer with large audio chunks,
    // verify stale audio is dropped & counted while transcript + turn_complete still arrive intact.
    const browser = connectBrowserWs(`${wsBase}/api/sessions/${id}/voice-ws?token=${callerToken}`);
    try {
      const [geminiConn] = await Promise.all([fakeGemini.waitForConnection(0), browser.openPromise]);
      await geminiConn.waitForMessage((m) => Boolean(m.setup));
      geminiConn.sendJson({ setupComplete: {} });
      await browser.waitForMessage((m) => m.type === 'ready');

      // Pause client socket reads and push >2.5 MB to fill the OS loopback TCP window so server
      // ws.bufferedAmount exceeds maxAudioBufferedBytes (1024 B) on real sockets.
      browser.ws._socket.pause();
      const bigAudioChunk = Buffer.alloc(64 * 1024, 0x77).toString('base64');
      const totalSent = 35;
      for (let i = 0; i < totalSent; i += 1) {
        geminiConn.sendJson({
          serverContent: {
            modelTurn: {
              parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: bigAudioChunk } }],
            },
          },
        });
      }
      geminiConn.sendJson({
        serverContent: {
          outputTranscription: { text: 'Control and transcript frames are never dropped.' },
          turnComplete: true,
        },
      });

      // Allow proxy to process the burst while client socket is paused, then resume reads
      await new Promise((r) => setTimeout(r, 150));
      browser.ws._socket.resume();

      const turnDone = await browser.waitForMessage((m) => m.type === 'turn_complete');
      assert.equal(turnDone.type, 'turn_complete');
      const transcriptFrame = await browser.waitForMessage(
        (m) => m.type === 'transcript' && m.role === 'assistant',
      );
      assert.equal(transcriptFrame.text, 'Control and transcript frames are never dropped.');

      const stats = app.voiceProxy.getSessionStats(id);
      assert.equal(stats.active, true);
      assert.ok(
        stats.droppedBrowserAudioChunks >= 1,
        `Expected droppedBrowserAudioChunks >= 1 under backpressure, got ${stats.droppedBrowserAudioChunks}`,
      );
      const audioFramesReceived = browser.messages.filter((m) => m.type === 'audio').length;
      assert.ok(
        audioFramesReceived < totalSent,
        `Expected some audio chunks dropped (${audioFramesReceived} < ${totalSent})`,
      );

      // 3. PATCH /incident { incidentClosed: true } tears down active upstream Gemini voice session
      const closeRes = await apiJson(url, `/api/sessions/${id}/incident`, {
        method: 'PATCH',
        token: operatorToken,
        body: { incidentClosed: true },
      });
      assert.equal(closeRes.status, 200);

      await Promise.all([geminiConn.closedPromise, browser.closedPromise]);
      assert.equal(app.voiceProxy.hasActiveSession(id), false);

      const postCloseDiag = await apiJson(url, `/api/sessions/${id}/diagnostics`, { token: operatorToken });
      const metricEvt = postCloseDiag.data.events.find((e) => e.event === 'audio.metrics');
      assert.ok(metricEvt && metricEvt.payload.droppedBrowserAudioChunks >= 1);
    } finally {
      try {
        browser.ws.close();
      } catch {
        // Ignore.
      }
    }
  } finally {
    await app.close();
    await fakeGemini.close();
    cleanupTempDir(dir);
  }
});

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { createGptLiveProvider } from '../server/spf-live-provider.js';

async function closingSession(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const received = [];
  const sent = [];
  let socket;
  class Sideband extends EventEmitter {
    readyState = WebSocket.OPEN;
    constructor() {
      super();
      socket = this;
      queueMicrotask(() => this.emit('open'));
    }
    send(data) { sent.push(JSON.parse(data)); }
    close() { this.emit('close'); }
    terminate() { this.terminated = true; this.emit('close'); }
  }
  const provider = createGptLiveProvider({
    apiKey: 'fixture',
    WebSocketClient: Sideband,
    fetcher: async () => Response.json({ session: { id: 'fixture' }, transport: { sdp: 'v=0' } }),
  });
  const session = await provider.open({ sdp: 'v=0', onEvent: event => received.push(event), onDisconnect: assert.fail });
  const closed = session.close();
  assert.equal(session.close(), closed);
  assert.deepEqual(sent, [{ type: 'session.close' }]);
  return { closed, received, socket };
}

test('live shutdown waits for delayed session.closed and discards intervening output', async t => {
  const { closed, received, socket } = await closingSession(t);
  t.mock.timers.tick(2_000);
  assert.equal(socket.terminated, undefined);
  socket.emit('message', JSON.stringify({ type: 'session.output_transcript.delta', delta: 'late' }));
  socket.emit('message', JSON.stringify({ type: 'session.closed' }));
  assert.equal(await closed, true);
  assert.deepEqual(received, [{ type: 'session.closed' }]);
  t.mock.timers.tick(4_000);
  assert.equal(socket.terminated, undefined);
});

test('live shutdown terminates without confirmation at four seconds and reports failure', async t => {
  const { closed, received, socket } = await closingSession(t);
  t.mock.timers.tick(3_999);
  assert.equal(socket.terminated, undefined);
  t.mock.timers.tick(1);
  assert.equal(socket.terminated, true);
  assert.equal(await closed, false);
  assert.deepEqual(received, []);
});

test('a clean sideband disconnect alone cannot confirm live shutdown', async t => {
  const { closed, socket } = await closingSession(t);
  socket.close();
  assert.equal(await closed, false);
});

test('translation keeps the source separate from speaker and journey tense guidance', async () => {
  let request;
  const provider = createGptLiveProvider({
    apiKey: 'fixture',
    fetcher: async (_, { body }) => {
      request = JSON.parse(body);
      return Response.json({ status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text: '{"language":"und","english":""}' }] },
      ] });
    },
  });
  const question = '您在哪一站下车？';
  await provider.translate(question);
  assert.equal(request.input, question);
  assert.match(request.instructions, /speaker.*questions.*statements/i);
  assert.match(request.instructions, /past tense.*journey.*future/i);
  assert.doesNotMatch(request.instructions, /Bugis|Downtown Line|您在哪一站下车/);
});

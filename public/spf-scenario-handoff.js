import { createSpfHandoffPeer } from './spf-handoff.js';

const roles = ['caller', 'operator'];
const terminal = new Set(['missed', 'failed', 'disconnected', 'completed']);
const playoutTailMs = 500;

// Leave time for the local WebRTC receiver to play packets already sent by
// the source before starting another beat or hanging up the same call.
function letReceiverFinish(signal) {
  return new Promise((resolve, reject) => {
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, playoutTailMs);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function createSpfScenarioHandoff({ callerVoice, request, subscribeSignal }) {
  const transfers = new Map();
  const playback = new Map();
  const lifetime = new AbortController();
  const changes = new EventTarget();
  const peers = Object.fromEntries(roles.map(role => {
    const audio = document.createElement('audio');
    audio.playsInline = true;
    const peer = createSpfHandoffPeer({
      role, audio,
      request: (route, body, options) => request(role, route, body, options),
      subscribe: (_event, callback) => subscribeSignal(role, callback),
      microphone: () => callerVoice.microphone(),
      operatorMicrophone: () => callerVoice.scenarioOperatorMicrophone(),
      onDiagnostic(detail) {
        if (detail.event === 'playback_unmuted') {
          playback.set(role, detail.transferId);
          changes.dispatchEvent(new Event('change'));
        }
        document.dispatchEvent(new CustomEvent('spf-handoff-media', { detail }));
      },
      onState(transfer) {
        transfers.set(role, transfer);
        if (terminal.has(transfer?.status)) {
          lifetime.abort(new Error('The simulated operator audio ended.'));
        }
        changes.dispatchEvent(new Event('change'));
      },
    });
    return [role, peer];
  }));

  const isConnected = transferId => roles.every(role =>
    transfers.get(role)?.status === 'connected' && playback.get(role) === transferId);

  async function waitForPlayback(transferId, signal) {
    if (isConnected(transferId)) return;
    await new Promise((resolve, reject) => {
      function cleanUp() {
        changes.removeEventListener('change', proceed);
        signal.removeEventListener('abort', abort);
      }
      function proceed() {
        if (!isConnected(transferId)) return;
        cleanUp();
        resolve();
      }
      function abort() {
        cleanUp();
        reject(signal.reason);
      }
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      changes.addEventListener('change', proceed);
    });
  }

  return {
    update(role, snapshot) {
      peers[role].update(snapshot.handoff?.transferId ? snapshot.handoff : null);
    },
    async answer({ signal } = {}) {
      signal?.throwIfAborted();
      lifetime.signal.throwIfAborted();
      if (transfers.get('operator')?.status !== 'waiting') throw new Error('The operator request is no longer waiting.');
      await peers.operator.answer({ simulated: true });
    },
    async speak(url, { speaker, text, signal, beforePlay }) {
      const transfer = transfers.get('operator');
      if (transfer?.status !== 'connected') throw new Error('The simulated operator audio has not connected.');
      const active = AbortSignal.any([lifetime.signal, signal]);
      await waitForPlayback(transfer.transferId, AbortSignal.any([active, AbortSignal.timeout(5000)]));
      const id = 'scenario-' + crypto.randomUUID().replaceAll('-', '');
      const durationMs = await callerVoice.playScenarioClip(url, {
        id, speaker, signal: active, beforePlay,
      });
      await letReceiverFinish(active);
      await request('operator', 'handoff/scenario-caption', {
        transferId: transfer.transferId, id, speaker, text, durationMs, playoutTailMs,
      }, { signal: AbortSignal.any([active, AbortSignal.timeout(5000)]) });
    },
    close() {
      lifetime.abort();
      for (const peer of Object.values(peers)) peer.close();
    },
  };
}

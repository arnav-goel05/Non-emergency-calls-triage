import { createSpfHandoffPeer } from './spf-handoff.js';

const roles = ['caller', 'operator'];
const terminal = new Set(['missed', 'failed', 'disconnected', 'completed']);
const playoutTailMs = 500;
const pollMs = 100;
const stallMs = 1500;

async function readPlayback(peer, transferId, signal) {
  signal.throwIfAborted();
  const timeout = AbortSignal.timeout(stallMs);
  const bounded = AbortSignal.any([signal, timeout]);
  let abort;
  try {
    const sample = await Promise.race([
      peer.samplePlayback(transferId),
      new Promise((_, reject) => {
        abort = () => reject(signal.aborted ? signal.reason : new Error('The simulated audio receiver stalled.'));
        bounded.addEventListener('abort', abort, { once: true });
      }),
    ]);
    if (!sample) throw new Error('The simulated audio receiver is not playing.');
    if (!Object.values(sample).every(Number.isFinite)) throw new Error('Could not verify simulated audio receiver playback.');
    return sample;
  } finally {
    bounded.removeEventListener('abort', abort);
  }
}

async function waitForPlayout({ peer, transferId, signal, baseline, source }) {
  let previous = baseline;
  let lastProgress = performance.now();
  let drainStart;
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, pollMs));
    const sample = await readPlayback(peer, transferId, signal);
    const now = performance.now();
    const advanced = sample.time > previous.time && sample.packets > previous.packets && sample.emitted > previous.emitted;
    if (advanced) {
      previous = sample;
      lastProgress = now;
    }
    if (now - lastProgress >= stallMs) throw new Error('The simulated audio receiver stalled.');
    if (source.endedAt === undefined) continue;

    // Give the receiver time to drain speech already sent by the source.
    drainStart ??= sample.time;
    if (advanced && (sample.time - drainStart) * 1000 >= playoutTailMs) {
      if (sample.energy <= baseline.energy) throw new Error('The simulated audio receiver received no speech.');
      return Math.min(1000, Math.round(now - source.endedAt));
    }
    if (now - source.endedAt >= stallMs + playoutTailMs) throw new Error('The simulated audio receiver did not finish playback.');
  }
}

// The ordinary operator uses the dashboard's real Answer button and microphone.
// Keep the synthetic caller connected in the background across view changes.
export function createSpfScenarioCaller({ callerVoice, request, subscribeSignal }) {
  const audio = document.createElement('audio');
  audio.playsInline = true;
  audio.volume = 0; // Avoid playing the operator's own microphone back in the same tab.
  const peer = createSpfHandoffPeer({
    role: 'caller', audio,
    request: (route, body, options) => request('caller', route, body, options),
    subscribe: (_event, callback) => subscribeSignal('caller', callback),
    microphone: () => callerVoice.microphone(),
    onCutoff: confirmation => callerVoice.finishReplay(confirmation),
    onDiagnostic: detail => document.dispatchEvent(new CustomEvent('spf-handoff-media', { detail })),
  });
  return {
    update(role, snapshot) {
      if (role === 'caller') peer.update(snapshot.handoff?.transferId ? snapshot.handoff : null);
    },
    close: peer.close,
  };
}

export function createSpfScenarioHandoff({ callerVoice, request, subscribeSignal, onPlaybackReady }) {
  const transfers = new Map();
  const playback = new Map();
  const lifetime = new AbortController();
  let readyTransferId;
  const isConnected = transferId => roles.every(role =>
    transfers.get(role)?.transferId === transferId && transfers.get(role)?.status === 'connected' &&
    playback.get(role) === transferId);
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
        if (detail.event === 'playback_unmuted') playback.set(role, detail.transferId);
        document.dispatchEvent(new CustomEvent('spf-handoff-media', { detail }));
      },
      onState(transfer) {
        transfers.set(role, transfer);
        if (terminal.has(transfer?.status)) {
          lifetime.abort(new Error('The simulated operator audio ended.'));
        }
        const transferId = transfer?.transferId;
        if (transferId && readyTransferId !== transferId && isConnected(transferId)) {
          readyTransferId = transferId;
          onPlaybackReady({ transferId });
        }
      },
    });
    return [role, peer];
  }));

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
      if (!transfer || !isConnected(transfer.transferId)) throw new Error('The simulated operator audio has not connected.');
      const monitor = new AbortController();
      const active = AbortSignal.any([lifetime.signal, monitor.signal, ...(signal ? [signal] : [])]);
      const peer = peers[speaker === 'operator' ? 'caller' : 'operator'];
      const id = 'scenario-' + crypto.randomUUID().replaceAll('-', '');
      const source = {};
      let playout;
      try {
        const durationMs = await callerVoice.playScenarioClip(url, {
          id, speaker, signal: active,
          async beforePlay() {
            const gate = await beforePlay?.();
            if (gate && !gate.isCurrent()) return () => false;
            let baseline;
            let failure;
            try {
              baseline = await readPlayback(peer, transfer.transferId, active);
            } catch (error) {
              failure = error;
            }
            // A Pause or Resume during getStats invalidates the sample. Retry at the source boundary.
            return () => {
              if (gate && !gate.isCurrent()) return false;
              if (!baseline) throw failure;
              if (!peer.isPlaybackAvailable(transfer.transferId)) {
                throw new Error('The simulated audio receiver is not playing.');
              }
              gate?.prepare();
              playout = waitForPlayout({ peer, transferId: transfer.transferId, signal: active, baseline, source })
                .catch(error => monitor.abort(error));
            };
          },
        });
        source.endedAt = performance.now();
        const tail = await playout;
        active.throwIfAborted();
        await request('operator', 'handoff/scenario-caption', {
          transferId: transfer.transferId, id, speaker, text, durationMs, playoutTailMs: tail,
        }, { signal: AbortSignal.any([active, AbortSignal.timeout(5000)]) });
      } finally {
        monitor.abort();
      }
    },
    close() {
      lifetime.abort();
      for (const peer of Object.values(peers)) peer.close();
    },
  };
}

const checkpointMs = 24_000;
const missedLiveCheckpoint = Symbol('live checkpoint no longer active');
const failureReasons = new Set([
  'startup_timeout', 'sideband_lost', 'provider_closed', 'provider_failed', 'playback_timeout',
  'audio_unavailable', 'track_ended', 'media_stall', 'page_closed',
]);

export function createSpfScenarioRunner({ script, voice, request, onStatus, answer, speakAfterHandoff }) {
  const controller = new AbortController();
  const { signal } = controller;
  const output = new Map();
  const events = [];
  const resumeWaiters = new Set();
  let snapshot;
  let position = 0;
  let status = 'playing';
  let remaining;
  let deadline;
  let timer;
  let actionRunning = true;
  let transition = Promise.resolve();
  let revision = 0;
  let synchronized = true;
  let checkpoint = null;

  function setStatus(next, detail = null) {
    status = next;
    checkpoint = detail;
    synchronized = false;
    const version = ++revision;
    const entry = { status, checkpoint, paused: status === 'paused' || status === 'waiting' };
    onStatus(entry);
    transition = transition.then(async () => {
      if (signal.aborted) return;
      try {
        await request('scenario/playback', entry);
      } catch (error) {
        if (!signal.aborted && version === revision) {
          status = 'failed';
          stopClock();
          onStatus({ status, checkpoint: error.message, paused: false });
          controller.abort();
        }
        return;
      }
      if (signal.aborted || version !== revision) return;
      synchronized = true;
      if (status === 'completed' && script.finish === 'retain' && snapshot?.state === 'active') voice.finishReplay();
      if (status === 'playing') {
        for (const resume of resumeWaiters) resume();
        resumeWaiters.clear();
        advance();
      }
    });
  }

  function stopClock() {
    clearTimeout(timer);
    if (deadline !== undefined) remaining = Math.max(0, deadline - performance.now());
    deadline = undefined;
  }

  function startClock(step) {
    if (deadline !== undefined) return;
    remaining ??= step.timeoutMs ?? checkpointMs;
    deadline = performance.now() + remaining;
    timer = setTimeout(() => {
      stopClock();
      remaining = undefined;
      if (!signal.aborted && status === 'playing') setStatus('waiting', step.expect);
    }, remaining);
  }

  async function beforePlay() {
    signal.throwIfAborted();
    while (status !== 'playing' || !synchronized) {
      await new Promise((resolve, reject) => {
        const abort = () => {
          resumeWaiters.delete(resume);
          reject(signal.reason);
        };
        const resume = () => {
          signal.removeEventListener('abort', abort);
          resolve();
        };
        resumeWaiters.add(resume);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
  }

  async function speak(step, url, options = {}) {
    const play = { ...options, signal, beforePlay: async () => {
      await beforePlay();
      if (step.live && !step.until?.(state())) throw missedLiveCheckpoint;
      output.clear();
    } };
    if (options.speaker === 'operator' || snapshot?.handoff?.status === 'connected') {
      if (!speakAfterHandoff) throw new Error('Simulated handoff audio is unavailable.');
      return speakAfterHandoff(url, play);
    }
    return voice.playScenarioClip(url, play);
  }

  function state() {
    return { snapshot, output: [...output.values()], events };
  }

  function advance() {
    if (signal.aborted || status !== 'playing' || !synchronized || actionRunning) return;
    const step = script.steps[position];
    if (!step) {
      if (script.finish !== 'retain' && snapshot?.state !== 'review') voice.hangup();
      setStatus('completed');
      return;
    }
    const context = { ...state(), signal, request, answer: () => answer?.({ signal }),
      speak: (url, options) => speak(step, url, options),
    };
    if (answer && ['missed', 'failed', 'disconnected'].includes(snapshot?.handoff?.status)) {
      stopClock();
      setStatus('failed', snapshot.outcome?.label ?? 'The simulated operator could not connect.');
      return;
    }
    if (snapshot?.state === 'review' && failureReasons.has(snapshot.reason)) {
      stopClock();
      setStatus('failed', 'The live audio connection ended while waiting for ' + step.expect + '.');
      return;
    }
    if (step.until && !step.until(context)) {
      startClock(step);
      return;
    }
    stopClock();
    remaining = undefined;
    position += 1;
    actionRunning = true;
    // Enter the checkpoint once. Any events during its action are kept for the next step.
    void (async () => {
      try {
        await step.run?.(context);
      } catch (error) {
        if (!signal.aborted && error === missedLiveCheckpoint) {
          position -= 1;
          setStatus('waiting', step.expect);
        } else if (!signal.aborted) setStatus('failed', error.message);
      } finally {
        actionRunning = false;
        advance();
      }
    })();
  }

  return {
    async start(audioContext) {
      try {
        const connected = await voice.start({ synthetic: true, audioContext });
        if (signal.aborted) return;
        if (!connected) setStatus('failed', 'Could not start the scenario audio.');
        else if (script.preload) await voice.preloadScenarioClips(script.preload, signal);
      } catch (error) {
        if (!signal.aborted) setStatus('failed', error.message);
      } finally {
        actionRunning = false;
        advance();
      }
    },
    observeSnapshot(next) {
      snapshot = next;
      advance();
    },
    observeOutput(item) {
      output.set(item.id, item);
      advance();
    },
    observeEvent(type, data) {
      events.push({ type, data });
      advance();
    },
    pause() {
      if (status !== 'playing') return;
      stopClock();
      setStatus('paused');
    },
    resume() {
      if (status !== 'paused' && status !== 'waiting') return;
      setStatus('playing');
    },
    cancel() {
      controller.abort();
      stopClock();
    },
  };
}

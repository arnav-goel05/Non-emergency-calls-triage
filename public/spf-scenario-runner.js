const checkpointMs = 24_000;
const terminalAudioGraceMs = 2500;
const missedLiveCheckpoint = Symbol('live checkpoint no longer active');
const failureReasons = new Set([
  'startup_timeout', 'sideband_lost', 'provider_closed', 'provider_failed', 'playback_timeout',
  'audio_unavailable', 'track_ended', 'media_stall', 'page_closed',
]);

export function createSpfScenarioRunner({ script, voice, request, onStatus, answer, speakAfterHandoff, autoResume = false }) {
  const controller = new AbortController();
  const work = new AbortController();
  const signal = AbortSignal.any([controller.signal, work.signal]);
  const output = new Map();
  const retiredOutput = new Set();
  const events = [];
  const resumeWaiters = new Set();
  let snapshot;
  let closingCallerCaptionIds;
  let position = 0;
  let status = 'playing';
  let remaining;
  let deadline;
  let timer;
  let terminalTimer;
  let actionRunning = true;
  let ownsVoice = false;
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
      if (controller.signal.aborted) return;
      try {
        await request('scenario/playback', entry);
      } catch (error) {
        if (!controller.signal.aborted && version === revision) {
          status = 'failed';
          stopClock();
          clearTimeout(terminalTimer);
          onStatus({ status, checkpoint: error.message, paused: false });
          work.abort();
          closeVoice();
        }
        return;
      }
      if (controller.signal.aborted || version !== revision) return;
      synchronized = true;
      if (status === 'completed' && script.finish === 'retain' && snapshot?.state === 'active') voice.finishReplay();
      if (status === 'playing') {
        for (const resume of resumeWaiters) resume();
        resumeWaiters.clear();
        advance();
      } else if (status === 'waiting' && autoResume) {
        advance();
      }
    });
  }

  function finish(status, detail = null) {
    stopClock();
    clearTimeout(terminalTimer);
    setStatus(status, detail);
    work.abort();
    if (status === 'failed' || script.finish !== 'retain') closeVoice();
  }

  function closeVoice() {
    if (!ownsVoice || snapshot?.state === 'review' ||
        ['pending', 'playing'].includes(snapshot?.handoff?.fallback?.playbackStatus)) return;
    ownsVoice = false;
    voice.hangup();
  }

  function review() {
    if (script.reviewReason !== snapshot.reason || !script.reviewReason || actionRunning) return reportReview();
    const tail = script.steps.slice(position);
    if (tail.some(step => step.run)) return reportReview();
    const context = state();
    if (tail.every(step => step.until?.(context))) {
      finish('completed');
    } else {
      // A review snapshot can arrive before the matching browser playback event.
      stopClock();
      terminalTimer ??= setTimeout(reportReview, terminalAudioGraceMs);
    }
  }

  function reportReview() {
    const step = script.steps[position];
    const detail = snapshot.outcome?.label ?? (failureReasons.has(snapshot.reason) && step
      ? 'The live audio connection ended while waiting for ' + step.expect + '.'
      : 'The call ended before the scenario finished.');
    finish('failed', detail);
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
      if (signal.aborted || status !== 'playing') return;
      if (step.timeoutFailure) finish('failed', step.timeoutFailure);
      else setStatus('waiting', step.expect);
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
    signal.throwIfAborted();
  }

  async function speak(step, url, options = {}) {
    const play = { ...options, signal };
    function prepare() {
      if (step.live && !step.until?.(state())) throw missedLiveCheckpoint;
      if (options.captureReply || options.closingReply) {
        closingCallerCaptionIds = new Set(snapshot?.transcript?.filter(fragment => fragment.speaker === 'caller')
          .map(fragment => fragment.eventId));
      }
      for (const id of output.keys()) retiredOutput.add(id);
      output.clear();
    }
    if (options.speaker === 'operator' || snapshot?.handoff?.status === 'connected') {
      if (!speakAfterHandoff) throw new Error('Simulated handoff audio is unavailable.');
      return speakAfterHandoff(url, {
        ...play,
        async beforePlay() {
          await beforePlay();
          const version = revision;
          return { isCurrent: () => version === revision && status === 'playing' && synchronized, prepare };
        },
      });
    }
    return voice.playScenarioClip(url, {
      ...play,
      async beforePlay() {
        await beforePlay();
        prepare();
      },
    });
  }

  function state() {
    return { snapshot, output: [...output.values()], events, closingCallerCaptionIds };
  }

  function awaitingHandoffReview() {
    return answer && ['missed', 'failed', 'disconnected'].includes(snapshot?.handoff?.status);
  }

  function advance() {
    if (signal.aborted) return;
    if (snapshot?.state === 'review') return review();
    if (!synchronized || actionRunning) return;
    const step = script.steps[position];
    if (status === 'waiting' && autoResume && step?.until?.(state())) setStatus('playing');
    if (status !== 'playing' || !synchronized) return;
    if (!step) return finish('completed');
    const context = { ...state(), signal, request, answer: () => answer?.({ signal }),
      speak: (url, options) => speak(step, url, options),
    };
    if (awaitingHandoffReview()) {
      // The application may still need to play emergency fallback before review.
      stopClock();
      return;
    }
    if (step.until && !step.until(context)) {
      startClock(step);
      return;
    }
    stopClock();
    remaining = undefined;
    position += 1;
    if (!step.run) return advance();
    actionRunning = true;
    // Enter the checkpoint once. Any events during its action are kept for the next step.
    void (async () => {
      try {
        await step.run(context);
      } catch (error) {
        if (!signal.aborted && error === missedLiveCheckpoint) {
          position -= 1;
          setStatus('waiting', step.expect);
        } else if (!signal.aborted && !awaitingHandoffReview()) finish('failed', error.message);
      } finally {
        actionRunning = false;
        advance();
      }
    })();
  }

  return {
    async start(audioContext) {
      if (signal.aborted) return;
      try {
        const alreadyActive = voice.active?.();
        const starting = voice.start({ synthetic: true, audioContext });
        ownsVoice = !alreadyActive;
        const connected = await starting;
        if (signal.aborted) return;
        if (!connected) {
          ownsVoice = false;
          finish('failed', 'Could not start the scenario audio.');
        } else if (script.preload) await voice.preloadScenarioClips(script.preload, signal);
      } catch (error) {
        if (!signal.aborted) finish('failed', error.message);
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
      if (retiredOutput.has(item.id)) return;
      const startedThisTurn = item.state === 'playing' || output.get(item.id)?.startedThisTurn;
      output.set(item.id, { ...item, startedThisTurn });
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
      clearTimeout(terminalTimer);
    },
  };
}

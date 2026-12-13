import { createPauseObserver } from './spf-observations.js';
import { ATLAS_DISCLOSURE, hasMandarinMismatch, matchesLivePrompt, needsVerifiedLiveSpeech, verifiesLiveSpeech } from './spf-live-lines.js';
import { createSpfReplayCapture } from './spf-replay-capture.js';

const sampleMs = 40;
// GPT-Live has no spoken-turn end event. Treat a sustained, measured pause
// as a playback estimate and keep late provider speech evidence in that window.
const outputQuietMs = 1900;
const outputDrainMs = 240;
const spontaneousCaptionToleranceMs = 240;
const spontaneousCaptionLeadMs = 600;
const outputDelayMs = 200;
const outputProofGraceMs = 120;
const outputProofMs = 900;
const outputRecoveryMs = 1800;
const recoveryNoticeMs = 800;
const callerFloorMs = 840;
const hangupDrainMs = 750;
const hangupRequestMs = 2500;

export function createSpfPlaybackTracker(emit) {
  let sequence = 0;
  let segment;
  return {
    sample(audible, time) {
      if (audible) {
        if (!segment) {
          segment = { id: `provider-${++sequence}`, start: time, heard: time };
          emit({ state: 'started', id: segment.id });
        }
        segment.heard = time;
      } else if (segment && time - Math.max(segment.heard, segment.providerSpeech ?? 0) >= outputQuietMs) {
        const { id, start, heard } = segment;
        segment = undefined;
        emit({ state: 'completed', id, durationMs: heard - start + sampleMs });
      }
    },
    noteProviderSpeech(time) {
      if (segment) segment.providerSpeech = time;
    },
    interrupt(reason) {
      if (!segment) return false;
      const { id } = segment;
      segment = undefined;
      emit({ state: 'interrupted', id, reason });
      return id;
    },
    stalled() {
      if (!segment) return false;
      const { id } = segment;
      segment = undefined;
      emit({ state: 'stalled', id, reason: 'media_stall' });
      return id;
    },
    playing: () => Boolean(segment),
    currentId: () => segment?.id,
  };
}

// Associate caption fragments with measured playout. A cue can have its own
// provider segment without settling the authorized application question.
export function createLivePlaybackTracker(current, playback, scenarioOutput) {
  // A spontaneous reply can start before policy settles the caller's captions.
  // Only anchor a contiguous, ungated caption range near the measured onset.
  let spontaneous;
  // A first delta can lead audio by half a second. Require another delta
  // near onset in that case. Replay still uses only measured audio times.
  function checkOnset() {
    if (Math.abs(spontaneous.lastReceipt - spontaneous.start) <= spontaneousCaptionToleranceMs) {
      spontaneous.nearOnset = true;
    }
  }
  const tracker = createSpfPlaybackTracker((event) => {
    if (event.state === 'started' && !current.livePrompt) {
      spontaneous ??= {};
      spontaneous.start = current.context.currentTime * 1000;
      checkOnset();
    } else if (event.state !== 'started') {
      if (event.state === 'completed' && !current.livePrompt && spontaneous?.first &&
          spontaneous.nearOnset && spontaneous.start - spontaneous.receipt <= spontaneousCaptionLeadMs &&
          spontaneous.lastReceipt <= spontaneous.end + spontaneousCaptionToleranceMs && !spontaneous.gated) {
        event.spontaneousReply = true;
        current.replay?.providerTurn(spontaneous.first, spontaneous.last, spontaneous.start, spontaneous.end);
      }
      spontaneous = undefined;
    }
    const prompt = current.livePrompt;
    if (prompt?.requested && event.state === 'started') {
      prompt.segment = event.id;
      prompt.firstAudible = prompt.lastAudible = current.context.currentTime * 1000;
    }
    if (prompt?.segment === event.id && event.state !== 'started') {
      const matched = matchesLivePrompt(prompt, current.nativeText, { final: event.state === 'completed' });
      if (event.state !== 'completed' || matched) {
        current.livePrompt = undefined;
        current.speechIds.add(prompt.id);
        const state = event.state === 'completed' ? 'completed' : event.state;
        let confirmReply;
        // A caption can lead the audio. Record just the measured prefix,
        // without confirming a completed reply or a voice observation.
        if (state === 'interrupted' && prompt.started && prompt.firstCaption && prompt.lastCaption) {
          const cutoff = Math.min(current.context.currentTime * 1000, prompt.lastAudible + sampleMs);
          current.replay?.providerTurn(prompt.firstCaption, prompt.lastCaption, prompt.firstAudible, cutoff, undefined, true);
        }
        if (state === 'completed' && prompt.firstCaption && prompt.lastCaption) {
          confirmReply = current.replay?.providerTurn(prompt.firstCaption, prompt.lastCaption, prompt.firstAudible, prompt.lastAudible + sampleMs, prompt.captionIds);
        }
        if (prompt.started || state === 'completed') {
          if (!prompt.started) void playback(current, {
            id: prompt.id, state: 'started', captionIds: prompt.captionIds,
          }, current.nativeText);
          const completion = playback(current, { id: prompt.id, state, reason: event.reason,
            browserTimeMs: Math.round(performance.now()), captionIds: prompt.captionIds }, current.nativeText);
          // Keep replay timing synchronous, but only qualify the observation
          // once the server has recorded this prompt's completed playback.
          if (typeof confirmReply === 'function') void completion.then(ok => { if (ok) confirmReply(); });
        } else {
          void playback(current, { id: prompt.id, state, reason: event.reason }, current.nativeText);
        }
      } else {
        prompt.segment = undefined;
        prompt.firstCaption = prompt.lastCaption = undefined;
        prompt.captionIds = [];
      }
    }
    void playback(current, event);
    if (event.state !== 'started') current.nativeText = '';
  });

  function caption(event) {
    if (tracker.playing() || !current.local?.startedAt && !current.scenarioClip) {
      current.nativeText += event.delta;
      const id = tracker.currentId();
      if (id) scenarioOutput(current, { id, state: 'started' });
      const prompt = current.livePrompt;
      if (!prompt && event.delta.trim()) {
        spontaneous ??= {};
        spontaneous.first ??= event.event_id;
        spontaneous.lastReceipt = current.context.currentTime * 1000;
        spontaneous.receipt ??= spontaneous.lastReceipt;
        checkOnset();
        spontaneous.last = event.event_id;
        if (current.providerMuted || current.providerNeedsDrain) spontaneous.gated = true;
      }
      if (prompt?.requested && !prompt.captureController && event.delta.trim()) {
        prompt.firstCaption ??= event.event_id;
        prompt.lastCaption = event.event_id;
        if (prompt.captionIds.length < 256) prompt.captionIds.push(event.event_id);
      }
      if (id && prompt?.segment === id && prompt.started) {
        scenarioOutput(current, { id: prompt.id, state: 'started' }, current.nativeText);
      }
      if (id && prompt?.segment === id && !prompt.started && matchesLivePrompt(prompt, current.nativeText)) {
        prompt.started = true;
        void playback(current, { id: prompt.id, state: 'started', captionIds: prompt.captionIds }, current.nativeText);
      }
    }
  }
  function sample(audible, time) {
    tracker.sample(audible, time);
    if (audible && current.livePrompt?.segment) current.livePrompt.lastAudible = current.context.currentTime * 1000;
    if (audible && spontaneous) spontaneous.end = current.context.currentTime * 1000 + sampleMs;
  }
  return { ...tracker, caption, sample };
}

function token() {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((value) => value.toString(16).padStart(2, '0')).join('');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeMeter(context, source) {
  const meter = context.createAnalyser();
  meter.fftSize = 512;
  source.connect(meter);
  const samples = new Float32Array(meter.fftSize);
  return {
    measure() {
      meter.getFloatTimeDomainData(samples);
      const sum = samples.reduce((total, value) => total + value * value, 0);
      return Math.sqrt(sum / samples.length);
    },
    close: () => source.disconnect(meter),
  };
}

function makeProviderOutput(context, stream, capture) {
  const source = context.createMediaStreamSource(stream);
  const delayLine = context.createDelay(outputDelayMs / 1000);
  delayLine.delayTime.value = outputDelayMs / 1000;
  const destination = context.createMediaStreamDestination();
  const gate = context.createGain();
  gate.gain.value = 0;
  // Chromium consumes decoded remote WebRTC audio only while the source
  // track is attached to a playing element. This element stays muted.
  const receiver = new Audio();
  receiver.muted = true;
  receiver.srcObject = stream;
  const input = makeMeter(context, source);
  const output = makeMeter(context, delayLine);
  source.connect(delayLine);
  delayLine.connect(gate);
  gate.connect(destination);
  if (capture) {
    gate.connect(capture.node, 0, 1);
    delayLine.connect(capture.node, 0, 3);
  }
  return { input, output, receiver, gate, stream: destination.stream, routeDisclosure(enabled) {
    if (!capture) return;
    gate.disconnect(capture.node, 0, enabled ? 1 : 2);
    gate.connect(capture.node, 0, enabled ? 2 : 1);
  }, close() {
    receiver.pause();
    receiver.srcObject = null;
    input.close();
    output.close();
    source.disconnect();
    delayLine.disconnect();
    gate.disconnect();
    destination.stream.getTracks().forEach(track => track.stop());
  } };
}

async function gatherIce(peer, signal) {
  if (peer.iceGatheringState === 'complete' || signal.aborted) return;
  await new Promise((resolve) => {
    function finish() {
      clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', changed);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    function changed() {
      if (peer.iceGatheringState === 'complete') finish();
    }
    const timeout = setTimeout(finish, 1700);
    signal.addEventListener('abort', finish, { once: true });
    peer.addEventListener('icegatheringstatechange', changed);
  });
}

export function createSpfCallerVoice({ request, requestForCall = () => request, replayTransport, remoteAudio, disclosureAudio, onStatus, onError, onScenarioOutput }) {
  let run;
  let ending;
  let pendingReplay;

  function muteProvider(current, muted) {
    if (current.providerOutput) current.providerOutput.gate.gain.value = muted ? 0 : 1;
    current.providerMuted = muted;
  }

  function finishReplay(current, cutoffConfirmation) {
    if (!current.replay || current.replayFinished) return current.replayFinished;
    const transport = current.transport;
    const recording = current.replay.finish();
    current.replayFinished = recording;
    pendingReplay = current;
    void recording.then(async body => {
      if (!body || current.replayAbort.signal.aborted) return;
      await cutoffConfirmation;
      await current.posts.catch(() => {});
      if (!current.replayAbort.signal.aborted) await transport.upload(body, current.attempt, current.replayAbort.signal);
    }).catch(() => {}).finally(() => {
      if (pendingReplay === current) pendingReplay = undefined;
    });
    return recording;
  }

  function queued(current, route, body) {
    if (run !== current) return Promise.resolve();
    // Preserve the observed order of playback and interruption events.
    const send = () => {
      const signal = AbortSignal.any([current.postsAbort.signal, AbortSignal.timeout(route === 'offer' ? 34_000 : 5000)]);
      signal.throwIfAborted();
      return current.request(route, { ...body, attempt: current.attempt }, { signal });
    };
    current.posts = current.posts.catch(() => {}).then(send);
    return current.posts;
  }

  function media(run, state, reason, browserTimeMs) {
    return queued(run, 'media', { kind: 'media', state, reason, browserTimeMs }).catch(() => {});
  }

  function scenarioOutput(current, { id, state, spontaneousReply, durationMs }, text) {
    if (!current.synthetic) return;
    const channel = id.startsWith('provider-') ? 'native' : 'local';
    onScenarioOutput?.({
      id, text: text ?? (channel === 'native' ? current.nativeText : current.local?.text),
      channel, ...(spontaneousReply && { spontaneousReply, durationMs }),
      state: ({ started: 'playing', completed: 'ended' })[state] ?? state,
    });
  }

  function playback(current, values, text) {
    // A scenario can hang up synchronously when it sees this completion.
    const { spontaneousReply, ...playout } = values;
    const report = queued(current, 'media', { kind: 'playback', ...playout });
    scenarioOutput(current, values, text);
    return report.then(() => true, () => false);
  }

  function stopLocal(run) {
    if (!run.local) return;
    const item = run.local;
    run.local = undefined;
    item.preparing?.abort();
    if (item.source) {
      item.source.onended = null;
      item.source.stop();
      item.source.disconnect();
      run.replay?.endLocal(item.id);
    } else if (item.utterance) {
      speechSynthesis.cancel();
    }
    if (item.startedAt && item.began) scenarioOutput(run, { id: item.id, state: 'interrupted' }, item.text);
  }

  function clearProvider(run, keepPeer = false) {
    if (run.providerClosed) return;
    run.providerClosed = true;
    clearRecoveryNotice(run);
    clearTimeout(run.disconnectedTimer);
    run.remoteStalled = false;
    run.tracker.interrupt('track_ended');
    if (!keepPeer) run.peer?.close();
    run.providerOutput?.close();
    run.providerOutput = undefined;
    muteProvider(run, true);
    remoteAudio.pause();
    remoteAudio.srcObject = null;
    (run.disclosure ?? disclosureAudio).pause();
  }

  function finish(preserveReplay = false, cutoffConfirmation) {
    if (!preserveReplay) {
      pendingReplay?.replayAbort.abort();
      pendingReplay = undefined;
    }
    if (!run) return;
    const current = run;
    run = undefined;
    if (!preserveReplay) current.replayAbort.abort();
    if (!preserveReplay && !cutoffConfirmation) current.postsAbort.abort();
    stopLocal(current);
    const recording = preserveReplay ? finishReplay(current, cutoffConfirmation) : undefined;
    current.abort.abort();
    clearProvider(current, Boolean(cutoffConfirmation));
    clearInterval(current.sampler);
    clearTimeout(current.disconnectedTimer);
    current.micMeter?.close();
    for (const track of current.microphone?.getTracks() ?? []) {
      track.enabled = false;
      track.stop();
    }
    void Promise.resolve(recording).catch(() => {}).finally(() => current.context?.close().catch(() => {}));
    onStatus();
  }

  function endCall(current, reason, preserveReplay = true) {
    ending = current;
    // Report the final playback interruption before the server cuts off replay.
    current.tracker.interrupt('track_ended');
    const drain = AbortSignal.timeout(hangupDrainMs);
    const cancelPosts = () => current.postsAbort.abort();
    drain.addEventListener('abort', cancelPosts, { once: true });
    const confirmation = current.posts.catch(() => {}).then(() => {
      drain.removeEventListener('abort', cancelPosts);
      return current.request('hangup', { attempt: current.attempt, reason }, {
        keepalive: true, signal: AbortSignal.timeout(hangupRequestMs),
      });
    }).catch(() => {}).finally(() => {
      // Allow the explicit server hangup to win over the transport closing.
      current.peer?.close();
      if (ending === current) ending = undefined;
    });
    finish(preserveReplay, confirmation);
  }

  function disconnectProvider(current, reason) {
    if (run !== current || current.providerClosed || current.providerClosing || current.providerLost) return;
    current.providerLost = true;
    muteProvider(current, true);
    // The server owns the call lifecycle. A late provider track/transport
    // event during takeover must never stop the shared caller microphone.
    void media(current, 'disconnected', reason);
  }

  async function detachProvider(current) {
    if (current.providerClosing || current.providerClosed) return;
    current.providerClosing = true;
    clearRecoveryNotice(current);
    muteProvider(current, true);
    current.tracker.interrupt('track_ended');
    try {
      await current.sender.replaceTrack(null);
    } catch {
      // Closing just the provider peer also guarantees the microphone is detached.
      clearProvider(current);
    }
    if (run === current) void media(current, 'provider_detached');
  }

  function cutProvider(current, now, unheardOutput = false) {
    if (current.interruption) return false;
    const playing = current.tracker.interrupt('local_interruption');
    const id = playing || current.stalledProvider || (unheardOutput && `provider-gate-${++current.gateSequence}`);
    if (!id) return false;
    const gate = { id, blockedAt: now };
    current.interruption = gate;
    current.stalledProvider = undefined;
    muteProvider(current, true);
    if (!playing) {
      void queued(current, 'media', { kind: 'media', state: 'provider_yield', id }).then(result => {
        if (result?.outcome !== 'requested') gate.commandFailed = true;
      }, () => { gate.commandFailed = true; });
      const prompt = current.livePrompt;
      if (prompt?.requested && !prompt.captureController) {
        current.livePrompt = undefined;
        current.speechIds.add(prompt.id);
        void playback(current, { id: prompt.id, state: 'interrupted', reason: 'local_interruption' });
      }
    }
    return true;
  }

  function clearRecoveryNotice(current) {
    if (!current.recoveryNotice) return;
    current.recoveryNotice = false;
    onError('');
    onStatus();
  }

  function showRecoveryNotice(current, gate) {
    if (run !== current || current.interruption !== gate || current.providerClosed || current.providerClosing ||
        current.providerLost || current.micStart !== undefined || current.routineSpeechHeld || current.providerSpeechHeld ||
        current.local || current.recoveryNotice ||
        current.localResponseTurn === current.callerTurn || gate.superseded) return;
    current.recoveryNotice = true;
    onStatus('AI audio unavailable');
    onError('The AI audio did not come through. Your microphone is still connected.');
  }

  function checkProviderGate(current, remoteSignal, now) {
    const gate = current.interruption;
    if (!gate) return;
    const callerOrApplicationSpeaking = current.micStart !== undefined || current.local ||
      current.providerSpeechHeld && !current.livePrompt?.requested;
    if (callerOrApplicationSpeaking || current.remoteStalled || remoteAudio.paused || !current.providerOutput) {
      if (callerOrApplicationSpeaking) gate.blockedAt = now;
      gate.quietSince = undefined;
      gate.proofAt = undefined;
      gate.candidateAt = undefined;
    } else {
      if (!remoteSignal) {
        gate.quietSince ??= now;
      } else if (gate.quietSince !== undefined) {
        // The drain outlasts the delay line. A confirmed candidate can play
        // from its onset without releasing samples from the previous burst.
        if (now - gate.quietSince >= outputDrainMs) gate.candidateAt = now;
        else if (gate.candidateAt === undefined) gate.proofAt = undefined;
        gate.quietSince = undefined;
      }
      if (gate.candidateAt !== undefined) {
        if (now - gate.candidateAt > outputProofGraceMs) {
          gate.candidateAt = undefined;
          gate.proofAt = undefined;
        } else if (now - gate.proofAt <= outputProofMs) {
          current.interruption = undefined;
          current.lastCallerSpeech = -Infinity;
          return;
        }
      }
    }
    if (current.micStart !== undefined || current.providerSpeechHeld ||
        current.localResponseTurn === current.callerTurn || gate.superseded) return;
    if (gate.reportedAt !== undefined) {
      if (now - gate.reportedAt >= recoveryNoticeMs) showRecoveryNotice(current, gate);
    } else if (!current.local && gate.candidateAt === undefined &&
        (gate.failed || gate.commandFailed || now - gate.blockedAt >= outputRecoveryMs)) {
      gate.reportedAt = now;
      void queued(current, 'media', { kind: 'media', state: 'playback_blocked', id: gate.id }).then(result => {
        if (result?.outcome === 'superseded') gate.superseded = true;
        if (result?.outcome === 'unavailable') showRecoveryNotice(current, gate);
      }, () => showRecoveryNotice(current, gate));
    }
  }

  function startMetering(current) {
    current.sampler = setInterval(() => {
      if (current.context.state !== 'running' || !current.disclosed) return;
      const now = Math.round(performance.now());
      const remoteLevel = current.providerOutput?.input.measure() ?? 0;
      const outputLevel = current.providerOutput?.output.measure() ?? 0;
      const remoteSignal = remoteLevel > 0.003;
      if (remoteSignal) current.lastRemoteSignal = now;
      const echoLevel = current.providerMuted ? 0 : outputLevel * 0.65;
      // A scripted clip is one known caller turn, even across gaps within it.
      const micSignal = !current.muted && (current.synthetic
        ? Boolean(current.scenarioClip)
        : (current.micMeter?.measure() ?? 0) > Math.max(0.015, echoLevel));
      if (micSignal) {
        current.lastMicSignal = now;
        current.micStart ??= now;
        if (!current.speaking && now - current.micStart >= 120) {
          current.speaking = true;
          current.callerTurn += 1;
          void media(current, 'speech_started', undefined, current.micStart);
        }
        if (current.speaking) current.lastCallerSpeech = now;
      } else if (now - current.lastMicSignal >= 270) {
        if (current.speaking) void media(current, 'speech_ended');
        current.speaking = false;
        current.micStart = undefined;
        current.barged = false;
      }

      // Brief acknowledgements leave playback alone. Keep transmitting the mic
      // when a sustained caller utterance does deliberately take the floor.
      if (!current.barged && current.speaking && now - current.micStart >= 1150) {
        const livePrompt = current.livePrompt;
        if (livePrompt?.captureController && livePrompt.priority !== 'urgent') {
          current.barged = true;
          livePrompt.captureController.abort();
        }
        const local = current.local;
        if (local?.startedAt && local.priority !== 'urgent') {
          current.barged = true;
          stopLocal(current);
          void playback(current, { id: local.id, state: 'interrupted', reason: 'local_interruption' });
        }
        if (!current.providerClosed && !current.providerClosing && cutProvider(current, now)) current.barged = true;
      }

      const livePrompt = current.livePrompt;
      if (!current.providerClosed && !current.providerClosing && !current.providerLost) {
        const newProviderSegment = !current.tracker.playing();
        const callerHasFloor = newProviderSegment && (current.synthetic ? micSignal : current.speaking ||
          (!current.interruption && now - current.lastCallerSpeech < callerFloorMs));
        const callerMightStart = newProviderSegment && micSignal;
        const applicationHasFloor = current.local?.startedAt || current.local?.priority === 'urgent';
        const verificationOwnsOutput = Boolean(current.livePrompt?.captureController);
        // A known scripted goodbye does not need caption confirmation before
        // Atlas can speak. The caller floor and application audio still take priority.
        const waitingToSpeak = newProviderSegment && !livePrompt?.requested &&
          (livePrompt || current.providerSpeechHeld && !current.scenarioClosingReply);
        if (waitingToSpeak && (remoteSignal || outputLevel > 0.003)) current.providerNeedsDrain = true;
        // A short gap inside suppressed speech is not the end of that reply.
        // Wait out both the decoded audio and captions before opening the gate.
        const drainUntil = current.liveSpeech
          ? Math.max(current.lastRemoteSignal, current.lastProviderCaption ?? -Infinity) + outputQuietMs
          : current.lastRemoteSignal + outputDrainMs;
        if (now >= drainUntil && outputLevel <= 0.003) {
          current.providerNeedsDrain = false;
        }
        if (!verificationOwnsOutput && !waitingToSpeak && (callerHasFloor || applicationHasFloor) && (remoteSignal || outputLevel > 0.003) &&
            !current.remoteStalled && !remoteAudio.paused) {
          cutProvider(current, now, true);
        }
        checkProviderGate(current, remoteSignal, now);
        muteProvider(current, !current.mediaReady || current.remoteStalled || remoteAudio.paused || callerHasFloor || callerMightStart ||
          Boolean(current.interruption || applicationHasFloor || waitingToSpeak || current.providerNeedsDrain || verificationOwnsOutput));
        if (!current.providerMuted && !remoteAudio.paused) {
          const outputSignal = outputLevel > 0.003;
          current.tracker.sample(outputSignal, now);
          if (outputSignal) {
            current.stalledProvider = undefined;
            clearRecoveryNotice(current);
          }
        }
      }

      if (livePrompt && current.livePrompt === livePrompt && !livePrompt.requested && current.mediaReady &&
          !current.providerClosed && !current.providerClosing && !current.providerLost && !current.remoteStalled &&
          !remoteAudio.paused && (!current.routineSpeechHeld || livePrompt.priority === 'urgent' && !livePrompt.deferDuringCallerTurn) &&
          !micSignal && current.micStart === undefined && !current.tracker.playing() &&
          !current.providerNeedsDrain && outputLevel <= 0.003 &&
          (current.synthetic || now - current.lastCallerSpeech >= callerFloorMs) &&
          now - current.lastRemoteSignal >= outputDrainMs) {
        livePrompt.requested = true;
        // The preceding audio has drained. Keep edits and handoff instructions
        // tied to this command rather than reopening the old interruption.
        current.nativeText = '';
        current.providerNeedsDrain = false;
        current.interruption = undefined;
        const verified = needsVerifiedLiveSpeech(livePrompt.id);
        if (verified) {
          livePrompt.captureController = new AbortController();
          muteProvider(current, true);
        } else {
          // Open playout before explicitly asking GPT-Live to start.
          muteProvider(current, false);
        }
        const dispatch = verified
          ? playVerifiedLiveLine(current, livePrompt, livePrompt.captureController.signal)
          : queued(current, 'media', { kind: 'live-speech', id: livePrompt.id });
        void dispatch.catch(() => {
          if (current.livePrompt !== livePrompt) return;
          current.livePrompt = undefined;
          current.speechIds.add(livePrompt.id);
          const interrupted = livePrompt.captureController?.signal.aborted;
          void playback(current, { id: livePrompt.id, state: interrupted ? 'interrupted' : 'stalled',
            reason: interrupted ? 'local_interruption' : 'audio_unavailable' });
          if (!interrupted) {
            // Drain the failed response before another capture can begin.
            current.providerNeedsDrain = true;
            current.recoveryNotice = true;
            onError('Atlas could not verify the spoken guidance.');
          }
        });
      }

      if (current.local && !current.local.startedAt) {
        const urgent = current.local.priority === 'urgent';
        const held = current.local.deferDuringCallerTurn && current.routineSpeechHeld ||
          current.local.requiresHealthyInput && (current.muted || current.remoteStalled);
        if (urgent || (!held && current.micStart === undefined && (current.local.preemptProvider ||
            !current.tracker.playing() &&
            (current.providerClosed || current.providerClosing || current.interruption || now - current.lastRemoteSignal > 400)))) {
          playLocal(current, current.local);
        }
      }
    }, sampleMs);
  }

  function beginLocal(current, item, browserSpeech = false) {
    if (run !== current || current.local !== item) return;
    current.speechIds.add(item.id);
    item.began = true;
    item.callerTurn = current.callerTurn;
    const unrecorded = browserSpeech && current.replay && !current.replayFinished;
    if (unrecorded) current.replay.noteUnrecordedApplicationAudio();
    void playback(current, { id: item.id, state: 'started', ...(unrecorded && { unrecorded: true }) });
  }

  function completeLocal(current, item) {
    if (run !== current || current.local !== item) return;
    current.local = undefined;
    current.replay?.endLocal(item.id);
    if (item.callerTurn !== undefined && !item.id.startsWith('recovery:')) {
      current.localResponseTurn = item.callerTurn;
      clearRecoveryNotice(current);
    }
    const browserTimeMs = Math.round(performance.now());
    void playback(current, { id: item.id, state: 'completed', browserTimeMs, durationMs: browserTimeMs - item.startedAt }, item.text);
  }

  function playLocal(current, item) {
    if (item.preparing) return;
    if (!current.providerClosed && !current.providerClosing && (item.priority === 'urgent' || item.preemptProvider || current.stalledProvider)) {
      cutProvider(current, performance.now());
    }
    if (!item.buffer || !current.applicationOutput) {
      speakInBrowser(current, item);
      return;
    }
    const source = current.context.createBufferSource();
    source.buffer = item.buffer;
    source.connect(current.applicationOutput);
    item.source = source;
    item.startedAt = Math.round(performance.now());
    muteProvider(current, true);
    current.replay?.startLocal(item.id);
    source.onended = () => {
      source.disconnect();
      completeLocal(current, item);
    };
    source.start();
    beginLocal(current, item);
  }

  function speakInBrowser(current, item) {
    if (!('speechSynthesis' in globalThis)) {
      current.speechIds.add(item.id);
      current.local = undefined;
      void playback(current, { id: item.id, state: 'stalled', reason: 'audio_unavailable' });
      return;
    }
    const voice = speechSynthesis.getVoices().find((candidate) => candidate.localService && /^en[-_]/i.test(candidate.lang));
    if (!voice) {
      current.speechIds.add(item.id);
      current.local = undefined;
      void playback(current, { id: item.id, state: 'stalled', reason: 'audio_unavailable' });
      onError('The browser has no local English voice for approved guidance.');
      return;
    }
    const utterance = new SpeechSynthesisUtterance(item.text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = 0.98;
    item.startedAt = Math.round(performance.now());
    item.utterance = utterance;
    muteProvider(current, true);
    // Browser speech plays outside the Web Audio recording graph.
    utterance.onstart = () => beginLocal(current, item, true);
    utterance.onend = () => completeLocal(current, item);
    const stall = () => {
      if (run !== current || current.local !== item) return;
      current.speechIds.add(item.id);
      current.local = undefined;
      void playback(current, { id: item.id, state: 'stalled', reason: 'audio_unavailable' });
    };
    utterance.onerror = stall;
    try {
      speechSynthesis.speak(utterance);
    } catch {
      stall();
    }
  }

  async function disclose(current) {
    const disclosure = current.disclosure ?? disclosureAudio;
    const complete = new Promise((resolve, reject) => {
      disclosure.addEventListener('ended', resolve, { once: true, signal: current.abort.signal });
      disclosure.addEventListener('error', () => reject(new Error('Could not play the AI disclosure.')), { once: true, signal: current.abort.signal });
      current.abort.signal.addEventListener('abort', () => reject(new Error('Call cancelled.')), { once: true });
    });
    const start = performance.now();
    // A media element can be connected to one AudioContext over its lifetime.
    // Use a fresh element for each recorded call and keep the original fallback.
    current.replay?.startLocal('demo-disclosure');
    // Attach both handlers immediately so a missing audio asset can never leave
    // the disclosure promise unhandled.
    await Promise.all([
      disclosure.play().then(() => playback(current, { id: 'demo-disclosure', state: 'started' })),
      complete,
    ]);
    current.replay?.endLocal('demo-disclosure');
    await playback(current, { id: 'demo-disclosure', state: 'completed', durationMs: Math.round(performance.now() - start) });
    current.disclosed = true;
  }

  async function streamScenarioDisclosure(current) {
    const id = 'demo-disclosure';
    const signal = AbortSignal.any([current.abort.signal, AbortSignal.timeout(24_000)]);
    while (!current.providerOutput || remoteAudio.paused) {
      signal.throwIfAborted();
      await delay(sampleMs);
    }
    const output = current.providerOutput;
    let firstVoiceAt;
    let lastVoiceAt;
    let sampler;
    let cancel;
    output.routeDisclosure(true);
    muteProvider(current, false);
    try {
      const complete = new Promise((resolve, reject) => {
        cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        sampler = setInterval(() => {
          const now = performance.now();
          if (output.output.measure() > 0.003) {
            lastVoiceAt = now;
            if (firstVoiceAt === undefined) {
              firstVoiceAt = now;
              current.replay?.startLocal(id, current.context.currentTime * 1000 - sampleMs);
              onStatus('Playing the AI disclosure…');
              void playback(current, { id, state: 'started' });
            }
          } else if (firstVoiceAt !== undefined &&
              now - Math.max(lastVoiceAt, current.lastProviderCaption ?? -Infinity) >= outputQuietMs) {
            resolve();
          }
        }, sampleMs);
      });
      await Promise.all([queued(current, 'media', { kind: 'live-speech', id }), complete]);
    } finally {
      clearInterval(sampler);
      signal.removeEventListener('abort', cancel);
      muteProvider(current, true);
      if (current.providerOutput === output) output.routeDisclosure(false);
      current.replay?.endLocal(id);
    }
    current.nativeText = '';
    await playback(current, { id, state: 'completed', durationMs: Math.round(lastVoiceAt - firstVoiceAt + sampleMs) });
    current.disclosed = true;
  }

  async function playVerifiedLiveLine(current, item, abortSignal) {
    const opening = item.id === 'demo-disclosure';
    const callSignal = AbortSignal.any([current.abort.signal, ...(abortSignal ? [abortSignal] : [])]);
    // Leave time for one fresh capture of the short station question.
    const firstStation = /^lost-form-station:\d+:zh$/.test(item.id);
    const timeoutMs = opening ? 24_000 : firstStation ? 12_000 : 32_000;
    const signal = AbortSignal.any([callSignal, AbortSignal.timeout(timeoutMs)]);
    const pause = () => delay(sampleMs);
    while (!current.providerOutput || remoteAudio.paused) {
      signal.throwIfAborted();
      await pause();
    }
    const recorder = new MediaRecorder(current.providerOutput.receiver.srcObject);
    const chunks = [];
    const recording = new Promise(resolve => {
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
    });
    current.checkedCaption = '';
    const captureStartedAt = performance.now();
    recorder.start();
    let caption;
    let firstVoiceAt;
    try {
      await queued(current, 'media', { kind: 'live-speech', id: item.id });
      let heardAt;
      while (heardAt === undefined || performance.now() - heardAt < 800 ||
          !verifiesLiveSpeech(item.id, item.text, current.checkedCaption)) {
        signal.throwIfAborted();
        if (current.providerOutput?.input.measure() > 0.003) {
          heardAt = performance.now();
          firstVoiceAt ??= heardAt;
        } else if (heardAt !== undefined &&
            performance.now() - Math.max(heardAt, current.lastProviderCaption ?? -Infinity) >= outputQuietMs &&
            hasMandarinMismatch(item.id, item.text, current.checkedCaption)) {
          throw new Error('The spoken guidance did not match the approved line.');
        }
        await pause();
      }
      caption = current.checkedCaption;
    } finally {
      current.checkedCaption = undefined;
      recorder.stop();
    }
    const clip = await current.context.decodeAudioData(await (await recording).arrayBuffer());
    signal.throwIfAborted();
    const source = current.context.createBufferSource();
    source.buffer = clip;
    source.connect(current.applicationOutput ?? current.context.destination);
    const stop = () => source.stop();
    const complete = new Promise(resolve => { source.onended = resolve; });
    callSignal.addEventListener('abort', stop, { once: true });
    if (opening) onStatus('Playing the AI disclosure…');
    current.replay?.startLocal(item.id);
    const started = performance.now();
    clearRecoveryNotice(current);
    source.start(0, Math.max(0, (firstVoiceAt - captureStartedAt - 300) / 1000));
    try {
      await playback(current, { id: item.id, state: 'started' }, caption);
      await complete;
      callSignal.throwIfAborted();
    } finally {
      callSignal.removeEventListener('abort', stop);
      source.disconnect();
      current.replay?.endLocal(item.id);
    }
    current.speechIds.add(item.id);
    if (!opening) current.livePrompt = undefined;
    current.nativeText = '';
    await playback(current, { id: item.id, state: 'completed',
      durationMs: Math.round(performance.now() - started), browserTimeMs: Math.round(performance.now()) }, caption);
    if (opening) current.disclosed = true;
  }

  async function start({ synthetic = false, audioContext } = {}) {
    if (run || ending && !synthetic) return false;
    if ((!synthetic && !navigator.mediaDevices?.getUserMedia) || !globalThis.RTCPeerConnection) {
      const error = new Error(synthetic ? 'This browser cannot start scenario audio.' : 'This browser needs a secure page and microphone access.');
      onError(error.message);
      if (synthetic) throw error;
      return false;
    }
    const current = {
      speechIds: new Set(),
      attempt: token(), request: requestForCall(), posts: Promise.resolve(), postsAbort: new AbortController(),
      abort: new AbortController(), replayAbort: new AbortController(),
      transport: replayTransport?.(), muted: false, synthetic, nativeText: '', seenNativeCaptions: new Set(),
      scenarioClips: new Map(), scenarioClipNumber: 0,
      lastMicSignal: -Infinity, lastCallerSpeech: -Infinity, lastRemoteSignal: -Infinity, gateSequence: 0, callerTurn: 0,
    };
    current.tracker = createLivePlaybackTracker(current, playback, scenarioOutput);
    run = current;
    onError('');
    onStatus(synthetic ? 'Preparing scenario audio…' : 'Requesting microphone…');
    try {
      current.context = audioContext ?? new AudioContext();
      if (synthetic) {
        if (current.context.state !== 'running') throw new Error('The browser blocked the scenario audio.');
        current.syntheticInput = current.context.createMediaStreamDestination();
        // WebRTC needs packets to prove both tracks work while the script is
        // silent. A connected zero-valued source keeps the streams rendering.
        current.syntheticSilence = current.context.createConstantSource();
        current.syntheticSilence.offset.value = 0;
        current.syntheticSilence.connect(current.syntheticInput);
        current.syntheticSilence.start();
      } else {
        void current.context.resume().catch(() => {});
      }
      const microphone = synthetic ? current.syntheticInput.stream : await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (run !== current) {
        microphone.getTracks().forEach((track) => track.stop());
        return;
      }
      current.microphone = microphone;
      const track = microphone.getAudioTracks()[0];
      track.enabled = false;
      for (const name of ['mute', 'unmute']) {
        track.addEventListener(name, () => current.replay?.interruptObservation(), { signal: current.abort.signal });
      }
      track.addEventListener('ended', () => {
        if (run !== current) return;
        onError('The microphone disconnected.');
        if (current.offered) endCall(current, 'track_ended');
        else finish();
      }, { signal: current.abort.signal });
      const microphoneSource = current.context.createMediaStreamSource(microphone);
      current.micMeter = makeMeter(current.context, microphoneSource);
      if (current.transport && current.context.audioWorklet) {
        try {
          const observer = createPauseObserver((measurement, signal) =>
            current.request('media', { kind: 'pause', attempt: current.attempt, ...measurement }, { signal }), current.abort.signal);
          current.replay = await createSpfReplayCapture(current.context, current.replayAbort.signal, observer);
        } catch { /* Continue the call when this browser cannot capture replay. */ }
        if (run !== current) return;
      }
      if (current.transport && current.context.createMediaElementSource) {
        current.applicationOutput = current.context.createGain();
        current.applicationOutput.connect(current.context.destination);
        if (current.replay) {
          current.applicationOutput.connect(current.replay.node, 0, 2);
          microphoneSource.connect(current.replay.node, 0, 0);
        }
      }
      const peer = current.peer = new RTCPeerConnection();
      current.sender = peer.addTrack(track, microphone);
      const channel = peer.createDataChannel('oai-events');
      channel.addEventListener('close', () => {
        reportPrimary('data_channel_closed');
        disconnectProvider(current, 'track_ended');
      });
      let providerStarted;
      const started = new Promise((resolve) => { providerStarted = resolve; });
      channel.addEventListener('message', ({ data }) => {
        let event;
        try { event = JSON.parse(data); } catch { return; }
        if (event?.type === 'session.started') providerStarted(true);
        if (event?.type === 'session.output_transcript.delta') {
          const now = performance.now();
          current.tracker.noteProviderSpeech(now);
          current.lastProviderCaption = now;
          if (current.liveSpeech && current.disclosed && current.providerMuted && !current.livePrompt?.requested &&
              (current.livePrompt || current.providerSpeechHeld && !current.scenarioClosingReply)) {
            current.providerNeedsDrain = true;
          }
          if ((synthetic || current.liveSpeech) && typeof event.delta === 'string' && !current.seenNativeCaptions.has(event.event_id)) {
            current.seenNativeCaptions.add(event.event_id);
            if (current.checkedCaption !== undefined) current.checkedCaption += event.delta;
            current.tracker.caption(event);
          }
        }
        if (current.checkedCaption === undefined &&
            (event?.type === 'session.input_transcript.delta' || event?.type === 'session.output_transcript.delta')) {
          current.replay?.caption(event.event_id, event.type === 'session.input_transcript.delta');
        }
      });
      peer.addEventListener('track', ({ track: audioTrack }) => {
        if (run !== current || current.providerClosed || current.providerClosing) return;
        audioTrack.addEventListener('ended', () => {
          reportPrimary('remote_track_ended');
          disconnectProvider(current, 'track_ended');
        }, { signal: current.abort.signal });
        const stream = new MediaStream([audioTrack]);
        muteProvider(current, true);
        current.providerOutput?.close();
        try {
          current.providerOutput = makeProviderOutput(current.context, stream, current.replay);
        } catch {
          onError('The browser could not prepare call audio.');
          disconnectProvider(current, 'audio_unavailable');
          return;
        }
        const { receiver } = current.providerOutput;
        observeProviderElement(receiver);
        remoteAudio.srcObject = current.providerOutput.stream;
        Promise.all([receiver.play(), remoteAudio.play()]).then(() => {
          // The element plays a silent stream until the post-delay gate opens.
          if (run === current && current.providerOutput?.receiver === receiver) remoteAudio.muted = false;
        }).catch(() => {
          if (run !== current) return;
          onError('The browser blocked the call audio.');
          disconnectProvider(current, 'audio_unavailable');
        });
      });
      function reportPrimary(state) {
        if (run === current) void queued(current, 'media', { kind: 'primary', state }).catch(() => {});
      }
      peer.addEventListener('connectionstatechange', () => {
        if (['connected', 'failed', 'disconnected'].includes(peer.connectionState)) reportPrimary(peer.connectionState);
        clearTimeout(current.disconnectedTimer);
        if (peer.connectionState === 'failed') disconnectProvider(current, 'track_ended');
        if (peer.connectionState === 'disconnected') {
          current.disconnectedTimer = setTimeout(() => disconnectProvider(current, 'media_stall'), 4000);
        }
      });
      function observeProviderElement(element) {
        for (const name of ['waiting', 'stalled']) {
          element.addEventListener(name, () => {
            if (!current.mediaReady || current.providerClosed || current.providerClosing || remoteAudio.paused) return;
            current.remoteStalled = true;
            current.replay?.interruptObservation();
            const stopped = current.tracker.stalled();
            if (stopped) current.stalledProvider = stopped;
            muteProvider(current, true);
            void media(current, 'stalled', 'media_stall');
          }, { signal: current.abort.signal });
        }
        element.addEventListener('playing', () => {
          if (!current.remoteStalled || current.providerClosed || current.providerClosing) return;
          current.remoteStalled = false;
          void media(current, 'recovered');
        }, { signal: current.abort.signal });
      }
      observeProviderElement(remoteAudio);

      onStatus('Connecting to Atlas…');
      await peer.setLocalDescription(await peer.createOffer());
      await gatherIce(peer, current.abort.signal);
      if (run !== current) return;
      current.offered = true;
      current.replay?.offered();
      const response = await queued(current, 'offer', { sdp: peer.localDescription.sdp });
      if (run !== current) return;
      current.liveSpeech = response.liveSpeech === true;
      if (current.liveSpeech && synthetic) track.enabled = true;
      if (!current.liveSpeech && current.applicationOutput) {
        current.disclosure = new Audio(disclosureAudio.currentSrc || disclosureAudio.src);
        current.context.createMediaElementSource(current.disclosure).connect(current.applicationOutput);
      }
      await peer.setRemoteDescription({ type: 'answer', sdp: response.sdp });
      if (run !== current) return;
      onStatus(current.liveSpeech ? 'Preparing the AI disclosure…' : 'Playing the AI disclosure…');
      if (!current.liveSpeech) await disclose(current);
      if (run !== current) return;
      if (!await Promise.race([started, delay(8000).then(() => false)])) {
        throw new Error('GPT-Live did not finish connecting.');
      }
      if (run !== current) return;
      if (current.liveSpeech) {
        if (synthetic) await streamScenarioDisclosure(current);
        else await playVerifiedLiveLine(current, { id: 'demo-disclosure', text: ATLAS_DISCLOSURE });
      }
      if (run !== current) return;
      await queued(current, 'media', { kind: 'media', state: 'connected' });
      if (run !== current) return;
      current.mediaReady = true;
      track.enabled = !current.muted;
      startMetering(current);
      onStatus();
      return true;
    } catch (error) {
      if (run !== current) return false;
      onError(error.name === 'NotAllowedError' ? 'Allow microphone access to start the call.' : error.message || 'Could not start the voice call.');
      if (current.offered) endCall(current, 'audio_unavailable', false);
      else finish();
      if (synthetic) throw error;
      return false;
    }
  }

  async function loadScenarioClip(current, url, signal) {
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const response = await fetch(url, { signal: requestSignal });
    if (!response.ok) throw new Error('Could not load the scenario caller clip.');
    return current.context.decodeAudioData(await response.arrayBuffer());
  }

  async function preloadScenarioClips(urls, signal) {
    const current = run;
    if (!current?.synthetic) return;
    await Promise.all(urls.map(async url => {
      const buffer = await loadScenarioClip(current, url, signal);
      signal.throwIfAborted();
      current.scenarioClips.set(url, buffer);
    }));
  }

  function scenarioOperatorMicrophone() {
    if (!run?.synthetic || !run.mediaReady) throw new Error('The simulated operator audio is unavailable.');
    if (!run.syntheticOperator) {
      run.syntheticOperator = run.context.createMediaStreamDestination();
      run.syntheticSilence.connect(run.syntheticOperator);
    }
    return run.syntheticOperator.stream;
  }

  async function playScenarioClip(url, { signal, beforePlay, id, speaker, closingReply = false } = {}) {
    const current = run;
    if (!current?.synthetic || !current.mediaReady) throw new Error('The scenario audio connection is unavailable.');
    if (current.scenarioClip || current.scenarioOperatorClip) throw new Error('A scenario clip is already playing.');
    const active = AbortSignal.any([current.abort.signal, ...(signal ? [signal] : [])]);
    const buffer = current.scenarioClips.get(url) ?? await loadScenarioClip(current, url, active);
    let checkStart;
    do {
      checkStart = await beforePlay?.();
      active.throwIfAborted();
    } while (checkStart?.() === false);
    if (current.context.state !== 'running') throw new Error('The scenario audio is suspended.');
    if (!current.tracker.playing()) current.nativeText = '';
    const source = current.context.createBufferSource();
    source.buffer = buffer;
    if (speaker === 'operator') {
      if (!current.syntheticOperator?.stream.getAudioTracks().some(track => track.readyState === 'live')) {
        throw new Error('The simulated operator audio ended.');
      }
      source.connect(current.syntheticOperator);
      if (current.replay) source.connect(current.replay.node, 0, 2);
    } else {
      current.scenarioClosingReply = false;
      source.connect(current.syntheticInput);
      // Before takeover there is no human receiver to monitor the caller.
      if (!id) source.connect(current.context.destination);
    }
    const playing = speaker === 'operator' ? 'scenarioOperatorClip' : 'scenarioClip';
    const replayId = id ?? `caller-clip:${++current.scenarioClipNumber}`;
    current[playing] = source;
    try {
      await new Promise((resolve, reject) => {
        const cancel = () => {
          current.replay?.interruptObservation();
          source.stop();
          reject(active.reason);
        };
        active.addEventListener('abort', cancel, { once: true });
        source.onended = () => {
          active.removeEventListener('abort', cancel);
          resolve();
        };
        current.replay?.startLocal(replayId);
        source.start();
        // A scheduled caller clip takes the floor immediately. Only real
        // microphone input needs the sustained-speech check for backchannels.
        if (speaker !== 'operator' && current.tracker.playing() && !current.providerClosed && !current.providerClosing) {
          current.barged = cutProvider(current, Math.round(performance.now()));
        }
      });
      return Math.round(buffer.duration * 1000);
    } finally {
      source.disconnect();
      current.replay?.endLocal(replayId);
      current[playing] = undefined;
      if (speaker !== 'operator') {
        current.lastMicSignal = -Infinity;
        current.scenarioClosingReply = closingReply && !active.aborted;
      }
    }
  }

  function setMuted(next) {
    if (!run?.microphone) return;
    if (run.muted !== next) run.replay?.interruptObservation();
    run.muted = next;
    for (const track of run.microphone.getAudioTracks()) track.enabled = run.mediaReady && !next;
    void media(run, next ? 'muted' : 'unmuted');
  }

  return {
    start,
    playScenarioClip,
    scenarioOperatorMicrophone,
    preloadScenarioClips,
    finish,
    setMuted,
    active: () => Boolean(run),
    microphone: () => run?.microphone ?? null,
    finishReplay: cutoffConfirmation => { if (run) void finishReplay(run, cutoffConfirmation); },
    update(snapshot) {
      if (!run) return;
      if (snapshot.state === 'review' || snapshot.state === 'reset') {
        if (run.providerLost && ['track_ended', 'media_stall', 'sideband_lost', 'provider_closed'].includes(snapshot.reason)) {
          onError('The GPT-Live audio connection ended.');
        }
        finish(snapshot.state === 'review');
        return;
      }
      if (snapshot.providerState === 'closing') void detachProvider(run);
      if (snapshot.providerState === 'closed') clearProvider(run);
      const gate = run.interruption;
      if (gate) {
        gate.failed = gate.id === snapshot.failedProviderYield;
        const start = gate.id === snapshot.freshProviderSpeech ? snapshot.freshProviderStart : undefined;
        if (gate.proofStart !== start) {
          gate.proofStart = start;
          gate.proofAt = start !== undefined && (gate.quietSince !== undefined || gate.candidateAt !== undefined) ? Math.round(performance.now()) : undefined;
        }
      }
      const speech = snapshot.speech;
      run.routineSpeechHeld = snapshot.routineSpeechHeld;
      run.providerSpeechHeld = snapshot.providerSpeechHeld;
      if (snapshot.liveSpeech) {
        if (run.livePrompt && run.livePrompt.id !== speech?.id) {
          const { requested, captureController } = run.livePrompt;
          run.livePrompt = undefined;
          captureController?.abort();
          if (requested && !captureController) cutProvider(run, Math.round(performance.now()), true);
        }
        if (speech?.id && !run.livePrompt && !run.speechIds.has(speech.id)) run.livePrompt = { ...speech, captionIds: [] };
        return;
      }
      const holdingUnheard = run.routineSpeechHeld && run.local?.deferDuringCallerTurn &&
        run.local.startedAt && !run.speechIds.has(run.local.id);
      if (run.local?.id === speech?.id && !holdingUnheard) return;
      if (run.local) stopLocal(run);
      if (speech?.id && !run.speechIds.has(speech.id)) {
        const current = run;
        const item = current.local = { ...speech };
        if (current.transport && current.applicationOutput) {
          const abort = item.preparing = new AbortController();
          const signal = AbortSignal.any([current.abort.signal, abort.signal, AbortSignal.timeout(3000)]);
          void current.transport.speech(item.id, current.attempt, signal).then(bytes => {
            if (!signal.aborted) return current.context.decodeAudioData(bytes);
          }).then(buffer => { item.buffer = buffer; }).catch(() => {}).finally(() => {
            item.preparing = undefined;
          });
        }
      }
    },
    hangup(keepalive = false) {
      if (keepalive) {
        const current = run ?? ending;
        if (current?.offered) {
          const reason = current === run ? 'page_closed' : undefined;
          void current.request('hangup', { attempt: current.attempt, reason }, { keepalive: true }).catch(() => {});
        }
        finish();
      } else if (run?.offered) {
        endCall(run);
      } else if (run) {
        finish();
      }
    },
  };
}

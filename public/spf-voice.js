const sampleMs = 40;
// GPT-Live has no spoken-turn end event. Treat a sustained, measured pause
// as a playback estimate and keep late provider speech evidence in that window.
const outputQuietMs = 1900;
const outputDrainMs = 240;
const outputProofMs = 900;
const outputRecoveryMs = 1800;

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
  };
}

function token() {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((value) => value.toString(16).padStart(2, '0')).join('');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeMeter(context, stream) {
  const source = context.createMediaStreamSource(stream);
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
    close: () => source.disconnect(),
  };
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

export function createSpfCallerVoice({ request, remoteAudio, disclosureAudio, onStatus, onError }) {
  let run;

  function queued(run, route, body, options) {
    // Preserve the observed ordering of connected, playback and interruption
    // events across requests even if the server answers some requests slowly.
    const send = () => request(route, { ...body, attempt: run.attempt }, options);
    run.posts = run.posts.catch(() => {}).then(send);
    return run.posts;
  }

  function media(run, state, reason) {
    return queued(run, 'media', { kind: 'media', state, reason }).catch(() => {});
  }

  function playback(run, values) {
    return queued(run, 'media', { kind: 'playback', ...values }).catch(() => {});
  }

  function stopLocal(run) {
    if (!run.local) return;
    run.local = undefined;
    speechSynthesis.cancel();
  }

  function clearProvider(run) {
    if (run.providerClosed) return;
    run.providerClosed = true;
    clearTimeout(run.disconnectedTimer);
    run.remoteStalled = false;
    run.tracker.interrupt('track_ended');
    run.peer?.close();
    run.remoteMeter?.close();
    run.remoteMeter = undefined;
    remoteAudio.muted = true;
    remoteAudio.pause();
    remoteAudio.srcObject = null;
    disclosureAudio.pause();
  }

  function finish() {
    if (!run) return;
    const current = run;
    run = undefined;
    current.abort.abort();
    stopLocal(current);
    clearProvider(current);
    clearInterval(current.sampler);
    clearTimeout(current.disconnectedTimer);
    current.micMeter?.close();
    for (const track of current.microphone?.getTracks() ?? []) track.stop();
    void current.context?.close().catch(() => {});
    onStatus();
  }

  function disconnectProvider(current, reason) {
    if (run !== current || current.providerClosed || current.providerClosing || current.providerLost) return;
    current.providerLost = true;
    remoteAudio.muted = true;
    // The server owns the call lifecycle. A late provider track/transport
    // event during takeover must never stop the shared caller microphone.
    void media(current, 'disconnected', reason);
  }

  async function detachProvider(current) {
    if (current.providerClosing || current.providerClosed) return;
    current.providerClosing = true;
    remoteAudio.muted = true;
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
    current.interruption = { id, blockedAt: now };
    current.stalledProvider = undefined;
    remoteAudio.muted = true;
    if (!playing) void queued(current, 'media', { kind: 'media', state: 'provider_yield', id }).catch(() => {});
    return true;
  }

  function checkProviderGate(current, remoteSignal, now) {
    const gate = current.interruption;
    if (!gate) return;
    if (current.micStart !== undefined || current.local) {
      gate.blockedAt = now;
      gate.quietSince = undefined;
      gate.proofAt = undefined;
      return;
    }
    if (current.remoteStalled || remoteAudio.paused || !current.remoteMeter) {
      gate.quietSince = undefined;
      gate.proofAt = undefined;
    } else if (!remoteSignal) {
      gate.quietSince ??= now;
    } else {
      // Stay muted through any burst that began before we had both a drain
      // and evidence of new provider output. Transcript timing alone cannot
      // identify what is currently coming out of the WebRTC audio track.
      if (now - gate.quietSince >= outputDrainMs && now - gate.proofAt <= outputProofMs) {
        current.interruption = undefined;
        return;
      }
      gate.quietSince = undefined;
      gate.proofAt = undefined;
    }
    if (!gate.reported && (gate.failed || now - gate.blockedAt >= outputRecoveryMs)) {
      gate.reported = true;
      void queued(current, 'media', { kind: 'media', state: 'playback_blocked', id: gate.id }).catch(() => {
        if (run === current && current.interruption === gate) {
          onError('The AI audio did not come through. Your microphone is still connected.');
        }
      });
    }
  }

  function startMetering(current) {
    current.sampler = setInterval(() => {
      if (current.context.state !== 'running' || !current.disclosed) return;
      const now = Math.round(performance.now());
      const remoteLevel = current.remoteMeter?.measure() ?? 0;
      const remoteSignal = remoteLevel > 0.003;
      if (remoteSignal) current.lastRemoteSignal = now;
      const echoLevel = remoteAudio.muted ? 0 : remoteLevel * 0.65;
      const micSignal = !current.muted && (current.micMeter?.measure() ?? 0) > Math.max(0.015, echoLevel);
      if (micSignal) {
        current.lastMicSignal = now;
        current.micStart ??= now;
        if (!current.speaking && now - current.micStart >= 120) {
          current.speaking = true;
          void media(current, 'speech_started');
        }
      } else if (now - current.lastMicSignal >= 270) {
        if (current.speaking) void media(current, 'speech_ended');
        current.speaking = false;
        current.micStart = undefined;
        current.barged = false;
      }

      // Brief acknowledgements leave playback alone. Keep transmitting the mic
      // when a sustained caller utterance does deliberately take the floor.
      if (!current.barged && current.speaking && now - current.micStart >= 1150) {
        const local = current.local;
        if (local?.startedAt && local.priority !== 'urgent') {
          current.barged = true;
          stopLocal(current);
          void playback(current, { id: local.id, state: 'interrupted', reason: 'local_interruption' });
        }
        if (!current.providerClosed && !current.providerClosing && cutProvider(current, now)) current.barged = true;
      }

      if (!current.providerClosed && !current.providerClosing && !current.providerLost) {
        const callerHasFloor = current.speaking && !current.tracker.playing();
        const applicationHasFloor = current.local?.startedAt || current.local?.priority === 'urgent';
        if ((callerHasFloor || applicationHasFloor) && remoteSignal && !current.remoteStalled && !remoteAudio.paused) {
          cutProvider(current, now, true);
        }
        checkProviderGate(current, remoteSignal, now);
        remoteAudio.muted = !current.mediaReady || current.remoteStalled || callerHasFloor ||
          Boolean(current.interruption || applicationHasFloor);
        if (!remoteAudio.muted && !remoteAudio.paused) {
          current.tracker.sample(remoteSignal, now);
          if (remoteSignal) current.stalledProvider = undefined;
        }
      }

      if (current.local && !current.local.startedAt) {
        const urgent = current.local.priority === 'urgent';
        const held = current.local.deferDuringCallerTurn && current.routineSpeechHeld;
        if (urgent || (!held && !current.tracker.playing() && current.micStart === undefined &&
            (current.providerClosed || current.providerClosing || current.interruption || now - current.lastRemoteSignal > 400))) {
          playLocal(current, current.local);
        }
      }
    }, sampleMs);
  }

  function playLocal(current, item) {
    if (!('speechSynthesis' in globalThis)) {
      current.speechIds.add(item.id);
      current.local = undefined;
      void playback(current, { id: item.id, state: 'stalled', reason: 'audio_unavailable' });
      return;
    }
    if (!current.providerClosed && !current.providerClosing && (item.priority === 'urgent' || current.stalledProvider)) {
      cutProvider(current, performance.now());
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
    remoteAudio.muted = true;
    utterance.onstart = () => {
      if (run !== current || current.local !== item) return;
      current.speechIds.add(item.id);
      void playback(current, { id: item.id, state: 'started' });
    };
    utterance.onend = () => {
      if (run !== current || current.local !== item) return;
      current.local = undefined;
      void playback(current, { id: item.id, state: 'completed', durationMs: Math.round(performance.now()) - item.startedAt });
    };
    utterance.onerror = () => {
      if (run !== current || current.local !== item) return;
      current.speechIds.add(item.id);
      current.local = undefined;
      void playback(current, { id: item.id, state: 'stalled', reason: 'audio_unavailable' });
    };
    speechSynthesis.speak(utterance);
  }

  async function disclose(current) {
    const complete = new Promise((resolve, reject) => {
      disclosureAudio.addEventListener('ended', resolve, { once: true, signal: current.abort.signal });
      disclosureAudio.addEventListener('error', () => reject(new Error('Could not play the AI disclosure.')), { once: true, signal: current.abort.signal });
      current.abort.signal.addEventListener('abort', () => reject(new Error('Call cancelled.')), { once: true });
    });
    const start = performance.now();
    // Attach both handlers immediately so a missing audio asset can never leave
    // the disclosure promise unhandled.
    await Promise.all([
      disclosureAudio.play().then(() => playback(current, { id: 'demo-disclosure', state: 'started' })),
      complete,
    ]);
    await playback(current, { id: 'demo-disclosure', state: 'completed', durationMs: Math.round(performance.now() - start) });
    current.disclosed = true;
  }

  async function start() {
    if (run) return;
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.RTCPeerConnection) {
      onError('This browser needs a secure page and microphone access.');
      return;
    }
    const current = {
      speechIds: new Set(),
      attempt: token(), posts: Promise.resolve(), abort: new AbortController(), muted: false,
      lastMicSignal: -Infinity, lastRemoteSignal: -Infinity, gateSequence: 0,
    };
    current.tracker = createSpfPlaybackTracker((event) => void playback(current, event));
    run = current;
    onError('');
    onStatus('Requesting microphone…');
    try {
      current.context = new AudioContext();
      void current.context.resume().catch(() => {});
      const microphone = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (run !== current) {
        microphone.getTracks().forEach((track) => track.stop());
        return;
      }
      current.microphone = microphone;
      const track = microphone.getAudioTracks()[0];
      track.enabled = false;
      track.addEventListener('ended', () => {
        if (run !== current) return;
        onError('The microphone disconnected.');
        if (current.offered) void queued(current, 'hangup', {}).catch(() => {});
        finish();
      }, { signal: current.abort.signal });
      current.micMeter = makeMeter(current.context, microphone);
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
        if (event?.type === 'session.output_transcript.delta') current.tracker.noteProviderSpeech(performance.now());
      });
      peer.addEventListener('track', ({ track: audioTrack }) => {
        if (run !== current || current.providerClosed || current.providerClosing) return;
        audioTrack.addEventListener('ended', () => {
          reportPrimary('remote_track_ended');
          disconnectProvider(current, 'track_ended');
        }, { signal: current.abort.signal });
        const stream = new MediaStream([audioTrack]);
        current.remoteMeter?.close();
        current.remoteMeter = makeMeter(current.context, stream);
        remoteAudio.srcObject = stream;
        remoteAudio.muted = true;
        remoteAudio.play().catch(() => {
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
      for (const name of ['waiting', 'stalled']) {
        remoteAudio.addEventListener(name, () => {
          if (!current.mediaReady || current.providerClosed || current.providerClosing || remoteAudio.paused) return;
          current.remoteStalled = true;
          const stopped = current.tracker.stalled();
          if (stopped) current.stalledProvider = stopped;
          remoteAudio.muted = true;
          void media(current, 'stalled', 'media_stall');
        }, { signal: current.abort.signal });
      }
      remoteAudio.addEventListener('playing', () => {
        if (!current.remoteStalled || current.providerClosed || current.providerClosing) return;
        current.remoteStalled = false;
        void media(current, 'recovered');
      }, { signal: current.abort.signal });

      onStatus('Connecting to Atlas…');
      await peer.setLocalDescription(await peer.createOffer());
      await gatherIce(peer, current.abort.signal);
      if (run !== current) return;
      current.offered = true;
      const response = await queued(current, 'offer', { sdp: peer.localDescription.sdp });
      if (run !== current) return;
      await peer.setRemoteDescription({ type: 'answer', sdp: response.sdp });
      onStatus('Playing the AI disclosure…');
      await disclose(current);
      if (run !== current) return;
      if (!await Promise.race([started, delay(8000).then(() => false)])) {
        throw new Error('GPT-Live did not finish connecting.');
      }
      if (run !== current) return;
      await queued(current, 'media', { kind: 'media', state: 'connected' });
      if (run !== current) return;
      current.mediaReady = true;
      track.enabled = !current.muted;
      startMetering(current);
      onStatus();
    } catch (error) {
      if (run !== current) return;
      onError(error.name === 'NotAllowedError' ? 'Allow microphone access to start the call.' : error.message || 'Could not start the voice call.');
      if (current.offered) void queued(current, 'hangup', {}).catch(() => {});
      finish();
    }
  }

  function setMuted(next) {
    if (!run?.microphone) return;
    run.muted = next;
    for (const track of run.microphone.getAudioTracks()) track.enabled = run.disclosed && !next;
    void media(run, next ? 'muted' : 'unmuted');
  }

  return {
    start,
    finish,
    setMuted,
    active: () => Boolean(run),
    microphone: () => run?.microphone ?? null,
    closeProvider: () => { if (run) clearProvider(run); },
    update(snapshot) {
      if (!run) return;
      if (snapshot.state === 'review' || snapshot.state === 'reset') {
        if (run.providerLost && ['track_ended', 'media_stall', 'sideband_lost', 'provider_closed'].includes(snapshot.reason)) {
          onError('The GPT-Live audio connection ended.');
        }
        finish();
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
          gate.proofAt = start !== undefined && gate.quietSince !== undefined ? Math.round(performance.now()) : undefined;
        }
      }
      const speech = snapshot.speech;
      run.routineSpeechHeld = snapshot.routineSpeechHeld;
      const holdingUnheard = run.routineSpeechHeld && run.local?.deferDuringCallerTurn &&
        run.local.startedAt && !run.speechIds.has(run.local.id);
      if (run.local?.id === speech?.id && !holdingUnheard) return;
      if (run.local) stopLocal(run);
      if (speech?.id && !run.speechIds.has(speech.id)) {
        run.local = { ...speech };
      }
    },
    hangup(keepalive = false) {
      if (!run) return;
      const current = run;
      if (current.offered) {
        if (keepalive) void request('hangup', { attempt: current.attempt }, { keepalive: true }).catch(() => {});
        else void queued(current, 'hangup', {}).catch(() => {});
      }
      finish();
    },
  };
}

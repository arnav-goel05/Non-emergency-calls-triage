const terminalStates = new Set(['missed', 'failed', 'disconnected', 'completed']);

function abortError() {
  return new DOMException('Handoff audio was closed.', 'AbortError');
}

function gatherIce(peer, signal) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    function cleanUp() {
      peer.removeEventListener('icegatheringstatechange', onGathering);
      signal.removeEventListener('abort', onAbort);
    }
    function onGathering() {
      if (peer.iceGatheringState !== 'complete') return;
      cleanUp();
      resolve();
    }
    function onAbort() {
      cleanUp();
      reject(abortError());
    }
    if (signal.aborted) return onAbort();
    peer.addEventListener('icegatheringstatechange', onGathering);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function createSpfHandoffPeer({
  role, request, subscribe, microphone, audio, rtcConfiguration, allowSilentSetup = false,
  operatorMicrophone = () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false }),
  onState = () => {}, onCutoff = () => {}, onDiagnostic = () => {},
}) {
  let handoff;
  let negotiation;
  let answering = false;
  let closed = false;

  function trace(transferId, step, current, extra = {}) {
    const peer = current?.peer;
    const details = {
      ...(peer && {
        elapsedMs: Math.round(performance.now() - current.startedAt),
        connectionState: peer.connectionState,
        iceState: peer.iceConnectionState,
        gatheringState: peer.iceGatheringState,
        signalingState: peer.signalingState,
        trackState: current.remoteTrack?.readyState,
        remoteTrackMuted: current.remoteTrack?.muted,
        audioStarted: current.audioStarted,
        audioReadyState: audio.readyState,
        playbackMuted: audio.muted,
        descriptionSent: Boolean(current.descriptionSent),
        tracksInstalled: Boolean(current.tracksInstalled),
      }),
      ...extra,
    };
    void request('handoff/diagnostic', { transferId, step, ...details }).catch(() => {});
  }

  function release() {
    if (!negotiation) return;
    const current = negotiation;
    negotiation = undefined;
    current.abort.abort();
    current.peer.close();
    for (const { silence } of current.outgoing) silence.stop();
    clearTimeout(current.disconnectTimer);
    if (role === 'operator') current.stream.getTracks().forEach(track => track.stop());
    audio.muted = true;
    audio.pause();
    audio.srcObject = null;
  }

  function update(next) {
    if (closed) return;
    const previous = handoff;
    handoff = next;
    if (!next || terminalStates.has(next.status) || previous?.transferId && previous.transferId !== next.transferId) release();
    const current = negotiation;
    if (current && current.transferId === next?.transferId) {
      if (role === 'caller' && next.status === 'connecting' && next.cutoffPending) freezeIntake(current);
      if (next.status === 'connecting' && next.activationPending) void installMicrophones(current);
      if (next.status === 'connected' && previous?.status !== 'connected') unmutePlayback(current);
    }
    onState(next);
  }

  function freezeIntake(current) {
    if (current.cutoffRequested) return;
    if (current.peer.connectionState !== 'connected' || !current.reported ||
        !current.stream.getAudioTracks().some(track => track.readyState === 'live')) {
      void reportFailure(current.transferId);
      return;
    }
    current.cutoffRequested = true;
    trace(current.transferId, 'caller_cutoff_requested', current);
    const confirmation = Promise.resolve().then(() => {
      if (negotiation !== current || handoff?.status !== 'connecting') throw abortError();
      return postState(current.transferId, 'caller_cutoff');
    });
    onCutoff(confirmation);
    void confirmation.catch(() => {
      if (negotiation === current) return reportFailure(current.transferId);
    });
  }

  async function installMicrophones(current) {
    if (current.activationStarted || role === 'caller' && !current.cutoffRequested) return;
    current.activationStarted = true;
    trace(current.transferId, 'track_activation_started', current);
    try {
      await Promise.all(current.outgoing.map(({ sender, track }) => sender.replaceTrack(track)));
      if (negotiation !== current) return;
      if (current.peer.connectionState !== 'connected' || current.outgoing.some(({ track }) => track.readyState !== 'live')) {
        throw new Error('Handoff microphone audio is unavailable.');
      }
      for (const { silence } of current.outgoing) silence.stop();
      current.tracksInstalled = true;
      trace(current.transferId, 'tracks_replaced', current);
      current.reportReady();
    } catch (error) {
      if (negotiation === current) await reportFailure(current.transferId, 'track_activation_failed', error);
    }
  }

  function unmutePlayback(current) {
    if (!current.tracksActive) return;
    audio.muted = false;
    trace(current.transferId, 'playback_unmuted', current);
    onDiagnostic({ event: 'playback_unmuted', transferId: current.transferId, role });
    void postState(current.transferId, 'playback_unmuted').catch(() => {});
  }

  async function postState(transferId, state, options) {
    await request('handoff/media', { transferId, state }, options);
  }

  async function reportFailure(transferId, step = 'media_failed', error) {
    if (closed || !handoff || handoff.transferId !== transferId || terminalStates.has(handoff.status)) return;
    const state = handoff.status === 'connected' ? 'disconnected' : 'failed';
    trace(transferId, step, negotiation, { errorName: error?.name });
    release();
    try {
      await postState(transferId, state);
    } catch {
    }
  }

  function prepare(transferId, stream) {
    const liveTracks = stream?.getAudioTracks().filter(track => track.readyState === 'live');
    if (!liveTracks?.length) throw new Error('Microphone audio is unavailable.');
    const peer = new RTCPeerConnection(rtcConfiguration);
    const abort = new AbortController();
    const current = {
      transferId, stream, peer, abort, outgoing: [], audioStarted: false,
      reported: false, remoteTrack: null, disconnectTimer: null, startedAt: performance.now(),
    };
    negotiation = current;
    audio.muted = true;

    trace(transferId, 'peer_created', current);

    function reportReady() {
      if (negotiation !== current || !current.descriptionSent || peer.connectionState !== 'connected' ||
          current.remoteTrack?.readyState !== 'live') return;
      if (!stream.getAudioTracks().some(track => track.readyState === 'live')) return;
      const receiverReady = current.audioStarted && !current.remoteTrack.muted;
      if (!current.reported) {
        // A simulated peer can have a live but muted receiver until the scenario tracks replace the placeholders.
        if (!receiverReady && !allowSilentSetup) return;
        current.reported = true;
        trace(transferId, 'transport_reported_ready', current);
        onDiagnostic({ event: 'media_ready', transferId, role, incomingTrack: true, outgoingTrack: true });
        postState(transferId, 'connected').catch(error => reportFailure(transferId, 'transport_report_failed', error));
      }
      if (current.tracksInstalled && !current.tracksActive && (receiverReady || !allowSilentSetup)) {
        current.tracksActive = true;
        trace(transferId, 'tracks_reported_active', current);
        postState(transferId, 'tracks_active').catch(error => reportFailure(transferId, 'track_activation_failed', error));
      }
    }

    current.reportReady = reportReady;
    peer.addEventListener('track', async (event) => {
      if (negotiation !== current || event.track.kind !== 'audio') return;
      current.remoteTrack = event.track;
      current.receiver = event.receiver;
      audio.srcObject = new MediaStream([event.track]);
      trace(transferId, 'remote_audio_track', current);
      event.track.addEventListener('unmute', () => {
        trace(transferId, 'remote_audio_unmuted', current);
        reportReady();
      }, { signal: abort.signal });
      event.track.addEventListener('mute', () => trace(transferId, 'remote_audio_muted', current), { signal: abort.signal });
      event.track.addEventListener('ended', () => reportFailure(transferId, 'remote_track_ended'), { signal: abort.signal });
      try {
        trace(transferId, 'audio_play_requested', current);
        const starting = audio.play();
        reportReady();
        await starting;
        if (negotiation !== current) return;
        current.audioStarted = true;
        trace(transferId, 'audio_play_started', current);
        reportReady();
      } catch (error) {
        if (negotiation === current) await reportFailure(transferId, 'audio_play_failed', error);
      }
    });
    for (const [name, step] of [
      ['icegatheringstatechange', 'ice_gathering_changed'],
      ['iceconnectionstatechange', 'ice_connection_changed'],
      ['signalingstatechange', 'signaling_changed'],
    ]) {
      peer.addEventListener(name, () => trace(transferId, step, current), { signal: abort.signal });
    }
    peer.addEventListener('connectionstatechange', () => {
      if (negotiation !== current) return;
      trace(transferId, 'peer_connection_changed', current);
      clearTimeout(current.disconnectTimer);
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        void reportFailure(transferId, 'peer_connection_failed');
      } else if (peer.connectionState === 'disconnected') {
        current.disconnectTimer = setTimeout(() => void reportFailure(transferId, 'peer_connection_lost'), 1_500);
      } else {
        reportReady();
      }
    }, { signal: abort.signal });
    const silentStream = new MediaStream();
    for (const track of liveTracks) {
      const silence = track.clone();
      silence.enabled = false;
      const outgoing = { track, silence };
      current.outgoing.push(outgoing);
      silentStream.addTrack(silence);
      outgoing.sender = peer.addTrack(silence, silentStream);
      track.addEventListener('ended', () => reportFailure(transferId, 'local_track_ended'), { signal: abort.signal });
    }
    return current;
  }

  async function sendDescription(current, description) {
    await current.peer.setLocalDescription(description);
    trace(current.transferId, 'local_description_set', current, { descriptionType: description.type });
    await gatherIce(current.peer, current.abort.signal);
    if (closed || current !== negotiation) throw abortError();
    const { type, sdp } = current.peer.localDescription;
    await request('handoff/signal', { transferId: current.transferId, description: { type, sdp } });
    current.descriptionSent = true;
    trace(current.transferId, 'description_sent', current, { descriptionType: type });
    current.reportReady();
  }

  async function onSignal(message) {
    const { transferId, description } = message;
    if (closed || handoff?.transferId !== transferId || handoff.status !== 'connecting') return;
    try {
      if (role === 'caller' && description.type === 'offer' && !negotiation) {
        const current = prepare(transferId, microphone());
        await current.peer.setRemoteDescription(description);
        trace(transferId, 'remote_description_set', current, { descriptionType: description.type });
        await sendDescription(current, await current.peer.createAnswer());
      } else if (role === 'operator' && description.type === 'answer' && negotiation && !negotiation.peer.remoteDescription) {
        const current = negotiation;
        await current.peer.setRemoteDescription(description);
        if (negotiation === current) trace(transferId, 'remote_description_set', current, { descriptionType: description.type });
      }
    } catch (error) {
      if (error.name !== 'AbortError') await reportFailure(transferId, 'signaling_failed', error);
    }
  }

  const unsubscribeSignal = subscribe('spf-handoff-signal', message => void onSignal(message));

  function isPlaybackAvailable(transferId) {
    const current = negotiation;
    const track = current?.remoteTrack;
    return current && handoff?.status === 'connected' && current.transferId === transferId &&
      current.peer.connectionState === 'connected' && track?.readyState === 'live' && track.enabled && !track.muted &&
      audio.srcObject?.getAudioTracks().includes(track) && !audio.paused && !audio.ended &&
      !audio.muted && audio.volume > 0 && audio.readyState >= 2;
  }

  return {
    update,
    isPlaybackAvailable,
    async samplePlayback(transferId) {
      const current = negotiation;
      if (!isPlaybackAvailable(transferId)) return null;
      const stats = await current.receiver.getStats();
      if (negotiation !== current || !isPlaybackAvailable(transferId)) return null;
      const inbound = [...stats.values()].find(report => report.type === 'inbound-rtp' && report.kind === 'audio');
      return {
        time: audio.currentTime,
        packets: inbound?.packetsReceived,
        emitted: inbound?.jitterBufferEmittedCount,
        energy: inbound?.totalAudioEnergy,
      };
    },
    async answer({ simulated = false } = {}) {
      if (role !== 'operator' || answering || closed || handoff?.status !== 'waiting') return;
      const transferId = handoff.transferId;
      answering = true;
      let accepted = false;
      let stream;
      try {
        await request('handoff/answer', { transferId, ...(simulated && { simulated }) });
        accepted = true;
        if (closed || handoff?.transferId !== transferId || terminalStates.has(handoff.status)) return;
        if (handoff.status === 'waiting') update({ ...handoff, status: 'connecting' });
        trace(transferId, 'operator_audio_requested');
        stream = await operatorMicrophone();
        trace(transferId, 'operator_audio_acquired');
        if (closed || handoff?.transferId !== transferId || handoff.status !== 'connecting') {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const current = prepare(transferId, stream);
        await sendDescription(current, await current.peer.createOffer());
      } catch (error) {
        if (stream) stream.getTracks().forEach(track => track.stop());
        if (accepted && error.name !== 'AbortError') await reportFailure(transferId, 'operator_setup_failed', error);
        if (!accepted) throw error;
      } finally {
        answering = false;
      }
    },
    disconnect() {
      if (!handoff || !['waiting', 'connecting', 'connected'].includes(handoff.status) || role === 'operator' && handoff.status === 'waiting') return;
      void postState(handoff.transferId, 'disconnected', { keepalive: true }).catch(() => {});
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribeSignal?.();
      release();
    },
  };
}

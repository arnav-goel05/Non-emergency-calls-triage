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
  role, request, subscribe, microphone, audio, rtcConfiguration,
  operatorMicrophone = () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true }, video: false }),
  onState = () => {}, onCutoff = () => {}, onDiagnostic = () => {},
}) {
  let handoff;
  let negotiation;
  let answering = false;
  let closed = false;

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
    // Manual intake freezes capture here. Upload waits for server confirmation.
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
    try {
      await Promise.all(current.outgoing.map(({ sender, track }) => sender.replaceTrack(track)));
      if (negotiation !== current) return;
      if (current.peer.connectionState !== 'connected' || current.outgoing.some(({ track }) => track.readyState !== 'live')) {
        throw new Error('Handoff microphone audio is unavailable.');
      }
      for (const { silence } of current.outgoing) silence.stop();
      current.tracksActive = true;
      await postState(current.transferId, 'tracks_active');
    } catch {
      if (negotiation === current) await reportFailure(current.transferId);
    }
  }

  function unmutePlayback(current) {
    if (!current.tracksActive) return;
    audio.muted = false;
    onDiagnostic({ event: 'playback_unmuted', transferId: current.transferId, role });
    void postState(current.transferId, 'playback_unmuted').catch(() => {});
  }

  async function postState(transferId, state, options) {
    await request('handoff/media', { transferId, state }, options);
  }

  async function reportFailure(transferId) {
    if (closed || !handoff || handoff.transferId !== transferId || terminalStates.has(handoff.status)) return;
    const state = handoff.status === 'connected' ? 'disconnected' : 'failed';
    release();
    try {
      await postState(transferId, state);
    } catch {
      // The server may already have closed the call or the network may have gone away.
    }
  }

  function prepare(transferId, stream) {
    const liveTracks = stream?.getAudioTracks().filter(track => track.readyState === 'live');
    if (!liveTracks?.length) throw new Error('Microphone audio is unavailable.');
    const peer = new RTCPeerConnection(rtcConfiguration);
    const abort = new AbortController();
    const current = {
      transferId, stream, peer, abort, outgoing: [], audioStarted: false,
      reported: false, remoteTrack: null, disconnectTimer: null,
    };
    negotiation = current;
    audio.muted = true;

    function reportReady() {
      if (negotiation !== current || current.reported || !current.descriptionSent || peer.connectionState !== 'connected' || !current.audioStarted || current.remoteTrack?.muted || current.remoteTrack?.readyState !== 'live') return;
      if (!stream.getAudioTracks().some(track => track.readyState === 'live')) return;
      current.reported = true;
      onDiagnostic({ event: 'media_ready', transferId, role, incomingTrack: true, outgoingTrack: true });
      postState(transferId, 'connected').catch(() => reportFailure(transferId));
    }

    current.reportReady = reportReady;
    peer.addEventListener('track', async (event) => {
      if (negotiation !== current || event.track.kind !== 'audio') return;
      current.remoteTrack = event.track;
      current.receiver = event.receiver;
      audio.srcObject = new MediaStream([event.track]);
      event.track.addEventListener('unmute', reportReady, { signal: abort.signal });
      event.track.addEventListener('ended', () => reportFailure(transferId), { signal: abort.signal });
      try {
        await audio.play();
        current.audioStarted = true;
        reportReady();
      } catch {
        if (negotiation === current) await reportFailure(transferId);
      }
    });
    peer.addEventListener('connectionstatechange', () => {
      if (negotiation !== current) return;
      clearTimeout(current.disconnectTimer);
      if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        void reportFailure(transferId);
      } else if (peer.connectionState === 'disconnected') {
        current.disconnectTimer = setTimeout(() => void reportFailure(transferId), 1_500);
      } else {
        reportReady();
      }
    });
    // Negotiate on silent tracks so neither receiver buffers human speech
    // before the caller has frozen intake.
    const silentStream = new MediaStream();
    for (const track of liveTracks) {
      const silence = track.clone();
      silence.enabled = false;
      const outgoing = { track, silence };
      current.outgoing.push(outgoing);
      silentStream.addTrack(silence);
      outgoing.sender = peer.addTrack(silence, silentStream);
      track.addEventListener('ended', () => reportFailure(transferId), { signal: abort.signal });
    }
    return current;
  }

  async function sendDescription(current, description) {
    await current.peer.setLocalDescription(description);
    await gatherIce(current.peer, current.abort.signal);
    if (closed || current !== negotiation) throw abortError();
    const { type, sdp } = current.peer.localDescription;
    await request('handoff/signal', { transferId: current.transferId, description: { type, sdp } });
    current.descriptionSent = true;
    current.reportReady();
  }

  async function onSignal(message) {
    const { transferId, description } = message;
    if (closed || handoff?.transferId !== transferId || handoff.status !== 'connecting') return;
    try {
      if (role === 'caller' && description.type === 'offer' && !negotiation) {
        const current = prepare(transferId, microphone());
        await current.peer.setRemoteDescription(description);
        await sendDescription(current, await current.peer.createAnswer());
      } else if (role === 'operator' && description.type === 'answer' && negotiation && !negotiation.peer.remoteDescription) {
        await negotiation.peer.setRemoteDescription(description);
      }
    } catch (error) {
      if (error.name !== 'AbortError') await reportFailure(transferId);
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
        stream = await operatorMicrophone();
        if (closed || handoff?.transferId !== transferId || handoff.status !== 'connecting') {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const current = prepare(transferId, stream);
        await sendDescription(current, await current.peer.createOffer());
      } catch (error) {
        if (stream) stream.getTracks().forEach(track => track.stop());
        if (accepted && error.name !== 'AbortError') await reportFailure(transferId);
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

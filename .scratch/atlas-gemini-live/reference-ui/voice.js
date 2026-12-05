import { createAudioArbiter } from './audio-arbiter.js';
import { createCallClock } from './call-clock.js';
import { createVoiceLevelMeter } from './voice-level.js';
import { createLiveTranscript } from './live-transcript.js';
import { createLivePlayback } from './live-playback.js';

const connectionTimeoutMs = 18_000;
const voiceLifetimeMs = 10 * 60_000;
const deliveryRetryMs = 400;
const closeDeliveryAttempts = 2;
const hangupKey = (id) => 'police-intake-pending-hangup:' + id;
const validCutoff = (cutoff) => Number.isSafeInteger(cutoff) && cutoff >= 0;
const voiceTokenPattern = /^[0-9a-f]{64}$/;
const liveCloseTimeoutMs = 1_500;
const diagnosticEvents = new Set([
  'session.started', 'session.closed', 'session.input_audio.muted', 'session.input_audio.unmuted',
  'session.thinking.appended', 'session.delegation.created', 'error',
]);

function waitForIce(peer) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      peer.removeEventListener('icegatheringstatechange', check);
      reject(new Error('ICE gathering timed out'));
    }, 4_000);
    function check() {
      if (peer.iceGatheringState !== 'complete') return;
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', check);
      resolve();
    }
    peer.addEventListener('icegatheringstatechange', check);
    check();
  });
}

function diagnosticId(value) {
  return typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$|^(?:resp|item|event|reply)_[a-z\d_-]{1,80}$/i.test(value)
    ? value : undefined;
}

function diagnosticCode(value) {
  return typeof value === 'string' && /^[a-z][a-z_]{0,63}$/.test(value) ? value : undefined;
}

function permissionsMessage(error) {
  if (error.name === 'NotAllowedError') return 'Microphone access was denied. Allow it in your browser to try voice again.';
  if (error.name === 'NotFoundError') return 'No microphone was found. Try starting the call again.';
  return 'Voice could not connect. Try starting the call again.';
}

export function createVoiceController({ audio, operatorAudio, callClock = createCallClock(), onStatus, onTurn, onFailure, onConnected, onAssistantOutput, onStop, onRelease, onHangup, onQuietRequested, diagnostics = false }) {
  let current;
  let pendingRelease;
  let sessionGeneration = 0;
  const trace = [];
  let sequence = 0;
  let attempt = 0;

  function record(connection, event, details) {
    if (!diagnostics || connection.sessionGeneration !== sessionGeneration) return;
    trace.push({ sequence: ++sequence, ms: Math.round(performance.now()), attempt: connection.attempt, event, ...details });
    if (trace.length > 800) trace.shift();
  }

  if (diagnostics) {
    for (const type of ['playing', 'pause', 'waiting', 'stalled', 'ended', 'error']) {
      audio.addEventListener(type, () => {
        if (!current) return;
        record(current, 'audio.' + type, { muted: audio.muted, readyState: audio.readyState });
      });
    }
  }

  function readHangup(id) {
    try {
      return JSON.parse(sessionStorage.getItem(hangupKey(id)));
    } catch {
      return null;
    }
  }

  function rememberHangup(connection) {
    const { access, epoch, relayId, voiceToken } = connection;
    // Measure from server time with the browser's monotonic clock to avoid local wall-clock changes.
    const cutoff = callClock.now();
    connection.hangupAt = cutoff;
    try {
      sessionStorage.setItem(hangupKey(access.id), JSON.stringify({ voiceToken, epoch, relayId, cutoff }));
    } catch {
      // The in-page release still runs if browser storage is unavailable.
    }
    onHangup?.({ epoch, relayId, cutoff });
  }

  function restoreHangup(access) {
    if (current || pendingRelease) return;
    const saved = readHangup(access.id);
    if (!voiceTokenPattern.test(saved?.voiceToken ?? '') || !Number.isSafeInteger(saved.epoch) || saved.epoch < 0) return;
    pendingRelease = {
      access,
      path: '/api/sessions/' + access.id,
      headers: { Authorization: 'Bearer ' + access.token },
      voiceToken: saved.voiceToken,
      epoch: saved.epoch,
      relayId: saved.relayId,
      hangupAt: validCutoff(saved.cutoff) ? saved.cutoff : undefined,
      endReason: 'hangup',
      releaseReady: true,
    };
    if (validCutoff(saved.cutoff)) onHangup?.({ epoch: saved.epoch, relayId: saved.relayId, cutoff: saved.cutoff });
    onRelease?.('pending');
    onStatus('ended');
    void retryRelease();
  }

  function forgetHangup(connection) {
    if (connection?.endReason === 'hangup' && readHangup(connection.access.id)?.voiceToken === connection.voiceToken) {
      try {
        sessionStorage.removeItem(hangupKey(connection.access.id));
      } catch {
        // A redundant retry with the same token is harmless.
      }
    }
  }

  function settleRelease(connection) {
    if (pendingRelease !== connection) return;
    pendingRelease = undefined;
    forgetHangup(connection);
    onRelease?.('settled');
  }

  async function retryRelease() {
    const connection = pendingRelease;
    if (!connection?.releaseReady || connection.releasing) return;
    connection.releasing = true;
    try {
      const response = await fetch(connection.path + '/voice-end', {
        method: 'POST',
        headers: {
          ...connection.headers,
          'X-Voice-Token': connection.voiceToken,
          'X-Voice-End-Reason': connection.endReason,
          ...(connection.hangupAt !== undefined && { 'X-Voice-Hangup-At': String(connection.hangupAt) }),
        },
        keepalive: true,
        signal: AbortSignal.timeout(3_000),
      });
      if (!response.ok && response.status !== 404) throw new Error('Voice release was not saved');
      settleRelease(connection);
    } catch {
      if (pendingRelease === connection) onRelease?.('failed');
    } finally {
      connection.releasing = false;
    }
  }

  function release(connection) {
    if (pendingRelease !== connection || !connection.voiceToken || connection.releaseReady) return;
    connection.releaseReady = true;
    void retryRelease();
  }

  function finishLive(connection, finalized, immediate = false) {
    if (connection.finished) return;
    connection.finished = true;
    clearTimeout(connection.closeTimer);
    record(connection, 'voice.finalization', { finalized });
    if (connection.ready && !connection.quiet) flushLive(connection, true);
    connection.playback.stop();
    connection.meter?.close();
    connection.channel?.close();
    connection.peer?.close();
    connection.deliveryFinalized = true;
    if (immediate) release(connection);
    else pumpDeliveries(connection);
  }

  function stop(status = 'text', message = '', immediate = false) {
    const connection = current;
    if (connection) record(connection, 'voice.stop', { status, immediate, quiet: Boolean(connection.quiet) });
    if (status === 'ended' && connection?.voiceToken && !connection.superseded) rememberHangup(connection);
    current = undefined;
    connection?.output.stop();
    onStop?.();
    onAssistantOutput?.(false);
    if (connection) {
      clearTimeout(connection.timeout);
      clearTimeout(connection.expiry);
      clearInterval(connection.transcriptTimer);
      connection.stoppedAt = performance.now();
      connection.playback.stop();
      audio.muted = true;
      audio.pause();
      audio.srcObject = null;
      connection.stream?.getTracks().forEach((track) => track.stop());
      if (!connection.superseded && (connection.voiceToken || connection.offering)) {
        connection.endReason = status === 'ended' ? 'hangup' : 'disconnect';
        pendingRelease = connection;
        onRelease?.('pending');
      }
      if (!immediate) pumpDeliveries(connection);

      if (!immediate && connection.ready && !connection.remoteClosed && connection.channel?.readyState === 'open') {
        connection.closing = true;
        connection.closeTimer = setTimeout(() => finishLive(connection, false), liveCloseTimeoutMs);
        try {
          connection.channel.send(JSON.stringify({ type: 'session.close' }));
        } catch {
          finishLive(connection, false);
        }
      } else {
        finishLive(connection, Boolean(connection.remoteClosed), immediate);
      }
    }
    if (immediate && pendingRelease) {
      if (pendingRelease.closing && !pendingRelease.finished) finishLive(pendingRelease, false, true);
      if (pendingRelease.releaseReady) void retryRelease();
      else release(pendingRelease);
    }
    onStatus(status, message);
  }

  function reset() {
    sessionGeneration += 1;
    callClock.reset();
    forgetHangup(pendingRelease);
    const previous = pendingRelease;
    pendingRelease = undefined;
    if (previous?.closing) {
      previous.quiet = true;
      finishLive(previous, false, true);
    }
    if (current) current.superseded = true;
    stop('idle');
    trace.length = 0;
    sequence = 0;
    attempt = 0;
  }

  function switchToText(status = 'text', message = '') {
    if (current) current.quiet = true;
    stop(status, message, true);
  }

  function syncLease(epoch, observedRelay, activeRelay) {
    const leaseChanged = observedRelay && current?.relayId === observedRelay && activeRelay !== observedRelay;
    if (current && (current.epoch < epoch || leaseChanged)) {
      current.superseded = true;
      switchToText('disconnected', activeRelay
        ? 'Audio is off. This call changed in another tab.'
        : 'The voice connection closed. Try starting the call again.');
    }
    if (pendingRelease && pendingRelease.epoch < epoch) settleRelease(pendingRelease);
  }

  async function activate(connection) {
    try {
      const response = await fetch(connection.path + '/voice-ready', {
        method: 'POST',
        headers: { ...connection.headers, 'X-Voice-Token': connection.voiceToken },
        signal: AbortSignal.timeout(4_000),
      });
      if (current !== connection) return;
      if (!response.ok) throw new Error('Voice lease could not activate');
      connection.ready = true;
      callClock.observe(Number(response.headers.get('X-Voice-Server-Time') ?? NaN));
      clearTimeout(connection.timeout);
      connection.expiry = setTimeout(() => {
        stop('disconnected', 'The voice connection timed out. Try starting the call again.');
      }, voiceLifetimeMs);
      connection.transcriptTimer = setInterval(() => flushLive(connection), 200);
      connection.meter?.attach(connection.stream);
      for (const track of connection.stream.getAudioTracks()) track.enabled = true;
      onConnected?.(connection.access, connection.voiceToken, connection.relayId, async (signal) => {
        const releaseOutput = await connection.output.acquireOperatorOutput(signal);
        if (current !== connection) {
          releaseOutput();
          throw new DOMException('The voice connection has ended.', 'AbortError');
        }
        return releaseOutput;
      });
      onStatus(connection.outputPlaying ? 'speaking' : 'listening');
    } catch {
      if (current === connection) stop('disconnected', 'Voice could not finish connecting. Try starting the call again.');
    }
  }

  function sendLive(connection, type, detail = {}) {
    if (current !== connection || !connection.ready || connection.channel.readyState !== 'open') return;
    try {
      const eventId = 'event_' + crypto.randomUUID();
      connection.channel.send(JSON.stringify({ type, event_id: eventId, ...detail }));
      record(connection, type, { eventId });
    } catch {
      onFailure('The voice service could not process the last request.');
    }
  }

  function translateEvent(connection, event) {
    if (connection.finished || (current !== connection && !connection.closing)) return;
    if (diagnosticEvents.has(event.type)) {
      record(connection, event.type, {
        eventId: diagnosticId(event.event_id),
        requestId: diagnosticId(event.error?.client_event_id ?? event.client_event_id),
        reason: diagnosticCode(event.reason),
        errorCode: diagnosticCode(event.error?.code),
      });
    }
    if (event.type === 'session.started' && connection.sessionStart === undefined && current === connection) {
      connection.sessionStart = performance.now();
      audio.muted = false;
      void activate(connection);
    } else if (event.type === 'session.closed') {
      connection.remoteClosed = true;
      if (connection.closing) finishLive(connection, true);
      else if (current === connection) stop('disconnected', 'The voice connection closed. Try starting the call again.');
    } else if (event.type === 'session.input_transcript.delta' || event.type === 'session.output_transcript.delta') {
      const result = connection.transcript.add(event, performance.now());
      if (result !== 'buffered') record(connection, 'transcript.' + result, { eventId: diagnosticId(event.event_id) });
    } else if (event.type === 'error' && current === connection) {
      onFailure('The voice service could not process the last request.');
    }
  }

  function flushLive(connection, closing = false) {
    if (!connection.ready || (!closing && current !== connection)) return;
    const anchor = connection.sessionStart;
    const now = performance.now();
    const cutoff = closing ? connection.stoppedAt : undefined;
    const turns = connection.transcript.take(now, anchor, {
      closing,
      cutoff,
      matchOutput: connection.playback.matchCaptions,
    });
    for (const turn of turns) {
      const text = turn.role === 'assistant' && turn.playback !== 'heard' ? ''
        : turn.fragments.map((fragment) => fragment.text).join('').trim();
      if (!text) {
        const reason = turn.playback === 'unresolved' ? 'unresolved_playback' : 'unheard_or_empty';
        record(connection, 'turn.skipped', { role: turn.role, reason });
        continue;
      }
      if (turn.role === 'assistant' && /^[\p{P}\s]+$/u.test(text)) {
        record(connection, 'turn.skipped', { role: turn.role, reason: 'punctuation_only' });
        continue;
      }
      const interval = { start: anchor + turn.start, end: anchor + turn.end };
      queueTurn(connection, turn.role, text, interval);
    }
    pumpDeliveries(connection);
  }

  function queueTurn(connection, role, text, interval) {
    const serverNow = callClock.now();
    const clientNow = performance.now();
    const serverTimeAt = (edge) => serverNow === undefined ? undefined
      : Math.round(serverNow - Math.max(0, clientNow - edge));
    const occurredAt = serverTimeAt(interval.start);
    const turn = { id: crypto.randomUUID(), role, text, voiceToken: connection.voiceToken, occurredAt };
    if (role === 'assistant') {
      const endedAt = serverTimeAt(interval.end);
      if (endedAt > occurredAt) turn.assistantCaptionEndedAt = endedAt;
    }
    if (role === 'caller') {
      const assistantOverlapped = connection.playback.heard(interval.start, interval.end);
      const dropDb = connection.meter?.completeInterval(interval.start, interval.end, text, assistantOverlapped);
      if (dropDb !== undefined) {
        turn.voiceCue = 'quieter';
        turn.voiceLevelDrop = dropDb;
      }
    }
    connection.deliveries.add({ turn, running: false, failures: 0, retryAt: 0, closeAttempts: 0 });
  }

  function pumpDeliveries(connection) {
    clearTimeout(connection.deliveryRetryTimer);
    if (connection.quiet || connection.sessionGeneration !== sessionGeneration) connection.deliveries.clear();
    const closing = connection.stoppedAt !== undefined;
    if (!closing && [...connection.deliveries].some(({ running }) => running)) return;
    const now = performance.now();
    let nextRetry = Infinity;
    for (const entry of connection.deliveries) {
      if (entry.running) continue;
      if (entry.retryAt > now && (!closing || entry.closeAttempts > 0)) {
        nextRetry = Math.min(nextRetry, entry.retryAt);
        continue;
      }
      void attemptDelivery(connection, entry, closing);
      if (!closing) break;
    }
    if (closing && nextRetry < Infinity) {
      connection.deliveryRetryTimer = setTimeout(() => pumpDeliveries(connection), nextRetry - now);
    }
    if (connection.deliveryFinalized && connection.deliveries.size === 0) release(connection);
  }

  async function attemptDelivery(connection, entry, closing) {
    const { turn } = entry;
    entry.running = true;
    if (closing) entry.closeAttempts += 1;
    try {
      const result = await onTurn(connection.access, turn);
      connection.deliveries.delete(entry);
      record(connection, 'turn.persisted', { role: turn.role, turnId: turn.id });
      if (turn.role !== 'caller' || current !== connection || connection.quiet) return;
      if (result?.quietRequested) {
        record(connection, 'voice.quiet_requested');
        onQuietRequested?.(connection.access);
      } else if (result?.voiceReplyAllowed && result.incidentFollowUp) {
        const { text: question } = result.incidentFollowUp;
        sendLive(connection, 'session.thinking.append', {
          delegation_id: null,
          content: 'Atlas identified this missing incident detail: ' + question
            + ' Use it for your next natural reply only if the caller has not answered it and you have not already asked it. Ask only one question and yield if the caller is speaking.',
        });
      }
    } catch (failure) {
      if (!connection.deliveries.has(entry)) return;
      const status = Number.isInteger(failure?.status) ? failure.status : undefined;
      const retryable = !status || status >= 500 || status === 408 || status === 429;
      if (!retryable || entry.closeAttempts >= closeDeliveryAttempts) {
        connection.deliveries.delete(entry);
        record(connection, 'turn.delivery_failed', { role: turn.role, status });
        if (!connection.quiet && connection.sessionGeneration === sessionGeneration) {
          onFailure('A voice transcript could not be delivered to the operator.');
        }
      } else {
        // The original payload stays in the outbox across transient failures.
        entry.failures += 1;
        entry.retryAt = performance.now() + deliveryRetryMs * 2 ** Math.min(entry.failures - 1, 3);
        record(connection, 'turn.delivery_retry', { role: turn.role, status });
      }
    } finally {
      entry.running = false;
      pumpDeliveries(connection);
    }
  }

  async function start(access, epoch) {
    if (current || pendingRelease) return;
    if (!navigator.mediaDevices?.getUserMedia || !globalThis.RTCPeerConnection) {
      onStatus('disconnected', 'This browser cannot open voice. Try starting the call again.');
      return;
    }
    const connection = {
      attempt: ++attempt,
      sessionGeneration,
      access,
      epoch,
      path: '/api/sessions/' + access.id,
      headers: { Authorization: 'Bearer ' + access.token },
      deliveries: new Set(),
      output: createAudioArbiter(),
      transcript: createLiveTranscript(),
      meter: createVoiceLevelMeter(operatorAudio),
      outputPlaying: false,
    };
    connection.playback = createLivePlayback(audio, ({ speaking, audible }) => {
      if (current !== connection) return;
      connection.output.trackAssistantOutput(speaking);
      onAssistantOutput?.(speaking);
      if (connection.outputPlaying !== audible) {
        connection.outputPlaying = audible;
        record(connection, audible ? 'playback.started' : 'playback.drained');
        if (connection.ready) onStatus(audible ? 'speaking' : 'listening');
      }
    });
    current = connection;
    audio.muted = true;
    record(connection, 'voice.start');
    onStatus('connecting');
    try {
      connection.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
      });
      if (current !== connection) {
        connection.stream.getTracks().forEach((track) => track.stop());
        return;
      }
      record(connection, 'microphone.ready');
      connection.timeout = setTimeout(() => {
        stop('disconnected', 'Voice did not finish connecting. Try starting the call again.');
      }, connectionTimeoutMs);
      const peer = new RTCPeerConnection();
      connection.peer = peer;
      for (const track of connection.stream.getAudioTracks()) {
        track.enabled = false;
        peer.addTrack(track, connection.stream);
        track.addEventListener('ended', () => {
          if (current !== connection) return;
          record(connection, 'microphone.ended');
          stop('disconnected', 'Microphone stopped. Try starting the call again.');
        });
      }
      peer.addEventListener('track', ({ track, streams }) => {
        if (current !== connection) return;
        audio.srcObject = streams[0] ?? new MediaStream([track]);
        if (!connection.playback.attach(audio.srcObject)) {
          stop('disconnected', 'Speaker playback could not be tracked. Try starting the call again.');
          return;
        }
        void audio.play().catch(() => {
          if (current === connection) stop('disconnected', 'Speaker playback could not start. Try starting the call again.');
        });
      });
      peer.addEventListener('connectionstatechange', () => {
        if (connection.closing && ['failed', 'closed'].includes(peer.connectionState)) finishLive(connection, false);
        if (current !== connection) return;
        record(connection, 'peer.state', { state: peer.connectionState });
        if (['disconnected', 'failed', 'closed'].includes(peer.connectionState)) {
          stop('disconnected', 'Voice connection lost. Try starting the call again.');
        }
      });

      connection.channel = peer.createDataChannel('oai-events');
      connection.channel.addEventListener('message', ({ data }) => {
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          return;
        }
        translateEvent(connection, event);
      });
      connection.channel.addEventListener('close', () => {
        if (connection.closing) finishLive(connection, false);
        if (current !== connection) return;
        record(connection, 'channel.closed');
        stop('disconnected', 'Voice connection lost. Try starting the call again.');
      });
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await waitForIce(peer);
      if (current !== connection) return;

      connection.offering = true;
      const response = await fetch(connection.path + '/voice', {
        method: 'POST',
        headers: { ...connection.headers, 'Content-Type': 'application/sdp', 'X-Voice-Epoch': String(epoch) },
        body: peer.localDescription.sdp,
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({}));
        if (current === connection) stop('disconnected', failure.error || permissionsMessage({}));
        return;
      }
      connection.voiceToken = response.headers.get('X-Voice-Token');
      connection.relayId = response.headers.get('X-Relay-Id');
      record(connection, 'voice.negotiated', { model: response.headers.get('X-Voice-Model') });
      if (current !== connection) {
        release(connection);
        return;
      }
      if (!connection.voiceToken) throw new Error('Voice connection token missing');
      await peer.setRemoteDescription({ type: 'answer', sdp: await response.text() });
    } catch (error) {
      if (current === connection) stop('disconnected', permissionsMessage(error));
    } finally {
      connection.offering = false;
      if (!connection.voiceToken) settleRelease(connection);
    }
  }

  function setMuted(muted) {
    if (!current?.stream || !current.ready) return false;
    for (const track of current.stream.getAudioTracks()) track.enabled = !muted;
    sendLive(current, muted ? 'session.input_audio.mute' : 'session.input_audio.unmute');
    record(current, 'microphone.mute', { muted });
    return true;
  }

  return { start, stop, reset, switchToText, syncLease, restoreHangup, retryRelease, setMuted, readDiagnostics: () => trace.map((entry) => ({ ...entry })) };
}

import { transcriptGroups } from '../public/spf-turns.js';
import { createOperatorTranslations } from './spf-translations.js';
import { createSpfReplay, maxReplayBytes } from './spf-replay.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ATLAS_DISCLOSURE, usesFixedLiveWording } from '../public/spf-live-lines.js';
import { SPF_SCENARIOS } from '../public/spf-scenarios.js';

const makeToken = (bytes) => randomBytes(bytes).toString('hex');
const publicFieldNames = ['intent', 'urgency', 'details', 'nextSteps', 'outcome', 'handoff', 'conversationStatus'];
const browserMediaStates = new Set(['connected', 'disconnected', 'muted', 'unmuted', 'speech_started', 'speech_ended', 'stalled', 'recovered']);
const primaryMediaStates = new Set(['connected', 'failed', 'disconnected', 'data_channel_closed', 'remote_track_ended']);
const playbackStates = new Set(['started', 'completed', 'interrupted', 'stalled']);
const providerCloseReasons = new Set(['close_requested', 'expired', 'content', 'remote_hangup', 'connection_lost']);
const browserReasons = new Set(['local_interruption', 'audio_unavailable', 'media_stall', 'track_ended', 'page_closed', 'permission_denied']);
const providerEvents = new Set([
  'session.started', 'session.resumed', 'session.paused', 'session.closed', 'session.delegation.created', 'session.delegation.cancelled',
  'session.delegation.canceled', 'session.thinking.appended', 'session.commentary.appended',
  'session.instructions.appended', 'session.input_transcript.delta', 'session.output_transcript.delta',
  'error',
]);
const handoffCodes = new Set([
  'normal', 'ordinary', 'urgent', 'pending', 'requested', 'waiting', 'accepted', 'connecting', 'connected',
  'failed', 'disconnected', 'missed', 'no_answer', 'caller_disconnect', 'media_failed', 'operator', 'caller',
  'operator_disconnected', 'caller_disconnected', 'urgent_override', 'human_takeover', 'operator_takeover', 'handoff_complete',
  'operator_answered', 'operator_no_answer', 'two_way_audio', 'audio_connection_timeout', 'provider_close_failed',
  'ordinary_handoff', 'urgent_handoff', 'handoff_missed', 'handoff_failed', 'handoff_disconnected',
  'caller_media_failed', 'operator_media_failed', 'safety_check', 'ambiguous_danger', 'caller_reported_safe',
]);
const handoffDiagnosticValues = {
  connectionState: new Set(['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed']),
  iceState: new Set(['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed']),
  gatheringState: new Set(['new', 'gathering', 'complete']),
  signalingState: new Set(['stable', 'have-local-offer', 'have-remote-offer', 'have-local-pranswer', 'have-remote-pranswer', 'closed']),
  trackState: new Set(['live', 'ended']),
  descriptionType: new Set(['offer', 'answer']),
  errorName: new Set(['Error', 'AbortError', 'InvalidAccessError', 'InvalidStateError', 'NotAllowedError', 'NotFoundError',
    'NotReadableError', 'NotSupportedError', 'OperationError', 'OverconstrainedError', 'RTCError', 'SecurityError', 'TypeError']),
};
const handoffDiagnosticFlags = new Set(['remoteTrackMuted', 'audioStarted', 'playbackMuted',
  'descriptionSent', 'tracksInstalled', 'transportReady', 'providerCutoffStarted']);
const playbackReasons = new Set([
  ...browserReasons, 'urgent', 'handoff', 'reset', 'hangup', 'shutdown', 'superseded', 'caller_interrupted',
  'startup_timeout', 'sideband_lost', 'provider_closed', 'provider_failed', 'playback_timeout',
  'stale_revision', 'duplicate', 'no_response', 'no_assistance_requested',
]);
const scenarioIds = new Set(SPF_SCENARIOS.map(({ id }) => id));
const scenarioStatuses = new Set(['playing', 'paused', 'waiting', 'completed', 'failed']);
const maxFragments = 6000;
const maxCallMs = 20 * 60_000;
const providerDrainTimeoutMs = 45_000;

function tokenMatches(value, expected) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) &&
    timingSafeEqual(Buffer.from(value, 'hex'), Buffer.from(expected, 'hex'));
}

function providerId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

function speechId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_:.\-]{1,100}$/.test(value) ? value : undefined;
}

function ms(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maxCallMs ? value : undefined;
}

function browserTime(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function fail(status, error) {
  throw Object.assign(new Error(error), { status, spfPublic: true });
}

export function createSpfSessions({ provider, observability, sse, createPolicy, speechAudio, liveSpeech = false, now = Date.now }) {
  const sessions = new Map();
  const replayMemoryLimit = 128 * 1024 * 1024;
  let replayBytes = 0;

  function create({ scenarioId } = {}) {
    if (scenarioId !== undefined && !scenarioIds.has(scenarioId)) fail(400, 'Unknown scenario.');
    if (sessions.size >= 100) fail(503, 'Reset an existing demo before creating another session.');
    const id = makeToken(12);
    const callerToken = makeToken(32);
    const operatorToken = makeToken(32);
    const transcriptBatches = [];
    const eventIds = new Set();
    const delegations = new Map();
    const speechIds = new Set();
    const playout = new Map();
    const queue = [];
    const dashboard = {
      intent: null, urgency: null, details: [], nextSteps: [], outcome: null, handoff: null, conversationStatus: null,
    };
    let scenario = scenarioId === undefined ? undefined
      : { id: scenarioId, paused: false, status: 'playing', checkpoint: null };
    let state = 'ready';
    let reason = null;
    let startedAt = null;
    let endedAt = null;
    let attempt = null;
    let opening;
    let live;
    let providerSessionId;
    let closureEventSeen = false;
    let providerClosing;
    let acknowledgeDetach;
    let interruption;
    let latestCallerEndMs = 0;
    let latestAssistantEndMs = 0;
    let callerSpeaking = false;
    let callerTurn = 0;
    let localResponseTurn;
    let callerSpeechEndedAt = -Infinity;
    let fragmentCount = 0;
    let providerState = 'idle';
    let lease;
    let muted = false;
    let mediaInterrupted = false;
    let activeSpeech;
    let routineSpeechHeld = false;
    let providerSpeechHeld = false;
    let segment;
    let policy;
    let speechTimer;
    let disclosureDone = false;
    let liveCommand;
    const spokenCaptions = new Map();
    let replay;
    let replayUpload;
    let replayClosed = false;
    let retainedReplayReady = false;
    const unrecordedApplicationIds = new Set();
    const speechAudioRequests = new Map();

    const offset = () => startedAt === null ? 0 : Math.max(0, now() - startedAt);
    const isActive = () => state === 'joining' || state === 'active';
    const diagnostic = (event, payload = {}, level) => {
      if (!/^(voice|audio|policy|handoff)\.[a-z_]+(?:\.[a-z_]+)*$/.test(event)) return;
      const safe = { offsetMs: offset(), providerSessionId };
      const fields = event.startsWith('handoff.peer.')
        ? { transferId: payload.transferId, role: payload.role, elapsedMs: payload.elapsedMs }
        : payload;
      for (const [key, value] of Object.entries(fields)) {
        if (['eventId', 'requestId', 'id', 'clientEventId'].includes(key) &&
            (key === 'id' ? speechId(value) : providerId(value))) safe[key] = value;
        if (['elapsedMs', 'durationMs', 'count', 'revision', 'code', 'startMs', 'endMs'].includes(key) && ms(value) !== undefined) safe[key] = value;
        if (['muted', 'duplicate'].includes(key) && typeof value === 'boolean') safe[key] = value;
        if (key === 'reason' && (playbackReasons.has(value) || handoffCodes.has(value) || providerCloseReasons.has(value))) safe[key] = value;
        if (['status', 'priority', 'role', 'channel'].includes(key) && handoffCodes.has(value)) safe[key] = value;
        if (key === 'transferId' && providerId(value)) safe[key] = value;
        if (key === 'speaker' && (['caller', 'assistant', 'operator'].includes(value))) safe[key] = value;
        if (key === 'state' && (playbackStates.has(value) || browserMediaStates.has(value))) safe[key] = value;
      }
      if (event.startsWith('handoff.')) {
        for (const [key, allowed] of Object.entries(handoffDiagnosticValues)) {
          if (allowed.has(payload[key])) safe[key] = payload[key];
        }
        for (const key of handoffDiagnosticFlags) {
          if (typeof payload[key] === 'boolean') safe[key] = payload[key];
        }
        if (Number.isInteger(payload.audioReadyState) && payload.audioReadyState >= 0 && payload.audioReadyState <= 4) {
          safe.audioReadyState = payload.audioReadyState;
        }
      }
      observability.emit({ sessionId: id, category: event.split('.')[0], event, payload: safe, level });
    };

    const pauses = new Map();

    function pausedTurn(data, speaker, ids) {
      const timed = new Map(data.replay?.intervals.map(item => [item.eventId, item.startMs]));
      return transcriptGroups(data.transcript, timed, data.handoff).flat().find(group =>
        group.streamId === speaker + ':provider' && group.fragments.length === ids.length &&
        group.fragments.every((part, i) => part.eventId === ids[i] && !part.unrecorded) &&
        (!data.replay || timed.has(ids[0]) && timed.has(ids.at(-1))));
    }

    function observePause({ speaker, ids, durationMs, pauseMs }) {
      if (state !== 'active' || replayClosed || !['caller', 'assistant'].includes(speaker) || pauses.has(speaker) ||
          !Array.isArray(ids) || !ids.length || ids.length > 256 || !ids.every(providerId) ||
          !Number.isInteger(pauseMs) || pauseMs < 900 || pauseMs > 1550 ||
          !Number.isInteger(durationMs) || durationMs < pauseMs + 1200 || durationMs > 20_000) return;
      const group = pausedTurn(originalSnapshot('operator'), speaker, ids);
      if (!group) return;
      const span = group.fragments.at(-1).endMs - group.fragments[0].offsetMs;
      if (!Number.isFinite(span) || Math.abs(durationMs - span) > 550) return;
      if (speaker === 'assistant' && ![...spokenCaptions].some(([id, spoken]) =>
        playout.get(id)?.state === 'completed' && spoken.ids.length === ids.length &&
        spoken.ids.every((event, i) => event === ids[i]))) return;
      pauses.set(speaker, ids);
      sse.broadcast(id, 'snapshot', role => role === 'operator' ? snapshot(role) : null);
    }

    const translations = createOperatorTranslations(provider.translate, () => {
      if (state !== 'reset') sse.broadcast(id, 'snapshot', role => role === 'operator' ? snapshot(role) : null);
    });

    function snapshot(role = 'operator') {
      const data = originalSnapshot(role);
      if (role !== 'operator' || state === 'reset') return data;
      const view = translations.project(data, attempt);
      if (!pauses.size) return view;
      const observations = {};
      for (const [speaker, ids] of pauses) {
        if (pausedTurn(view, speaker, ids)) observations[ids[0]] = 'Long pause';
      }
      return { ...view, observations };
    }

    function originalSnapshot(role = 'operator') {
      const base = {
        id, state, reason, startedAt, endedAt, muted, serverTime: now(), providerState,
        ...(scenario && { scenario }),
      };
      if (role === 'operator') {
        const fragments = transcript();
        if (!spokenCaptions.size) return { ...base, ...dashboard, transcript: fragments, replay: replay?.summary };
        const captions = new Map(fragments.filter(fragment => fragment.streamId === 'assistant:provider')
          .map(fragment => [fragment.eventId, fragment]));
        for (const [id, spoken] of spokenCaptions) {
          const status = playout.get(id)?.state;
          if (status !== 'interrupted' && status !== 'stalled') continue;
          for (const eventId of spoken.ids) {
            const caption = captions.get(eventId);
            if (caption?.sequence >= spoken.firstSequence) caption.playbackState = status;
          }
        }
        const nextSteps = dashboard.nextSteps.map(step => {
          const spoken = spokenCaptions.get(step.speechId ?? step.transcriptFlag?.speechId);
          if (!spoken) return step;
          const spokenEvidence = spoken.ids
            .filter(eventId => captions.get(eventId)?.sequence >= spoken.firstSequence)
            .map(eventId => ({ eventId }));
          return spokenEvidence.length ? { ...step, spokenEvidence } : step;
        });
        return { ...base, ...dashboard, nextSteps, transcript: fragments, replay: replay?.summary };
      }
      const callerHandoff = dashboard.handoff && {
        state: dashboard.handoff.state,
        status: dashboard.handoff.callerStatus ?? dashboard.handoff.status,
        transferId: dashboard.handoff.transferId,
        priority: dashboard.handoff.priority,
        fallbackScheduled: dashboard.handoff.fallbackScheduled,
        fallbackVia: dashboard.handoff.fallbackVia,
        source: dashboard.handoff.source,
        fallback: dashboard.handoff.fallback,
        cutoffPending: dashboard.handoff.cutoffPending,
        activationPending: dashboard.handoff.activationPending,
      };
      const freshStart = !callerSpeaking && interruption?.boundary !== undefined &&
        interruption.outputStart >= Math.max(interruption.boundary, interruption.afterOutput, latestCallerEndMs)
        ? interruption.outputStart : undefined;
      return {
        ...base, handoff: callerHandoff, speech: activeSpeech, liveSpeech,
        routineSpeechHeld: routineSpeechHeld || mediaHoldsSpeech(activeSpeech),
        providerSpeechHeld,
        freshProviderSpeech: freshStart !== undefined ? interruption.id : undefined,
        freshProviderStart: freshStart,
        failedProviderYield: interruption?.failed ? interruption.id : undefined,
      };
    }

    function notify(event) {
      try {
        Promise.resolve(policy?.onEvent?.(event)).catch(() => diagnostic('policy.event_failed'));
      } catch {
        diagnostic('policy.event_failed');
      }
    }

    function publish() {
      sse.broadcast(id, 'snapshot', snapshot);
    }

    function setScenarioPlayback({ paused, status, checkpoint = scenario?.checkpoint }) {
      if (!scenario || state === 'reset') fail(409, 'This scenario run is no longer available.');
      if (typeof paused !== 'boolean') fail(400, 'Invalid scenario pause state.');
      const pauseChanged = scenario.paused !== paused;
      status ??= pauseChanged ? (paused ? 'paused' : 'playing') : scenario.status;
      if (!scenarioStatuses.has(status)) fail(400, 'Invalid scenario status.');
      if (checkpoint !== null && (typeof checkpoint !== 'string' || checkpoint.length > 160 ||
          !checkpoint.trim() || /[\u0000-\u001f\u007f]/.test(checkpoint))) {
        fail(400, 'Invalid scenario checkpoint.');
      }
      if (pauseChanged || scenario.status !== status || scenario.checkpoint !== checkpoint) {
        const wasPaused = scenario.paused || retainedReplayReady;
        if (scenario.id === 'unclear-call' && status === 'completed' && state === 'active' &&
            dashboard.handoff?.priority === 'ordinary' && dashboard.handoff.status === 'waiting') {
          retainedReplayReady = true;
        }
        scenario = { ...scenario, paused, status, checkpoint };
        const deadlinesPaused = paused || retainedReplayReady;
        if (wasPaused !== deadlinesPaused) notify({ type: 'scenario-playback', paused: deadlinesPaused });
        publish();
      }
      return { ok: true, scenario };
    }

    function update(fields) {
      if (state === 'reset') return false;
      for (const key of publicFieldNames) {
        if (Object.hasOwn(fields, key)) dashboard[key] = fields[key];
      }
      publish();
      return true;
    }

    function transcript() {
      return transcriptBatches.flatMap(({ entries, firstReceipt, lastReceipt }) => {
        if (firstReceipt === undefined) return entries.map(({ receiptMs, ...fragment }) => {
          const playbackState = fragment.streamId === 'assistant:application'
            ? playout.get(fragment.eventId)?.state : undefined;
          return playbackState === 'interrupted' || playbackState === 'stalled'
            ? { ...fragment, playbackState } : fragment;
        });
        const ordered = [...entries].sort((a, b) => a.offsetMs - b.offsetMs || a.sequence - b.sequence);
        const initialOffset = ordered[0].offsetMs;
        const displayTime = value => Math.min(lastReceipt, firstReceipt + value - initialOffset);
        return ordered.map(({ receiptMs, ...fragment }) => ({
          ...fragment, displayOffsetMs: displayTime(fragment.offsetMs),
          displayEndMs: displayTime(Math.max(fragment.offsetMs, fragment.endMs ?? fragment.offsetMs)),
        }));
      });
    }

    function appendFragment({
      eventId, speaker, text, offsetMs, endMs, providerStartMs, streamId, receiptMs = offset(), transcriptOnly = false, source,
    }) {
      if (replayClosed && !transcriptOnly) return;
      if (fragmentCount >= maxFragments) {
        finish('playback_timeout');
        return;
      }
      const fragment = { eventId, speaker, text, offsetMs, endMs, streamId, receiptMs, sequence: fragmentCount++, ...(source && { source }), ...(transcriptOnly && { unrecorded: true }) };
      if (streamId.endsWith(':provider')) {
        let batch = transcriptBatches.at(-1);
        if (batch?.firstReceipt === undefined) {
          batch = { entries: [], firstReceipt: receiptMs };
          transcriptBatches.push(batch);
        }
        batch.entries.push(fragment);
        batch.lastReceipt = receiptMs;
      } else {
        transcriptBatches.push({ entries: [fragment] });
      }
      diagnostic('voice.transcript_fragment', { eventId, speaker, startMs: offsetMs, endMs });
      if (!streamId.endsWith(':scenario')) notify({ type: 'fragment', ...fragment, providerStartMs });
      publish();
      return fragment;
    }

    function publishLiveDisclosure(command) {
      const text = command.disclosureText.trim();
      if (command.disclosureOffset === undefined || !text) return;
      if (!command.disclosureFragment) {
        command.disclosureFragment = appendFragment({
          eventId: command.id, speaker: 'assistant', text, offsetMs: command.disclosureOffset,
          streamId: 'assistant:application',
        });
      } else if (command.disclosureFragment.text !== text) {
        command.disclosureFragment.text = text;
        publish();
      }
    }

    function mediaHoldsSpeech(item) {
      return Boolean(item?.requiresHealthyInput && (muted || mediaInterrupted));
    }

    function speechHeld(item) {
      return mediaHoldsSpeech(item) || item.deferDuringCallerTurn && routineSpeechHeld;
    }

    function resetSpeechTimer() {
      clearTimeout(speechTimer);
      const item = activeSpeech;
      const waiting = !playout.has(item.id);
      if (waiting && speechHeld(item)) return;
      const minimumPlaybackWindow = !liveSpeech ? 18_000
        : item.id === 'scam-bank-language-transition' ? 8_000
        : item.id.startsWith('scam-check-transfer:clarify') ? 11_000
        : usesFixedLiveWording(item.id) ? 48_000
        : /:(?:zh|ms|ta)(?::|$)/.test(item.id) ? 32_000 : 18_000;
      const timeout = waiting && segment && item.priority !== 'urgent' && !item.preemptProvider
        ? providerDrainTimeoutMs : Math.max(minimumPlaybackWindow, item.text.length * 105);
      speechTimer = setTimeout(() => {
        if (activeSpeech === item) settleSpeech('stalled', 'playback_timeout');
      }, timeout);
      speechTimer.unref?.();
    }

    function setProviderSegment(next) {
      if (segment === next) return;
      segment = next;
      if (activeSpeech && !playout.has(activeSpeech.id) && activeSpeech.priority !== 'urgent' && !activeSpeech.preemptProvider) {
        resetSpeechTimer();
      }
    }

    function deferRoutineSpeech(held) {
      if (routineSpeechHeld === held) return;
      routineSpeechHeld = held;
      if (activeSpeech?.deferDuringCallerTurn && !playout.has(activeSpeech.id)) resetSpeechTimer();
      if (!held) settleProviderRecovery();
      publish();
    }

    function holdProviderSpeech(held) {
      if (providerSpeechHeld === held) return;
      providerSpeechHeld = held;
      if (!held) settleProviderRecovery();
      publish();
    }

    function advanceSpeech() {
      if (state !== 'active' || activeSpeech || !disclosureDone || queue.length === 0) return;
      const next = queue.findIndex(item => !speechHeld(item));
      [activeSpeech] = queue.splice(Math.max(next, 0), 1);
      resetSpeechTimer();
      publish();
    }

    function settleSpeech(status, interruptionReason) {
      if (!activeSpeech) return;
      const item = activeSpeech;
      const heard = playout.get(item.id);
      speechAudioRequests.get(item)?.controller.abort();
      speechAudioRequests.delete(item);
      activeSpeech = undefined;
      clearTimeout(speechTimer);
      if (heard?.state !== status) {
        playout.set(item.id, { state: status });
        diagnostic(`audio.playback_${status}`, { id: item.id, reason: interruptionReason });
        notify({ type: 'playback', state: status, id: item.id, reason: interruptionReason, offsetMs: offset() });
      }
      advanceSpeech();
      publish();
    }

    function speak({
      id: itemId, text, language, priority = 'normal', deferDuringCallerTurn = false, requiresHealthyInput = false, preemptProvider = false,
    }) {
      if (liveSpeech && providerState !== 'open') return false;
      if (!isActive() || !speechId(itemId) || typeof text !== 'string' || !text.trim() || text.length > 1500) return false;
      if (speechIds.has(itemId)) {
        diagnostic('audio.speech_duplicate', { id: itemId, duplicate: true });
        return false;
      }
      speechIds.add(itemId);
      if (priority === 'urgent') cancelSpeech('urgent');
      if (!deferDuringCallerTurn && activeSpeech && speechHeld(activeSpeech) && !playout.has(activeSpeech.id)) {
        queue.unshift(activeSpeech);
        activeSpeech = undefined;
        clearTimeout(speechTimer);
      }
      queue.push({
        id: itemId, text, priority: priority === 'urgent' ? 'urgent' : 'normal', deferDuringCallerTurn,
        ...(language && { language }),
        ...(requiresHealthyInput && { requiresHealthyInput }),
        ...(preemptProvider && { preemptProvider }),
      });
      diagnostic('audio.speech_queued', { id: itemId });
      advanceSpeech();
      return true;
    }

    function cancelSpeech(cause = 'superseded', id) {
      if (id === undefined) queue.length = 0;
      else {
        const index = queue.findIndex(item => item.id === id);
        if (index >= 0) queue.splice(index, 1);
      }
      if (id === undefined || activeSpeech?.id === id) settleSpeech('interrupted', cause);
    }

    function cancelDelegations(cause) {
      for (const job of delegations.values()) {
        if (job.settled) continue;
        job.settled = true;
        job.controller.abort();
        diagnostic('voice.delegation_cancelled', { requestId: job.id, reason: cause, elapsedMs: now() - job.createdAt });
      }
    }

    function interruptProviderSegment(cause) {
      if (!segment) return;
      const interrupted = segment;
      setProviderSegment(null);
      playout.set(interrupted, { state: 'interrupted' });
      diagnostic('audio.playback_interrupted', { id: interrupted, reason: cause });
      notify({ type: 'playback', id: interrupted, state: 'interrupted', reason: cause, offsetMs: offset() });
    }

    function requestProviderYield(id, retry = false) {
      const command = 'yield-' + id + (retry ? '-retry' : '');
      const gate = {
        id, command, afterOutput: latestAssistantEndMs, retry,
        recovery: retry ? interruption?.recovery : undefined,
      };
      interruption = gate;
      const sent = live?.send({
        type: 'session.instructions.append',
        event_id: command,
        delegation_id: null,
        content: liveSpeech
          ? 'Stop the previous reply now and listen. Wait for fresh caller information or the latest verified backend update. Do not resume obsolete advice.'
          : 'Yield now. Stop the previous reply. Give the caller time to finish speaking and let the application deliver its prompts. Then respond only to new caller information without resuming the interrupted reply.',
      });
      if (!sent) gate.failed = true;
      diagnostic(sent ? 'voice.provider_yield_requested' : 'voice.provider_yield_failed', { id, clientEventId: command });
      return sent ? 'requested' : 'command_failed';
    }

    function settleProviderRecovery() {
      const recovery = interruption?.recovery;
      if (!recovery || recovery.outcome || routineSpeechHeld || providerSpeechHeld) return;
      if (recovery.turn !== callerTurn || localResponseTurn === callerTurn || activeSpeech || queue.length || dashboard.handoff) {
        recovery.outcome = 'superseded';
      } else if (providerState === 'open' && speak({
        id: 'recovery:' + interruption.id,
        text: 'The AI audio did not come through. You can continue speaking or ask for the demo operator.',
      })) {
        recovery.outcome = 'scheduled';
      } else {
        recovery.outcome = 'unavailable';
      }
    }

    function closeProvider(cause = 'handoff') {
      if (providerClosing || providerState === 'closed') return providerClosing ?? opening;
      const current = live;
      live = undefined;
      providerState = current ? 'closing' : 'closed';
      interruptProviderSegment(cause);
      cancelDelegations(cause);
      diagnostic('voice.provider_closing', { reason: cause });
      if (current) {
        const detached = cause !== 'human_takeover' ? Promise.resolve(true) : new Promise((resolve) => {
          const timer = setTimeout(() => {
            acknowledgeDetach = undefined;
            resolve(false);
          }, 3000);
          timer.unref?.();
          acknowledgeDetach = () => {
            clearTimeout(timer);
            acknowledgeDetach = undefined;
            resolve(true);
          };
        });
        providerClosing = detached.then(async (senderDetached) => {
          try {
            const confirmed = await current.close();
            if (confirmed === false || !closureEventSeen) throw new Error('GPT-Live did not confirm finalization.');
            if (!senderDetached) throw new Error('The caller did not confirm provider detachment.');
          } finally {
            providerState = 'closed';
            publish();
          }
        });
        void providerClosing.catch(() => diagnostic('voice.provider_close_failed'));
      }
      publish();
      return providerClosing ?? opening;
    }

    function finish(cause = 'hangup') {
      if (state === 'review' || state === 'reset') return false;
      state = 'review';
      reason = cause;
      endedAt = startedAt !== null ? now() : null;
      clearTimeout(lease);
      replayClosed = true;
      cancelSpeech(cause);
      closeProvider(cause);
      diagnostic('voice.call_ended', { reason: cause });
      notify({ type: 'call', state, reason: cause });
      try {
        policy?.close?.();
      } catch {
        diagnostic('policy.close_failed');
      }
      publish();
      return true;
    }

    function reset(cause = 'reset') {
      finish(cause);
      state = 'reset';
      translations.reset();
      pauses.clear();
      notify({ type: 'call', state, reason: cause });
      sse.broadcast(id, 'reset', { id });
      sse.closeSession(id, cause);
      sessions.delete(id);
      fragmentCount = 0;
      replayUpload?.cancel();
      if (replay) replayBytes -= replay.wav.length;
      replay = undefined;
      unrecordedApplicationIds.clear();
      for (const { controller } of speechAudioRequests.values()) controller.abort();
      speechAudioRequests.clear();
      transcriptBatches.length = 0;
      eventIds.clear();
      playout.clear();
      spokenCaptions.clear();
      delegations.clear();
    }

    function sendDelegate(job, payload) {
      if (!live?.send(payload)) return false;
      diagnostic('voice.delegation_responded', { requestId: job.id, elapsedMs: now() - job.createdAt });
      return true;
    }

    function delegate(event) {
      const requestId = providerId(event.delegation?.id);
      if (!requestId || event.delegation.target !== 'client') return;
      if (delegations.has(requestId)) {
        diagnostic('voice.delegation_duplicate', { requestId, duplicate: true });
        return;
      }
      const job = { id: requestId, createdAt: now(), controller: new AbortController(), settled: false };
      delegations.set(requestId, job);
      diagnostic('voice.delegation_created', { requestId, eventId: providerId(event.event_id) });
      live?.send({ type: 'session.thinking.append', event_id: 'ack_' + makeToken(8), delegation_id: requestId, content: '' });
      notify({
        type: 'delegation', requestId, eventId: providerId(event.event_id), offsetMs: ms(event.offset_ms) ?? offset(),
        input: null, signal: job.controller.signal,
        respond(result) {
          if (job.settled || providerState !== 'open' || !isActive() || typeof result !== 'string' || result.length > 1500) return false;
          job.settled = true;
          return sendDelegate(job, { type: 'session.thinking.append', event_id: 'result_' + makeToken(8), delegation_id: requestId, content: result });
        },
      });
    }

    function onProviderEvent(event) {
      if (event?.type === 'session.closed') {
        if (closureEventSeen) return;
        closureEventSeen = true;
        diagnostic('voice.provider_closed', { eventId: providerId(event.event_id), reason: event.reason });
        if (isActive() && providerState !== 'closed' && providerState !== 'closing') finish('provider_closed');
        return;
      }
      if (!isActive() || !providerEvents.has(event?.type) || providerState !== 'open') return;
      const eventId = providerId(event.event_id);
      if (eventId && eventIds.has(eventId)) {
        diagnostic('voice.provider_duplicate', { eventId, duplicate: true });
        return;
      }
      if (eventId && eventIds.size < maxFragments * 2) eventIds.add(eventId);
      switch (event.type) {
        case 'session.input_transcript.delta':
        case 'session.output_transcript.delta': {
          if (!eventId || typeof event.delta !== 'string' || !event.delta || event.delta.length > 3000) return;
          const speaker = event.type === 'session.input_transcript.delta' ? 'caller' : 'assistant';
          if (speaker === 'assistant' && liveCommand?.streamedDisclosure && !disclosureDone) {
            liveCommand.disclosureText = (liveCommand.disclosureText + event.delta).slice(0, 3000);
            if (playout.get(liveCommand.id)?.state === 'started') publishLiveDisclosure(liveCommand);
          }
          if (liveSpeech && !disclosureDone) return;
          const end = ms(event.end_ms);
          const start = ms(event.start_ms);
          if (speaker === 'caller' && end !== undefined) latestCallerEndMs = Math.max(end, latestCallerEndMs);
          if (speaker === 'assistant' && end !== undefined && start !== undefined && end > start) {
            latestAssistantEndMs = Math.max(end, latestAssistantEndMs);
            if (interruption) interruption.outputStart = Math.max(interruption.outputStart ?? 0, start);
          }
          const fragment = {
            eventId, speaker, text: event.delta, offsetMs: start ?? offset(),
            endMs: end, providerStartMs: start, streamId: speaker + ':provider', receiptMs: offset(),
          };
          if (liveSpeech && speaker === 'assistant' && !segment &&
              !(activeSpeech && liveCommand?.id === activeSpeech.id)) return;
          appendFragment(fragment);
          break;
        }
        case 'session.delegation.created':
          delegate(event);
          break;
        case 'session.delegation.canceled':
        case 'session.delegation.cancelled': {
          const requestId = providerId(event.delegation?.id ?? event.delegation_id);
          const job = delegations.get(requestId);
          if (job && !job.settled) {
            job.settled = true;
            job.controller.abort();
            diagnostic('voice.delegation_cancelled', { requestId, eventId });
          }
          break;
        }
        case 'session.started':
        case 'session.resumed':
        case 'session.paused':
          diagnostic('voice.provider_' + event.type.split('.')[1], { eventId });
          break;
        case 'session.instructions.appended':
          if (interruption && !interruption.failed && event.client_event_id === interruption.command) {
            const boundary = ms(event.end_ms);
            if (boundary !== undefined) {
              interruption.boundary = Math.max(interruption.boundary ?? 0, boundary);
              publish();
            }
          }
          diagnostic('voice.provider_acknowledged', { eventId, clientEventId: providerId(event.client_event_id) });
          break;
        case 'error':
          if (interruption && event.error?.client_event_id === interruption.command) {
            interruption.failed = true;
            interruption.boundary = undefined;
            if (interruption.recovery && !interruption.retry) requestProviderYield(interruption.id, true);
            publish();
          }
          diagnostic('voice.provider_event_error', { eventId, clientEventId: providerId(event.error?.client_event_id) }, 'error');
          break;
        default:
          diagnostic('voice.provider_acknowledged', { eventId, clientEventId: providerId(event.client_event_id) });
      }
    }

    async function offer(body) {
      if (state !== 'ready') fail(409, 'This demo session already has a call.');
      if (typeof body.sdp !== 'string' || !/^v=0\r?\n/.test(body.sdp) || !/^[a-f0-9]{32}$/.test(body.attempt ?? '')) {
        fail(400, 'A valid WebRTC offer and call attempt are required.');
      }
      attempt = body.attempt;
      state = 'joining';
      providerState = 'opening';
      startedAt = now();
      lease = setTimeout(() => finish('startup_timeout'), liveSpeech ? 55_000 : 32_000);
      lease.unref?.();
      notify({ type: 'call', state });
      publish();
      diagnostic('voice.provider_opening');
      const earlyEvents = [];
      try {
        opening = provider.open({
          sdp: body.sdp,
          ...(liveSpeech && { liveSpeech }),
          onEvent(event) {
            if (live || providerState === 'closed' || providerState === 'closing') onProviderEvent(event);
            else if (providerEvents.has(event?.type) && earlyEvents.length < 150) earlyEvents.push(event);
          },
          onDisconnect(cause) {
            if (isActive() && providerState !== 'closed' && providerState !== 'closing') finish(cause);
          },
        });
        const connection = await opening;
        providerSessionId = providerId(connection.id);
        if (!isActive() || providerState === 'closed') {
          await connection.close();
          fail(409, 'This call ended during startup.');
        }
        live = connection;
        providerState = 'open';
        diagnostic('voice.provider_attached');
        for (const event of earlyEvents) onProviderEvent(event);
        publish();
        return { sdp: connection.sdp, ...(liveSpeech && { liveSpeech }) };
      } catch (error) {
        if (!isActive()) fail(409, 'This call ended during startup.');
        diagnostic('voice.provider_open_failed', {}, 'error');
        finish('provider_failed');
        if (error?.status === 503 && error?.code === 'unconfigured') fail(503, 'GPT-Live is not configured on this server.');
        fail(502, 'Could not connect to GPT-Live.');
      } finally {
        opening = undefined;
      }
    }

    function assertAttempt(body) {
      if (!isActive() || !attempt || body.attempt !== attempt) fail(409, 'This call attempt is no longer active.');
    }

    function replayAllowed(attemptId) {
      if (!attempt || attemptId !== attempt || state === 'reset') fail(409, 'This call attempt has ended.');
      if (!replayClosed && !retainedReplayReady) fail(409, 'This call is still active.');
      if (replay) fail(409, 'A recording is already available.');
    }

    async function uploadReplay(attemptId, bytes, read) {
      replayAllowed(attemptId);
      if (replayUpload) fail(409, 'A recording upload is already in progress.');
      if (!Number.isSafeInteger(bytes) || bytes <= 0) fail(411, 'A recording size is required.');
      if (bytes > maxReplayBytes) fail(413, 'Recording is too large.');
      if (replayBytes + bytes > replayMemoryLimit) fail(503, 'No memory is available for this recording.');
      const controller = new AbortController();
      const upload = { cancel: () => {
        controller.abort();
        release();
      } };
      function release() {
        if (replayUpload !== upload) return;
        replayBytes -= bytes;
        replayUpload = undefined;
      }
      replayBytes += bytes;
      replayUpload = upload;
      try {
        const body = await read(bytes, controller.signal);
        replayAllowed(attemptId);
        if (body.length !== bytes) fail(400, 'Recording is incomplete.');
        const simulatedHandoff = dashboard.handoff?.simulated ? dashboard.handoff : undefined;
        replay = createSpfReplay(body, transcriptBatches.flatMap(batch => batch.entries.filter(entry => !entry.unrecorded)),
          unrecordedApplicationIds, simulatedHandoff?.connectedOffsetMs);
        replayBytes += replay.wav.length;
        publish();
      } finally {
        release();
      }
    }

    async function prepareSpeech(body) {
      assertAttempt(body);
      const item = activeSpeech;
      if (liveSpeech || !item || item.id !== body.id || !speechAudio) fail(404, 'Recordable guidance is unavailable.');
      let pending = speechAudioRequests.get(item);
      if (!pending) {
        const controller = new AbortController();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(2900)]);
        pending = { controller, audio: Promise.resolve().then(() => speechAudio(item.text, signal, item.id)).catch(() => null) };
        speechAudioRequests.set(item, pending);
      }
      const audio = await pending.audio;
      assertAttempt(body);
      if (activeSpeech !== item || !audio || audio.length > 4 * 1024 * 1024) fail(404, 'Recordable guidance is unavailable.');
      return audio;
    }

    function requestLiveSpeech(id) {
      if (!liveSpeech || providerState !== 'open') fail(409, 'Atlas live speech is unavailable.');
      const disclosure = id === 'demo-disclosure' && state === 'joining' && !disclosureDone;
      const item = activeSpeech;
      if (!disclosure && (state !== 'active' || !item || item.id !== id)) {
        fail(409, 'This speech request is no longer active.');
      }
      if (liveCommand?.id === id) return { ok: true };
      if (!disclosure && speechHeld(item)) {
        diagnostic('voice.live_speech_held', { id });
        return { ok: false, outcome: 'held' };
      }
      const exact = usesFixedLiveWording(id);
      const englishForm = item?.language === 'en' && id.startsWith('lost-form-answer:');
      const tamilClarification = id.startsWith('scam-check-transfer:clarify');
      const closing = /^(?:lost|neighbour|scam)-close:\d+$/.test(id);
      const type = exact || item?.language || tamilClarification || closing ? 'session.instructions.append' : 'session.commentary.append';
      const text = disclosure ? ATLAS_DISCLOSURE : item.text;
      const question = /[?？]$/.test(text);
      const ordinaryQuestion = question && !/^(?:handoff-|recovery-)/.test(id) && item?.priority !== 'urgent';
      const delivery = id === 'scam-check-transfer'
        ? 'Give the caller a moment, then ask gently and without rushing. Skip filler sounds. '
        : ordinaryQuestion
        ? 'Ask the approved question gently and directly. Use words if a brief acknowledgment would help. Skip filler sounds. '
        : 'Start directly, without filler sounds or a preamble. ';
      const language = item?.language === 'zh' || /:zh(?::|$)/.test(id) ? 'Mandarin only' :
        item?.language === 'ms' || /:ms(?::|$)/.test(id) ? 'Malay only' :
        item?.language === 'ta' || /:ta(?::|$)/.test(id) ? 'Tamil only' :
        item?.language === 'en' ? 'English only' : 'the caller’s current language';
      const followup = /^lost-form-answer:/.test(id)
        ? ' Explain this briefly in your own words, then listen. Do not ask a follow-up question.'
        : ' Explain this briefly in your own words, then listen.';
      const content = id === 'recovery-silence-check'
        ? 'Ask once in English only. Read exactly without a preface or extra words, then listen: <say>' + text + '</say>'
        : id === 'recovery-repeat-request'
        ? 'Ask once in English unless the caller clearly established another language. No preface or extra words. Then listen. ' + text
        : englishForm
        ? 'Reply briefly in English only, using all of the approved details below. Start directly and then listen. ' + text
        : tamilClarification
        ? 'Ask this one short question aloud now in Tamil only, then listen: ' + text
        : /^scam-bank-first(?::|$)/.test(id) && !item?.language && /\p{Script=Tamil}/u.test(text)
        ? 'Give this guidance in one reply. Start with the Tamil language transition, then give all the bank instructions in English. Use only these approved details, then listen. ' + text
        : exact
        ? (item?.language ? 'Speak now in ' + language + '. ' : '') +
          'Read each word exactly, including any amounts and currency. Start with the first word of the passage without any cue, acknowledgement or introduction. Stop after the last word: <say>' + text + '</say>'
        : id === 'handoff-notice' && item.language === 'ms'
        ? 'Switch immediately to Malay only. Start with “Saya”. No thanks, acknowledgement, English preface or extra words. Say only this, then listen: <say>' + text + '</say>'
        : id === 'handoff-demo-address-ack:ms'
        ? 'Say this one short sentence in Malay only, then stop talking: ' + text + ' No introduction, extra statement, or question.'
        : closing
        ? 'Say this short closing once in English, starting with its first word, then stop: <say>' + text + '</say>'
        : 'Speak now in ' + language + ' using only this approved information. ' +
          delivery + text +
          (id === 'handoff-notice' && question ? ' Announce the handoff, ask this location question, then listen.' : question ? ' Ask this one question in your own words, then listen.' : followup);
      const eventId = 'speak_' + makeToken(8);
      if (!live?.send({ type, event_id: eventId, delegation_id: null, content })) {
        fail(502, 'Atlas could not request live speech.');
      }
      liveCommand = {
        id, eventId, firstSequence: fragmentCount,
        ...(disclosure && { streamedDisclosure: true, disclosureText: '' }),
      };
      diagnostic('voice.live_speech_requested', { id, clientEventId: eventId });
      return { ok: true };
    }

    function media(body) {
      assertAttempt(body);
      if (body.kind === 'pause') {
        observePause(body);
        return { ok: true };
      }
      if (body.kind === 'playback') return playback(body);
      if (body.kind === 'live-speech') return requestLiveSpeech(body.id);
      if (body.kind === 'primary' && primaryMediaStates.has(body.state)) {
        diagnostic('voice.primary_' + body.state);
        return { ok: true };
      }
      if (body.kind === 'media' && body.state === 'provider_detached') {
        if (providerState !== 'closing' || !acknowledgeDetach) fail(409, 'There is no provider detachment pending.');
        diagnostic('voice.provider_detached');
        acknowledgeDetach();
        return { ok: true };
      }
      if (body.kind === 'media' && body.state === 'provider_yield') {
        const id = speechId(body.id);
        const stalled = /^provider-[1-9]\d{0,4}$/.test(id) && playout.get(id)?.state === 'stalled';
        const unheard = /^provider-gate-[1-9]\d{0,4}$/.test(id) &&
          (callerSpeaking || now() - callerSpeechEndedAt < 840 || activeSpeech);
        if (!id || providerState !== 'open' || segment) return { ok: true, outcome: 'unavailable' };
        if (interruption?.id === id) return { ok: true, outcome: interruption.failed ? 'command_failed' : 'requested' };
        if (interruption || (!stalled && !unheard)) return { ok: true, outcome: 'unavailable' };
        const outcome = requestProviderYield(id);
        publish();
        return { ok: true, outcome };
      }
      if (body.kind === 'media' && body.state === 'playback_blocked') {
        if (localResponseTurn === callerTurn) return { ok: true, outcome: 'superseded' };
        if (providerState !== 'open' || !interruption || interruption.id !== body.id) return { ok: true, outcome: 'unavailable' };
        if (!interruption.recovery) {
          const { id, failed, retry } = interruption;
          interruption.recovery = { turn: callerTurn };
          diagnostic('voice.provider_playback_blocked', { id });
          if (failed && !retry) requestProviderYield(id, true);
        }
        settleProviderRecovery();
        publish();
        return { ok: true, outcome: interruption.recovery.outcome ?? 'scheduled' };
      }
      if (body.kind !== 'media' || !browserMediaStates.has(body.state)) fail(400, 'Unknown media event.');
      const { state: mediaState } = body;
      if (mediaState === 'connected' && state === 'joining') {
        if (providerState !== 'open') fail(409, 'GPT-Live is still connecting.');
        clearTimeout(lease);
        lease = setTimeout(() => finish('shutdown'), maxCallMs);
        lease.unref?.();
        state = 'active';
        notify({ type: 'call', state });
      }
      if (providerState !== 'open' && ['disconnected', 'stalled', 'recovered'].includes(mediaState)) return { ok: true };
      const currentSpeech = activeSpeech;
      const wasMediaHeld = mediaHoldsSpeech(currentSpeech);
      if (mediaState === 'muted' || mediaState === 'unmuted') muted = mediaState === 'muted';
      if (mediaState === 'stalled' || mediaState === 'disconnected') mediaInterrupted = true;
      if (mediaState === 'recovered' || mediaState === 'connected') mediaInterrupted = false;
      if (mediaState === 'speech_started' && !callerSpeaking) {
        callerSpeaking = true;
        callerTurn += 1;
      }
      if (mediaState === 'speech_ended' && callerSpeaking) {
        callerSpeaking = false;
        callerSpeechEndedAt = now();
      }
      const cause = browserReasons.has(body.reason) ? body.reason : undefined;
      diagnostic(`voice.media_${mediaState}`, { state: mediaState, muted, reason: cause });
      notify({
        type: 'media', state: mediaState, muted, reason: cause, offsetMs: offset(),
        browserTimeMs: mediaState === 'speech_started' ? browserTime(body.browserTimeMs) : undefined,
        ...(mediaState === 'speech_started' && scenarioId === 'recent-scam-transfer' && body.clip === 'scam-transfer' && { clip: body.clip }),
      });
      if (mediaState === 'disconnected' && providerState !== 'closed') finish(cause ?? 'sideband_lost');
      if (activeSpeech && activeSpeech === currentSpeech && wasMediaHeld !== mediaHoldsSpeech(activeSpeech) &&
          !playout.has(activeSpeech.id)) resetSpeechTimer();
      advanceSpeech();
      publish();
      return { ok: true };
    }

    function playback(body) {
      const id = speechId(body.id);
      const status = body.state;
      const remote = /^provider-[1-9]\d{0,4}$/.test(id ?? '');
      const disclosure = id === 'demo-disclosure';
      if (!id || !playbackStates.has(status) || (!remote && !disclosure && activeSpeech?.id !== id)) {
        fail(409, 'This playback item is no longer active.');
      }
      if (!remote && !disclosure && status === 'started' && activeSpeech.requiresHealthyInput &&
          !playout.has(id) && speechHeld(activeSpeech)) fail(409, 'This playback item is on hold.');
      const previousPlayback = playout.get(id);
      const previous = previousPlayback?.state;
      if (previous === status) return { ok: true };
      if (remote && providerState !== 'open') fail(409, 'The provider audio has closed.');
      if ((previous && previous !== 'started') || (!previous && status === 'completed')) fail(409, 'Invalid playback transition.');
      if (remote) {
        if (status === 'started' && segment && segment !== id) fail(409, 'Another provider segment is playing.');
        if (status === 'started') {
          setProviderSegment(id);
          interruption = undefined;
        }
        if (status !== 'started' && segment === id) setProviderSegment(null);
      }
      const cause = browserReasons.has(body.reason) ? body.reason : undefined;
      if (!remote && liveCommand?.id === id && Array.isArray(body.captionIds) &&
          (status === 'started' || previous === 'started')) {
        const ids = [...new Set(body.captionIds.slice(0, 256).filter(providerId))];
        if (ids.length) spokenCaptions.set(id, { ids, firstSequence: liveCommand.firstSequence });
      }
      playout.set(id, { state: status, callerTurn: !remote && !disclosure && status === 'started' ? callerTurn : undefined });
      if (!remote && !disclosure && status === 'completed' && !id.startsWith('recovery:')) {
        localResponseTurn = previousPlayback.callerTurn;
      }
      if (remote && previous === 'started' && status === 'interrupted' && cause === 'local_interruption') {
        requestProviderYield(id);
        publish();
      }
      if (disclosure && status === 'completed') disclosureDone = true;
      diagnostic(`audio.playback_${status}`, { id, reason: cause, durationMs: ms(body.durationMs) });
      if (disclosure && liveCommand?.streamedDisclosure) {
        if (status === 'started') {
          liveCommand.disclosureOffset = offset();
          publishLiveDisclosure(liveCommand);
        } else if (liveCommand.disclosureFragment) publish();
      } else if (!remote && status === 'started') {
        if (!disclosure) resetSpeechTimer();
        const text = disclosure
          ? ATLAS_DISCLOSURE
          : activeSpeech?.text;
        if (text && (!liveSpeech || disclosure)) {
          if (!disclosure && !replayClosed && body.unrecorded === true) unrecordedApplicationIds.add(id);
          appendFragment({
            eventId: id, speaker: 'assistant', text, offsetMs: offset(), streamId: 'assistant:application',
            transcriptOnly: replayClosed && id === 'handoff-emergency-fallback',
          });
        }
      }
      notify({
        type: 'playback', state: status, id, reason: cause, offsetMs: offset(),
        browserTimeMs: !remote && status === 'completed' ? browserTime(body.browserTimeMs) : undefined,
      });
      if (activeSpeech?.id === id && status !== 'started') settleSpeech(status, cause);
      advanceSpeech();
      return { ok: true };
    }

    function scenarioCaption(body) {
      const transfer = dashboard.handoff;
      if (state !== 'active' || !transfer?.simulated || transfer.status !== 'connected' ||
          transfer.transferId !== body.transferId || providerState !== 'closed') {
        fail(409, 'The simulated operator audio has not connected.');
      }
      const { speaker, text } = body;
      const eventId = body.id;
      const duration = ms(body.durationMs);
      const tail = ms(body.playoutTailMs);
      if (!['operator', 'caller'].includes(speaker) || typeof text !== 'string' || !text.trim() ||
          text.length > 1000 || typeof eventId !== 'string' || !/^scenario-[a-f0-9]{32}$/.test(eventId) || !duration || tail === undefined || tail > 1000) {
        fail(400, 'Invalid simulated handoff caption.');
      }
      if (eventIds.has(eventId)) return { ok: true };
      eventIds.add(eventId);
      const endMs = Math.max(transfer.connectedOffsetMs, offset() - tail);
      appendFragment({
        eventId, speaker, text, offsetMs: Math.max(transfer.connectedOffsetMs, endMs - duration),
        endMs, streamId: speaker + ':scenario',
      });
      return { ok: true };
    }

    const scoped = {
      id, liveSpeech, snapshot: originalSnapshot, update, speak, cancelSpeech, deferRoutineSpeech, holdProviderSpeech, closeProvider, end: finish, diagnostic,
      recordRecoveredCaption({ text, offsetMs, endMs }) {
        if (scenarioId !== 'recent-scam-transfer' || typeof text !== 'string' || !text.trim() || text.length > 500) return;
        return appendFragment({ eventId: 'backup_' + makeToken(8), speaker: 'caller', text, offsetMs, endMs,
          streamId: 'caller:scenario', source: 'backup-asr' });
      },
      cutoffReplay() {
        replayClosed = true;
      },
      broadcast(name, role, payload) {
        if (!/^[a-z][a-z-]{0,49}$/.test(name) || !['operator', 'caller'].includes(role) || state === 'reset') return;
        sse.broadcast(id, name, (recipient) => recipient === role ? payload : null);
      },
    };
    policy = createPolicy(scoped);
    sessions.set(id, {
      id, callerToken, operatorToken, snapshot, offer, media, finish, reset, assertAttempt, setScenarioPlayback, scenarioCaption,
      replayAudio: () => replay?.wav, uploadReplay, prepareSpeech,
      customRequest: (request) => policy?.onRequest?.(request),
    });
    notify({ type: 'call', state });
    return { id, callerToken, operatorToken, snapshot: snapshot() };
  }

  return {
    create,
    authenticate(id, token) {
      const session = sessions.get(id);
      if (!session) fail(404, 'This demo session has expired.');
      if (tokenMatches(token, session.operatorToken)) return { role: 'operator', session };
      if (tokenMatches(token, session.callerToken)) return { role: 'caller', session };
      fail(401, 'Session authorization required.');
    },
    close() {
      for (const session of sessions.values()) session.reset('shutdown');
    },
  };
}

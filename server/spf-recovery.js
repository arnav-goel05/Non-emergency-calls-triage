import { createSpfDeadline } from './spf-deadline.js';
import { latestCallerStream } from './spf-evidence.js';

const PLAYBACK_SPIKE_MS = 750;

export const SPF_RECOVERY_PROMPTS = Object.freeze({
  silence: 'recovery-silence-check',
  repeat: 'recovery-repeat-request',
  joke: 'recovery-assistance-check',
});

const promptTexts = Object.freeze({
  silence: 'Are you still there? Please tell me if you need help.',
  repeat: 'I could not make that out. Could you say it once more?',
  joke: 'Do you need help with anything?',
});

const systemClock = { setTimeout, clearTimeout };
const terminalOutcomes = {
  no_response: { status: 'unresolved', label: 'No response · unresolved' },
  no_assistance_requested: { status: 'resolved', label: 'No assistance requested' },
};

function waitDuration(value, fallback) {
  return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function explicitDecline(text) {
  const words = text.toLowerCase().replaceAll('’', "'").replace(/[.,!?]/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:no|no thank(?:s| you)|nothing|nothing else|no help needed|no assistance needed)$/.test(words) ||
    /^(?:no )?i (?:do not|don't) need (?:any )?(?:help|assistance|anything)(?: thank(?:s| you))?$/.test(words);
}

export function createSpfRecovery({
  call,
  handoff,
  clock = systemClock,
  firstWaitMs = 8_000,
  secondWaitMs = 10_000,
  initialPromptId = 'demo-disclosure',
}) {
  const waits = {
    initial: waitDuration(firstWaitMs, 8_000),
    check: waitDuration(secondWaitMs, 10_000),
  };
  const silenceDeadline = createSpfDeadline(clock);
  const playing = new Set();
  const settledPlayback = new Set();
  const requestedPrompts = new Set();
  const callerFragments = new Map();
  let lastFragment;
  let callerSpeech;
  let missingTranscript;
  let mediaHealthy;
  let muted = false;
  let active = false;
  let timer;
  let captionsPending = false;
  let waitPhase;
  let pendingPrompt;
  let replyToRepeat;
  let replyToJoke;
  let closed = false;
  let silenceStopped = false;
  let lastAudibleEnd = -1;
  let lastAssessmentFragment;
  let silencePromptFailed = false;
  let repeatPromptFailed = false;
  let transcriptExpired = false;
  let publishedStatus = null;

  function conversationStatus() {
    if (mediaHealthy === false) return 'media-interrupted';
    if (muted) return 'muted';
    if (callerSpeech && !callerSpeech.captured) return 'caller-speaking';
    if (pendingPrompt === 'repeat') return 'asking-repeat';
    if (pendingPrompt === 'silence') return 'checking-presence';
    if (repeatPromptFailed) return 'repeat-unavailable';
    if (missingTranscript?.observedSpeech) return transcriptExpired ? 'speech-without-captions' : 'awaiting-captions';
    if (missingTranscript) return 'captions-unavailable';
    if (replyToRepeat) return 'awaiting-repeat';
    if (waitPhase === 'check') return 'presence-check-played';
    if (waitPhase === 'initial') return 'awaiting-caller';
    if (silencePromptFailed) return 'presence-check-unavailable';
    return null;
  }

  function projectStatus() {
    const ownsConversation = active && !closed && !handedOff();
    // Reserve native playout through the caption wait and the exact repeat.
    // Existing audible segments still settle through the browser tracker.
    call.holdProviderSpeech?.(ownsConversation && Boolean(callerSpeech ||
      missingTranscript?.observedSpeech && !transcriptExpired || pendingPrompt === 'repeat' || replyToRepeat));
    if (!ownsConversation) return;
    const status = conversationStatus();
    if (status === publishedStatus) return;
    publishedStatus = status;
    call.update({ conversationStatus: status });
  }

  function cancelWaiting(reason) {
    if (!timer) return;
    silenceDeadline.cancel();
    call.diagnostic(`policy.silence_timer_cancelled.${reason}`, { id: timer.phase });
    timer = undefined;
  }

  function stopSilence(reason = 'resolved') {
    silenceStopped = true;
    waitPhase = undefined;
    cancelWaiting(reason === 'handoff' ? 'handoff' : 'resolved');
    cancelUnheardPrompt('silence');
  }

  function cancelUnheardPrompt(kind) {
    const id = SPF_RECOVERY_PROMPTS[kind];
    if (pendingPrompt !== kind || playing.has(id)) return;
    pendingPrompt = undefined;
    call.cancelSpeech?.('caller_interrupted', id);
  }

  function handedOff() {
    return handoff?.hasUrgency?.() || handoff?.ownsConversation?.();
  }

  function canWait() {
    return active && mediaHealthy && !muted && !callerSpeech && !missingTranscript &&
      !pendingPrompt && !playing.size && !closed && !silenceStopped && !handedOff();
  }

  function finish(code, evidenceIds = []) {
    if (closed || handedOff()) return false;
    closed = true;
    cancelWaiting('completed');
    call.diagnostic(`policy.recovery_outcome.${code}`, { eventId: evidenceIds.at(-1) });
    const outcome = { ...terminalOutcomes[code], code };
    if (evidenceIds.length) outcome.evidenceIds = evidenceIds;
    call.update({ outcome });
    return call.end(code);
  }

  function prompt(kind, evidenceId) {
    const id = SPF_RECOVERY_PROMPTS[kind];
    requestedPrompts.add(kind);
    pendingPrompt = kind;
    call.diagnostic(`policy.recovery_prompt.${kind}`, { id, eventId: evidenceId });
    if (call.speak({
      id, text: promptTexts[kind], deferDuringCallerTurn: true, requiresHealthyInput: true, preemptProvider: kind === 'repeat',
    }) === false) {
      pendingPrompt = undefined;
      if (kind === 'silence') silencePromptFailed = true;
      if (kind === 'repeat') repeatPromptFailed = true;
      call.diagnostic('policy.recovery_prompt_unavailable', { id });
    }
    projectStatus();
  }

  function expireWaiting(waiting) {
    if (timer !== waiting || captionsPending || silenceDeadline.paused) return;
    timer = undefined;
    if (!canWait()) return;
    const phase = waiting.phase;
    waitPhase = undefined;
    call.diagnostic('policy.silence_timer_expired', { id: phase, durationMs: waits[phase] });
    if (phase === 'initial') prompt('silence');
    else finish('no_response');
  }

  function observeBufferedCaption(event) {
    if (event.text?.trim() && reachesActivity(event, { offsetMs: lastAudibleEnd })) captionsPending = true;
  }

  function settleCaptions() {
    captionsPending = false;
    if (timer?.expired) expireWaiting(timer);
  }

  function startWaiting() {
    if (!waitPhase || timer || !canWait()) return;
    const phase = waitPhase;
    const durationMs = waits[phase];
    const waiting = { phase, expired: false };
    timer = waiting;
    call.diagnostic('policy.silence_timer_started', { id: phase, durationMs });
    silenceDeadline.start(durationMs, () => {
      // Allow microphone events and buffered captions to settle before deciding silence.
      silenceDeadline.start(0, () => {
        waiting.expired = true;
        expireWaiting(waiting);
      });
    });
  }

  function onPlayback(event) {
    const { state, id } = event;
    if (!id || settledPlayback.has(id)) return;
    if (state === 'started') {
      playing.add(id);
      cancelWaiting('playback');
      return;
    }
    if (state !== 'completed' && state !== 'interrupted' && state !== 'stalled') return;
    const started = playing.delete(id);
    settledPlayback.add(id);
    const initial = id === initialPromptId || event.purpose === 'initial';
    const kind = pendingPrompt && id === SPF_RECOVERY_PROMPTS[pendingPrompt] ? pendingPrompt : undefined;
    if (kind) pendingPrompt = undefined;
    if (state === 'completed' && started) {
      lastAudibleEnd = event.offsetMs ?? lastAudibleEnd;
      if (!silenceStopped && initial && !waitPhase) waitPhase = 'initial';
      if (!silenceStopped && kind === 'silence') waitPhase = 'check';
      const replyBoundary = {
        afterMs: lastAudibleEnd, browserTimeMs: event.browserTimeMs,
        afterProviderOffset: lastFragment?.endMs ?? lastFragment?.offsetMs ?? -1,
        afterFragment: lastFragment?.eventId, afterActivity: missingTranscript,
      };
      if (kind === 'repeat') replyToRepeat = replyBoundary;
      if (kind === 'joke') replyToJoke = replyBoundary;
    } else {
      if (kind === 'silence') silencePromptFailed = true;
      if (kind === 'repeat') repeatPromptFailed = true;
    }
    startWaiting();
  }

  function onMedia(event) {
    const { state, reason, muted: isMuted, offsetMs, browserTimeMs } = event;
    if (typeof isMuted === 'boolean') muted = isMuted;
    if (state === 'connected' || state === 'recovered') mediaHealthy = true;
    if (state === 'disconnected' || state === 'stalled') {
      mediaHealthy = false;
      callerSpeech = undefined;
      cancelWaiting(state);
    }
    if (state === 'muted' || muted) {
      muted = true;
      callerSpeech = undefined;
      cancelWaiting('muted');
    }
    if (state === 'unmuted') muted = false;
    if (state === 'speech_started' && mediaHealthy && !muted && !callerSpeech && reason !== 'echo') {
      const captured = Boolean(lastFragment && !Object.hasOwn(lastFragment, 'speechActivity') && reachesActivity(lastFragment, { offsetMs }));
      callerSpeech = { offsetMs, browserTimeMs, playbackIds: [...playing], captured, speechActivity: event };
      cancelWaiting('speech');
    }
    if (state === 'speech_ended' && callerSpeech) {
      // Only a brief pulse wholly inside the same playback can be speaker leakage.
      const duration = offsetMs - callerSpeech.offsetMs;
      const briefPlaybackSpike = duration >= 0 && duration < PLAYBACK_SPIKE_MS &&
        callerSpeech.playbackIds.some(id => playing.has(id));
      if (!callerSpeech.captured && !briefPlaybackSpike) {
        missingTranscript = { ...callerSpeech, observedSpeech: true };
        transcriptExpired = false;
        call.diagnostic('policy.caller_transcript_pending');
      }
      if (callerSpeech.captured || !briefPlaybackSpike) stopSilence();
      callerSpeech = undefined;
    }
    if (state === 'transcript_gap' || state === 'transcript-gap') {
      missingTranscript ??= { offsetMs, observedSpeech: false };
      cancelWaiting('transcript_gap');
      call.diagnostic('policy.caller_transcript_missing');
    }
    startWaiting();
  }

  function reachesActivity(event, speech) {
    const end = event.endMs ?? event.offsetMs;
    return !Number.isFinite(end) || !Number.isFinite(speech.offsetMs) || end >= speech.offsetMs;
  }

  function captionsActivity(event, activity) {
    return activity.speechActivity && Object.hasOwn(event, 'speechActivity')
      ? event.speechActivity === activity.speechActivity : reachesActivity(event, activity);
  }

  function onFragment(event) {
    if (event.speaker !== 'caller' || !event.eventId || !event.text?.trim() || callerFragments.has(event.eventId)) return;
    callerFragments.set(event.eventId, event);
    if (!lastFragment || (event.offsetMs ?? 0) >= (lastFragment.offsetMs ?? 0)) lastFragment = event;
    const ongoingReply = callerSpeech && captionsActivity(event, callerSpeech);
    const lateCaption = missingTranscript && captionsActivity(event, missingTranscript);
    if (ongoingReply) callerSpeech.captured = true;
    if (lateCaption) {
      missingTranscript = undefined;
      transcriptExpired = false;
    }
    // A caption for earlier speech does not change a wait that began after it.
    if (ongoingReply || lateCaption || reachesActivity(event, { offsetMs: lastAudibleEnd })) stopSilence();
  }

  function followsPrompt(reply, { onset, start, latestOffset, evidence, acousticOnly }) {
    if (!reply) return false;
    const browserTiming = reply.browserTimeMs !== undefined || onset !== undefined;
    const followsPlayback = browserTiming ? onset > reply.browserTimeMs : (start ?? latestOffset ?? -1) >= reply.afterMs;
    const providerBoundary = browserTiming || start !== undefined ? reply.afterProviderOffset : reply.afterMs;
    return followsPlayback && (acousticOnly
      ? missingTranscript !== reply.afterActivity
      : evidence.every(item => item.eventId !== reply.afterFragment && item.offsetMs >= providerBoundary));
  }

  function canAssess() {
    return active && mediaHealthy && !muted && !closed && !handedOff() && !callerSpeech && !pendingPrompt && !playing.size;
  }

  function checkAssessment({ intent, evidenceIds = [], offsetMs, micOnsetMs, speechStartMs, speechActivity } = {}) {
    if (!canAssess()) return false;
    if (!['unclear_speech', 'apparent_joke', 'no_assistance'].includes(intent) || !Array.isArray(evidenceIds)) return false;
    const evidence = [...new Set(evidenceIds)].map(id => callerFragments.get(id));
    if (evidence.some(item => !item) || (evidence.length && !evidence.includes(lastFragment))) return false;
    const acousticOnly = !evidence.length && intent === 'unclear_speech' && missingTranscript?.observedSpeech &&
      (speechActivity === undefined || speechActivity === missingTranscript.speechActivity);
    if (!evidence.length && !acousticOnly) return false;
    const latestId = evidence.length ? lastFragment.eventId : undefined;
    const attempt = latestId ?? missingTranscript;
    const latestOffset = evidence.length ? lastFragment.offsetMs : missingTranscript.offsetMs;
    if (attempt === lastAssessmentFragment || (Number.isFinite(offsetMs) && latestOffset > offsetMs)) return false;
    const onset = acousticOnly ? missingTranscript.browserTimeMs : micOnsetMs;
    const start = acousticOnly ? missingTranscript.offsetMs : speechStartMs;
    const afterPrompt = reply => followsPrompt(reply, { onset, start, latestOffset, evidence, acousticOnly });

    if (acousticOnly) transcriptExpired = true;

    if (intent === 'no_assistance') {
      if (!afterPrompt(replyToJoke) || missingTranscript) return false;
      const latest = latestCallerStream(callerFragments.values());
      if (!latest || latest.length !== evidence.length || latest.some(fragment => !evidence.includes(fragment))) return false;
      const confirmation = latest.map(fragment => fragment.text).join('');
      return explicitDecline(confirmation) &&
        finish('no_assistance_requested', latest.map(fragment => fragment.eventId));
    }

    if (intent === 'apparent_joke') {
      if (requestedPrompts.has('joke')) return false;
      lastAssessmentFragment = attempt;
      cancelWaiting('assessment');
      prompt('joke', latestId);
      return true;
    }

    if (afterPrompt(replyToRepeat)) {
      lastAssessmentFragment = attempt;
      stopSilence('handoff');
      const requested = handoff?.request({
        priority: 'ordinary', reason: 'Atlas could not understand the caller after asking them to repeat', evidenceIds,
      });
      if (requested) {
        call.diagnostic('policy.recovery_handoff.unclear_speech', { eventId: latestId });
        call.update({ conversationStatus: 'unclear-after-repeat' });
      }
      return Boolean(requested);
    }
    if (requestedPrompts.has('repeat')) return false;
    lastAssessmentFragment = attempt;
    cancelWaiting('assessment');
    prompt('repeat', latestId);
    return true;
  }

  function assess(assessment) {
    const result = checkAssessment(assessment);
    projectStatus();
    return result;
  }

  function resume({ evidenceIds, micOnsetMs, speechStartMs }) {
    cancelUnheardPrompt('repeat');
    const evidence = evidenceIds.map(id => callerFragments.get(id));
    if (followsPrompt(replyToRepeat, {
      onset: micOnsetMs, start: speechStartMs, latestOffset: evidence.at(-1)?.offsetMs, evidence,
    })) {
      replyToRepeat = undefined;
    }
    repeatPromptFailed = false;
    silencePromptFailed = false;
    projectStatus();
  }

  function close() {
    closed = true;
    cancelWaiting('call_ended');
  }

  function onEvent(event) {
    if (closed) return false;
    if (handedOff()) stopSilence('handoff');
    switch (event.type) {
      case 'call':
        active = event.state === 'active';
        if (event.state === 'review' || event.state === 'reset') close();
        else startWaiting();
        break;
      case 'playback': onPlayback(event); break;
      case 'media': onMedia(event); break;
      case 'fragment': onFragment(event); break;
      case 'assessment': return assess(event);
      case 'delegation':
        return !event.signal?.aborted && assess(event.input ?? {});
      default: return false;
    }
    projectStatus();
    return false;
  }

  return {
    onEvent, canAssess, assess, resume, observeBufferedCaption, settleCaptions, stopSilence, close,
    setPlaybackPaused(paused) {
      silenceDeadline.setPaused(paused);
      if (!paused && timer?.expired) expireWaiting(timer);
    },
    hasActivePlayback: () => Boolean(pendingPrompt || playing.size),
  };
}

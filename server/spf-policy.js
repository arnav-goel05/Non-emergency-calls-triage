import { asksMandarinForm, mandarinForm, mandarinQuestions, mandarinReferral, mandarinStation, mrtCorrection } from './spf-mrt-mandarin.js';
import { createEvidenceLedger } from './spf-evidence.js';
import { callerAssertions, callerClauses } from './spf-caller-text.js';
import { createSpfHandoff } from './spf-handoff.js';
import {
  applyLostPropertyProposal, captureLostItem, captureLostJourney, captureLostTheft, createLostPropertyPlayback,
  evaluateLostProperty, identifiesMrtLoss, projectLostProperty,
} from './spf-lost-property.js';
import { findMrtLines, findMrtOperators } from './spf-mrt-directory.js';
import { createSpfRecovery, SPF_RECOVERY_PROMPTS } from './spf-recovery.js';
import { createSpfLocationProjection, normalizeSpokenAddress } from './spf-triage-location.js';
import { createSpfUrgentIntake } from './spf-urgent-intake.js';
import { asksForVoiceGuidance, mentionsScamRecords, voiceGuidanceForQuestion } from './spf-voice-guidance.js';
import { createScamIntake, isScamIntake } from './spf-scam.js';

const quietClock = { setTimeout, clearTimeout };
const correction = /\b(?:actually|sorry|correction|i mean|rather|instead|wait|hang on|not)\b/i;
const neighbourCue = /\b(?:neighbou?rs?|jiran|next door|(?:shouting|noise) (?:in the corridor|outside my flat))\b/i;
const neighbourComplaint = /^(?:(?:my|our|the) neighbou?rs?|(?:the )?(?:people|person) next door)\s+(?:(?:is|are|was|were|keeps?|has been|have been)\s+)?(?:shouting|yelling|banging|quarrelling|making (?:a racket|noise)|playing loud music)\b/i;
const intentDeclaration = /^\s*(?:(?:actually|correction|sorry|i mean)[, ]+)?(?:the (?:(?:real|actual|main) )?reason (?:for my call|i(?:'m| am) calling) is|i(?:'m| am) (?:actually |really )?calling (?:about|because)|what i(?:'m| am) calling about is)\s+(?<topic>.+)/i;
const intentCorrection = /^\s*(?:actually|correction|sorry|i mean)\b[, ]+/i;
const scamDisclosure = /\b(?:i(?:'ve| have) been scammed|i was scammed|(?:this|it) is (?:a |about a )?scam)\b/i;
const unresolvedTopic = /\b(?:maybe|might|could be|heard about|example|training|hypothetical|not (?:a scam|calling))\b/i;
const recoveryPreface = /^(?:(?:hi|hello|sorry|ah+|uh+|um+)[\s.…,!?\p{Dash}]+){1,5}/iu;
const incompleteRequest = /^(?:it(?:'s| is) about what happened at|i(?:'m| am) (?:calling|trying to call) (?:about|because)|i (?:need|want) (?:to|help with)|can you help (?:me )?with)[\s.…,!?\p{Dash}]*$/iu;
const vagueAssistance = /^(?:i (?:need|want) (?:some )?help|can you help (?:me|us)|(?:i think )?there (?:is|might be|may be|could be) (?:a problem|something wrong))[\s.!?]*$/i;
const clarification = { id: 'clarify-request', kind: 'question', text: 'What do you need help with?' };
const jokeCue = /\b(?:just kidding|only kidding|just joking|only joking|this is (?:just |only )?a prank|made (?:that|it) up)\b/i;
const unclearCue = /^\s*(?:(?:\[\s*(?:inaudible|unintelligible|unclear)\s*\]|\(\s*(?:inaudible|unintelligible|unclear)\s*\)|uh+|um+|hm+|ah+|eh+|erm+|mm+|huh|mhm|ahem|inaudible|unintelligible)(?:[,?.!…\p{Dash}\s]+|$))+$/iu;
// GPT-Live can end a nonlexical caption before writing the closing bracket.
const providerNoise = /\[[ \t]{0,8}(?:clear(?:s|ing)? (?:the )?throat|cough(?:s|ing)?|sigh(?:s|ing)?|breath(?:ing)?|(?:background )?noise)[ \t]{0,8}/i;
const providerNoiseCue = new RegExp('^' + providerNoise.source + '\\]?$', 'i');
const embeddedNoise = new RegExp(providerNoise.source + '\\]', 'gi');
// Translate a span of concatenated provider text to exact, contiguous caller fragments.
function excerpt(fragments) {
  let text = '';
  const spans = fragments.map(fragment => {
    const start = text.length;
    text += fragment.text;
    return { fragment, start, end: text.length };
  });
  return {
    text,
    evidence(start = 0, end = text.length) {
      return spans.filter(span => span.start < end && span.end > start).map(span => ({
        eventId: span.fragment.eventId,
        start: Math.max(start - span.start, 0),
        end: Math.min(end, span.end) - span.start,
      }));
    },
  };
}

function providerStart(fragment) {
  return Object.hasOwn(fragment, 'providerStartMs') ? fragment.providerStartMs : fragment.offsetMs;
}

function lostCapture(ledger, current, text, questionRoute) {
  const options = { questionRoute };
  const isCorrection = correction.test(text) || mrtCorrection.test(text);
  const propose = (field, value, evidence = current.evidence()) => applyLostPropertyProposal(ledger, {
    field, value, evidence, correction: isCorrection,
  }, options);
  if (identifiesMrtLoss(text)) propose('intent', 'MRT lost property');
  // Keep alternatives as one evidenced observation, without choosing a line.
  if (ledger.get('mrtRouteUncertainty')?.status === 'uncertain' || findMrtLines(text).length > 1) {
    const observation = propose('mrtRouteUncertainty', 'route evidence');
    options.refreshRouteEvidence = observation?.changed && observation.fact.value === 'resolved';
  }
  for (const [field, discover] of [['mrtLine', findMrtLines], ['mrtOperator', findMrtOperators]]) {
    for (const mention of discover(text).reverse()) {
      if (propose(field, mention.id, current.evidence(mention.start, mention.end)).ok) break;
    }
  }
  captureLostTheft(ledger, text, current.evidence, { questionRoute, correction: isCorrection });
  if (questionRoute === 'clarify-operator') propose('mrtRouteUnable', 'unknown');
  captureLostItem(ledger, text, current.evidence);
  captureLostJourney(ledger, text, current.evidence, questionRoute);
}

function correctedDomain(value) {
  const text = callerAssertions(value, { omitReportedClaims: true }).replace(/[’‘]/g, "'");
  for (const clause of callerClauses(text).reverse()) {
    if (clause.question || unresolvedTopic.test(clause.text)) continue;
    const topic = intentDeclaration.exec(clause.text)?.groups.topic;
    const correcting = intentCorrection.test(clause.text);
    if ((topic && isScamIntake(topic)) || (correcting && scamDisclosure.test(clause.text))) return 'scam';
    const lostTopic = topic ?? (correcting ? clause.text : '');
    if (identifiesMrtLoss(lostTopic)) return 'lost';
    const complaint = correcting && neighbourComplaint.test(clause.text.replace(intentCorrection, ''));
    if (complaint || (topic && neighbourCue.test(topic))) return 'neighbour';
  }
}

export function createSpfPolicy(call, {
  clock = quietClock,
  // Sideband captions can arrive a word at a time after the microphone quiets.
  fragmentQuietMs = 850,
  noCaptionMs = 1800,
  recovery: recoverySettings,
  handoff: handoffSettings,
  resolveLocation,
} = {}) {
  const ledger = createEvidenceLedger();
  const locations = createSpfLocationProjection({ resolve: resolveLocation, onChange: () => project() });
  const neighbourDemo = call.snapshot().scenario?.id === 'neighbour-turns-urgent';
  const handoff = createSpfHandoff(call, {
    now: clock.now,
    ...(neighbourDemo && { urgentNoAnswerMs: 22_000 }),
    ...handoffSettings,
    urgentIntent: safetyIntent,
    urgentNotice: ({ malay }) => {
      if (!call.liveSpeech) return;
      const missing = call.snapshot().details?.find(detail => detail.label === 'Incident location')?.location?.precision !== 'point';
      if (malay) return 'Saya sedang menghubungi operator.' + (missing ? ' Blok berapa?' : '');
      if (domain === 'neighbour' && missing) return 'I’m getting an operator on the line. Which block or street is this happening at?';
    },
    onUrgent() {
      recovery.stopSilence('handoff');
      projectNeighbour();
    },
  });
  const urgentLocations = createSpfLocationProjection({ resolve: resolveLocation, onChange: projectNeighbour });
  const urgentIntake = createSpfUrgentIntake(ledger, urgentLocations);
  const recovery = createSpfRecovery({ call, handoff, clock, ...recoverySettings });
  const lostPlayback = createLostPropertyPlayback(ledger, (event, { guidanceId, revision, reason }) =>
    call.diagnostic(`policy.${event}`, { id: guidanceId, revision, reason }));
  const scamDemo = call.snapshot().scenario?.id === 'recent-scam-transfer';
  const scam = createScamIntake(ledger, { offerDraft: !scamDemo, separateTamilBankIntro: scamDemo });
  const pending = new Map();
  const delegates = new Map();
  const lastQuestions = new Set();
  const spoken = new Map();
  let captionTimer;
  let transcriptTimer;
  let expiredTranscriptActivity;
  let domain;
  let active = false;
  let fragmentSequence = 0;
  let utterance = 0;
  let latestOffset = -1;
  let latestProviderBoundary = -1;
  let lastCompletedQuestion;
  let currentSpeech;
  let awaitingJokeAnswer = false;
  let lastActivity;
  let callerStream;
  let firstExcerptActivity;
  let latestExcerptActivity;
  let pendingRecoveryAssessment;
  let projectAfterUtterance = false;
  let urgentRequested = false;
  let neighbourResumptions = 0;
  let neighbourRetry = false;
  let nativeReplyUtterance;
  let pendingForm;
  let completedFormUtterance;
  let referralUtterance;
  let mandarin = false;
  let mentionedRecords = false;

  function schedule(callback, wait) {
    const timer = clock.setTimeout(callback, wait);
    timer?.unref?.();
    return timer;
  }

  function action(next) {
    if (handoff.ownsConversation()) return;
    if (currentSpeech && currentSpeech.id !== next?.id) {
      const stillCurrent = domain === 'lost'
        ? lostPlayback.equivalent(currentSpeech, next)
        : currentSpeech.text === next?.text;
      if (stillCurrent) return;
      // Bank guidance always finishes unless an urgent conversation takes over
      // or the caller retracts the premise of the bank advice.
      const { bank } = scam.snapshot();
      if (currentSpeech.id === bank.id && bank.status === 'advice-pending') return;
      call.cancelSpeech('superseded');
      currentSpeech = undefined;
    }
    if (!next || currentSpeech) return;
    let localized = false;
    if (domain === 'lost') {
      localized = call.liveSpeech && mandarin && (mandarinQuestions[next.route] ||
        (next.route === 'sbs-transit' && ledger.get('mrtLine')?.value === 'downtown' && mandarinReferral));
      next = lostPlayback.claim(next, localized ? 'zh' : undefined);
      if (!next) return;
    } else if (spoken.has(next.id) || next.kind === 'question' && !next.retry && lastQuestions.has(next.text)) return;
    scheduleDecision(next, localized);
  }

  function scheduleDecision(decision, localized) {
    if (localized) referralUtterance = utterance;
    const next = { ...decision };
    spoken.set(next.id, next);
    if (domain !== 'lost' && next.kind === 'question') lastQuestions.add(next.text);
    currentSpeech = next;
    call.diagnostic('policy.decision_scheduled', { id: next.id, revision: next.revision });
    // Queue both utterances so the bank guidance follows even if the demo transition stalls.
    if (next.intro) call.speak({ id: 'scam-bank-language-transition', text: next.intro, deferDuringCallerTurn: true });
    const language = scamDemo && next.id === 'scam-check-transfer:clarify' ? 'ta' : undefined;
    call.speak({ ...next, text: localized || next.text, ...(language && { language }), deferDuringCallerTurn: true });
  }

  function project() {
    if (handoff.ownsConversation()) return;
    if (domain === 'lost') {
      const next = evaluateLostProperty(ledger);
      if (!next) return;
      const outcome = lostPlayback.getOutcome();
      call.update({
        ...projectLostProperty(ledger, next, { playback: lostPlayback, location: locations.update }),
        intent: 'MRT lost property', urgency: 'Routine',
        outcome: outcome && { ...outcome, label: 'Guidance given' },
      });
      action(next);
      return;
    }
    if (domain === 'neighbour') {
      const referral = projectNeighbour();
      const question = urgentIntake.question();
      const suffix = (neighbourRetry ? ':fallback' : '') + (neighbourResumptions ? `:resume-${neighbourResumptions}` : '');
      action(referral ||
        (question && { ...question, id: `${question.route}${suffix}`, retry: neighbourRetry, kind: 'question' }));
      return;
    }
    if (domain !== 'scam') return;
    const next = scam.decision();
    const state = scam.project(next);
    call.update(state);
    if (state.outcome?.status === 'draft-ready' || state.outcome?.status === 'guidance-given' && !next) recovery.stopSilence();
    action(next);
  }

  function respond() {
    if (!delegates.size || pending.size || callerStream !== undefined) return;
    const { handoff: transfer, intent } = call.snapshot();
    if (call.liveSpeech) {
      const context = [
        domain && intent && 'Current evidenced intent: ' + intent + '.',
        transfer && 'The app controls the demo operator flow. Wait for verified status before announcing a transfer.',
        'Wait silently for the app to explicitly request speech. This delegation result is context only.',
      ].filter(Boolean).join(' ');
      for (const event of delegates.values()) {
        if (!event.signal?.aborted) event.respond(context);
      }
      delegates.clear();
      return;
    }
    const questionContext = currentSpeech?.questionId?.startsWith('scam-report-review-')
      ? 'The application is asking the caller to review a draft.'
      : `The application is asking: ${currentSpeech?.text}`;
    const context = [
      domain && intent && `Server-selected intent: ${intent}.`,
      transfer ? 'The application is handling the operator handoff.'
        : handoff.ownsConversation() ? 'The application is checking immediate safety.'
        : currentSpeech?.kind === 'question' ? questionContext
        : currentSpeech ? 'The application is delivering approved guidance.' : undefined,
      'Continue listening. Let the application ask questions and give guidance.',
    ].filter(Boolean).join(' ');
    for (const event of delegates.values()) {
      if (!event.signal?.aborted) event.respond(context);
    }
    delegates.clear();
  }

  function orderedFragments() {
    return [...pending.values()].sort((first, second) => first.offsetMs - second.offsetMs || first.sequence - second.sequence);
  }

  function selectDomain(nextDomain) {
    if (!nextDomain || nextDomain === domain) return;
    const previous = currentSpeech;
    currentSpeech = undefined;
    lastCompletedQuestion = undefined;
    projectAfterUtterance = false;
    if (previous) {
      spoken.delete(previous.id);
      call.cancelSpeech('superseded', previous.id);
    }
    if (domain) lastQuestions.clear();
    if (domain === 'lost') {
      cancelForm();
      locations.clear();
      lostPlayback.deactivate();
    }
    if (domain === 'scam') scam.deactivate(previous);
    if (domain === 'neighbour') {
      urgentLocations.clear();
      neighbourResumptions += 1;
      neighbourRetry = false;
    }
    domain = nextDomain;
  }

  function hasNeighbourEvidence(transfer, transcript) {
    const anchors = transfer.evidence?.length ? transfer.evidence : transfer.evidenceIds.map(eventId => ({ eventId }));
    const text = anchors.map(({ eventId, start, end }) =>
      transcript.find(fragment => fragment.eventId === eventId)?.text.slice(start ?? 0, end) ?? '').join('');
    return neighbourCue.test(callerAssertions(text, { omitReportedClaims: true }));
  }

  function safetyIntent(transfer, transcript) {
    if (domain === 'neighbour' || transfer?.priority === 'urgent' && hasNeighbourEvidence(transfer, transcript)) {
      return 'Neighbour complaint';
    }
    return 'Safety incident';
  }

  function projectNeighbour() {
    const snapshot = call.snapshot();
    if (snapshot.handoff?.priority !== 'urgent' && domain !== 'neighbour') return;
    if (snapshot.handoff?.priority === 'urgent' && hasNeighbourEvidence(snapshot.handoff, snapshot.transcript)) {
      selectDomain('neighbour');
    }
    const ownsConversation = handoff.ownsConversation();
    const referral = !ownsConversation && urgentIntake.referral();
    const speech = referral && spoken.get(referral.id);
    const playbackStatus = speech?.completed ? 'played'
      : speech?.settled ? 'unavailable' : speech?.started ? 'playing' : 'pending';
    call.update({
      intent: safetyIntent(snapshot.handoff, snapshot.transcript),
      ...(!ownsConversation && {
        urgency: 'Routine',
        nextSteps: referral ? [{
          title: referral.title, text: referral.text, evidence: referral.evidence,
          officialSource: referral.officialSource, playbackStatus,
          ...(speech?.started && { speechId: speech.id }),
        }] : [],
        outcome: playbackStatus === 'played' ? { status: 'guidance-given', label: 'Guidance given' } : null,
      }),
      details: urgentIntake.project(snapshot.handoff, snapshot.transcript),
    });
    return referral;
  }

  function checkImmediateDanger() {
    if (urgentRequested) return;
    const fragments = orderedFragments();
    if (fragments.at(-1).offsetMs < latestOffset) return;
    const current = excerpt(fragments);
    const clause = handoff.findImmediateDangerClause(current.text);
    if (!clause) return;
    urgentRequested = handoff.requestImmediateDanger(current.evidence(clause.start, clause.end));
  }

  function processExcerpt() {
    const fragments = orderedFragments();
    const last = fragments.at(-1);
    if (!last) return;
    pending.clear();
    const speechActivity = firstExcerptActivity;
    const speechStart = speechActivity?.offsetMs;
    const micOnsetMs = speechActivity?.browserTimeMs;
    firstExcerptActivity = undefined;
    latestExcerptActivity = undefined;
    // Only the next caller excerpt may refer back to records, including across a VAD pause.
    const previousRecords = mentionedRecords;
    mentionedRecords = false;
    const stale = last.offsetMs < latestOffset;
    const streamId = `caller:excerpt-${++utterance}`;
    // Confirmation uses the excerpt's first onset. Recovery matches each burst
    // to the captions received while that burst was the latest caller activity.
    for (const { speechActivity, ...fragment } of fragments) {
      ledger.appendFragment({ ...fragment, streamId, sequence: fragmentSequence++ });
      if (!stale) recovery.onEvent({ type: 'fragment', ...fragment, streamId, speechActivity });
    }
    const current = excerpt(fragments);
    if (stale) {
      call.diagnostic('policy.stale_excerpt', { eventId: last.eventId });
      return;
    }
    latestOffset = last.offsetMs;
    pendingRecoveryAssessment = undefined;
    const assertions = callerAssertions(current.text);
    const text = assertions.trim().replace(/[’‘]/g, "'");
    const evidenceIds = fragments.map(({ eventId }) => eventId);
    const neighbour = neighbourCue.test(text) && !domain;
    const hadUrgency = handoff.hasUrgency();
    const safety = handoff.onEvent({
      ...last, text: current.text, evidenceIds, evidenceFor: current.evidence,
      completeExcerpt: true, micOnsetMs, speechStartMs: speechStart,
    });
    const urgent = call.snapshot().handoff?.priority === 'urgent';
    if (neighbour && handoff.hasUrgency() && !urgent) selectDomain('neighbour');
    if (!hadUrgency && !urgent && handoff.hasUrgency()) {
      lastCompletedQuestion = undefined;
      // A question still queued behind other audio has no cancellation event.
      if (currentSpeech) onPlayback({ id: currentSpeech.id, state: 'interrupted', reason: 'safety_check' });
    }
    if (urgent || handoff.ownsConversation() && (neighbour || domain === 'neighbour')) {
      urgentIntake.capture(current, { urgent, safetyPending: !urgent && handoff.hasUrgency(), ...safety });
      projectNeighbour();
      if (neighbourDemo && urgent) {
        const address = ledger.get('incidentLocation');
        if (address?.status === 'confirmed' &&
            /^(?:block|blk)\s+183\s+toa payoh central\b/i.test(normalizeSpokenAddress(address.value))) {
          handoff.acknowledgeDemoAddress();
        }
      }
    }
    if (handoff.ownsConversation()) {
      recovery.stopSilence('handoff');
      return;
    }

    const analysis = { evidenceIds, offsetMs: last.offsetMs, micOnsetMs, speechStartMs: speechStart };
    if (awaitingJokeAnswer && recovery.assess({ ...analysis, intent: 'no_assistance' })) return;
    if (jokeCue.test(text)) {
      const assessment = { ...analysis, intent: 'apparent_joke' };
      if (!recovery.assess(assessment)) pendingRecoveryAssessment = assessment;
      return;
    }
    const noise = providerNoiseCue.test(current.text.trim());
    if (noise && (!speechActivity || !fragments.every(fragment => fragment.speechActivity === speechActivity))) return;
    // Only remove closed, recognized markers for recovery. Keep caller evidence and offsets intact.
    const recoveryText = text.replace(embeddedNoise, ' ').trim().replace(/\s+/g, ' ');
    if (noise || unclearCue.test(recoveryText) || incompleteRequest.test(recoveryText.replace(recoveryPreface, ''))) {
      const assessment = { ...analysis, intent: 'unclear_speech' };
      if (recovery.assess(assessment)) return;
      if (recovery.hasActivePlayback()) {
        pendingRecoveryAssessment = assessment;
        return;
      }
    } else if (text) recovery.resume(analysis);
    const nextDomain = domain ? correctedDomain(current.text)
      : isScamIntake(text) ? 'scam'
      : identifiesMrtLoss(text) ? 'lost'
      : neighbour ? 'neighbour' : undefined;
    selectDomain(nextDomain);
    if (!domain && text && callerClauses(text).every(clause => !clause.text.trim() || vagueAssistance.test(clause.text.trim()))) {
      action(clarification);
      return;
    }

    const question = lastCompletedQuestion;
    // The browser detects a mic turn after sustained signal. Compare its first
    // signal sample against the actual playback end on the same monotonic clock.
    const browserTiming = micOnsetMs !== undefined || question?.browserTimeMs !== undefined;
    const followsBrowserPlayback = micOnsetMs > question?.browserTimeMs;
    const followsAudibleEnd = browserTiming ? followsBrowserPlayback : speechStart >= question?.offsetMs;
    // Provider ranges only rule out earlier captions. The browser onset still
    // has to follow the audible question on the separate browser clock.
    const afterQuestion = question && Number.isFinite(question.offsetMs) &&
      fragments.every(fragment => {
        if (question.pendingIds.has(fragment.eventId)) return false;
        if (domain !== 'lost') return fragment.offsetMs >= question.providerStartBoundary;
        const start = providerStart(fragment);
        return start === undefined || start >= question.providerRangeBoundary;
      }) &&
      (browserTiming || speechStart !== undefined ? followsAudibleEnd && speechStart !== question.overlappingSpeechStart
        : fragments[0].offsetMs >= question.offsetMs);
    const stationReply = domain === 'lost' && afterQuestion && question.route === 'form-station';
    if (domain === 'lost') {
      const questionRoute = stationReply || (afterQuestion && lostPlayback.relevantQuestion(question)) ? question.route : undefined;
      lostCapture(ledger, current, assertions, questionRoute);
      const line = ledger.get('mrtLine');
      const chineseLine = line?.status === 'confirmed' && findMrtLines(text).some(mention =>
        mention.id === line.value && /\p{Script=Han}/u.test(text.slice(mention.start, mention.end)));
      if (chineseLine || asksMandarinForm(text) || mrtCorrection.test(text) || /(?:被偷|地铁|地鐵|我坐|我搭|我在|下车|下車|中文|华语|華語)/u.test(text)) mandarin = true;
      if (/\bin English\b|\b(?:I|we|please|what|how|thanks for)\b/i.test(text) && !/\p{Script=Han}/u.test(text)) mandarin = false;
      if (stationReply) lastCompletedQuestion = undefined;
    } else if (domain === 'neighbour') {
      urgentIntake.capture(current, { urgent: false, ...safety });
    }
    const next = call.liveSpeech && domain === 'lost' ? evaluateLostProperty(ledger) : undefined;
    const answer = call.liveSpeech && voiceGuidanceForQuestion(current.text, domain,
      domain === 'neighbour' ? urgentIntake.referral() : next, previousRecords);
    if (domain === 'scam') {
      mentionedRecords = call.liveSpeech && !answer && mentionsScamRecords(callerAssertions(current.text, { omitReportedClaims: true }));
      const consumed = scam.receive(current, {
        question: afterQuestion ? question : undefined,
        canConfirmDraft: followsBrowserPlayback,
        answeringQuestion: Boolean(answer),
        speechStartMs: speechStart,
      });
      if (consumed) lastCompletedQuestion = undefined;
    }
    if (domain) project();
    if (call.liveSpeech) {
      if (domain === 'lost' && next?.route === 'sbs-transit' && (stationReply || answer)) {
        const station = ledger.get('mrtAlightingStation');
        const exit = station?.status === 'confirmed' ? station.value : null;
        if (stationReply || (mandarin && exit && asksMandarinForm(text))) {
          const journey = exit ? ` The caller got off at ${exit}. Explain that they can include it as their exit station.` : '';
          speakForm({ id: 'lost-form-answer:' + utterance + (mandarin ? ':zh' : ''),
            text: mandarin ? mandarinForm(exit) : question.text + journey, deferDuringCallerTurn: true });
          return;
        }
      }
      if (domain === 'lost' && answer && next?.route === 'sbs-transit' && ledger.get('mrtAlightingStation')?.status !== 'confirmed') {
        const id = 'lost-form-station:' + utterance + (mandarin ? ':zh' : '');
        speakForm({ id, text: mandarin ? mandarinStation : 'Where did you get off?', deferDuringCallerTurn: true }, answer);
        return;
      }
      // A native reply may already have finished while caller captions were pending.
      const canClose = !currentSpeech && nativeReplyUtterance !== utterance;
      const finishedLostGuidance = domain === 'lost' && (lostPlayback.getOutcome() ||
        completedFormUtterance === utterance - 1 && next?.route === 'sbs-transit');
      if (finishedLostGuidance && canClose && !mandarin &&
          /\b(?:thanks for|thank you for|(?:thank you|thanks)[, ]+goodbye|i(?:'| wi)ll do that)\b/i.test(text) && !text.includes('?')) {
        call.speak({ id: 'lost-close:' + utterance, text: 'You’re welcome. Take care.', deferDuringCallerTurn: true });
        return;
      }
      if (domain === 'scam' && canClose && !answer && !recovery.hasActivePlayback() && scam.snapshot().bank.status === 'advice-delivered' &&
          /\b(?:i(?:’|'| wi)ll|i am going to|i['’]m going to) (?:keep (?:them|both|it) and )?(?:call|contact|ring|phone) (?:them|(?:my |the )?bank)\b/i.test(callerAssertions(current.text, { omitReportedClaims: true }))) {
        call.speak({ id: 'scam-close:' + utterance, text: 'You’re welcome. Take care.', deferDuringCallerTurn: true });
        return;
      }
      if (domain === 'neighbour' && canClose && !answer && !recovery.hasActivePlayback() &&
          call.snapshot().outcome?.status === 'guidance-given' &&
          /^(?:(?:thanks|thank you)(?: for explaining)?[,.!\s]+)?(?:goodbye|bye)[.!]*$/i.test(current.text.trim())) {
        call.speak({ id: 'neighbour-close:' + utterance, text: 'You’re welcome. Take care.', deferDuringCallerTurn: true });
        return;
      }
      if (answer && domain === 'neighbour' && currentSpeech?.id === answer.id) return;
      if (!answer && (currentSpeech || !asksForVoiceGuidance(current.text))) return;
      const reply = answer?.text ??
        'Explain briefly that you could not verify an answer to the question. Offer the demo operator if the caller would like help.';
      const id = domain === 'scam' && answer ? (answer.tamil ? 'scam-evidence-answer:ta:' : 'scam-evidence-answer:') : 'caller-answer:';
      const language = scamDemo && domain === 'scam' && answer && !answer.tamil ? 'en' : undefined;
      call.speak({ id: id + utterance, text: reply, ...(language && { language }), deferDuringCallerTurn: true });
    }
  }

  function flush() {
    captionTimer = undefined;
    if (active && callerStream === undefined) {
      processExcerpt();
      recovery.settleCaptions();
      if (projectAfterUtterance) {
        projectAfterUtterance = false;
        project();
      }
      drainRecovery();
      call.deferRoutineSpeech?.(false);
    }
    respond();
  }

  function settleCaption() {
    clock.clearTimeout(captionTimer);
    captionTimer = schedule(flush, fragmentQuietMs);
  }

  function assessMissingTranscript() {
    if (!expiredTranscriptActivity || !recovery.canAssess()) return;
    const speechActivity = expiredTranscriptActivity;
    expiredTranscriptActivity = undefined;
    recovery.assess({ intent: 'unclear_speech', speechActivity });
  }

  function drainRecovery() {
    if (!active || callerStream !== undefined || pending.size || recovery.hasActivePlayback()) return;
    if (pendingRecoveryAssessment && recovery.assess(pendingRecoveryAssessment)) pendingRecoveryAssessment = undefined;
    assessMissingTranscript();
  }

  function scheduleQuestionFallback() {
    projectAfterUtterance = true;
    if (callerStream === undefined) settleCaption();
  }

  function completedQuestion(next, event) {
    return {
      ...next, offsetMs: event.offsetMs, browserTimeMs: event.browserTimeMs,
      providerStartBoundary: latestOffset, providerRangeBoundary: latestProviderBoundary,
      pendingIds: new Set(pending.keys()), overlappingSpeechStart: callerStream,
    };
  }

  function cancelForm() {
    if (!pendingForm) return;
    const { command } = pendingForm;
    // Cancellation may report an interruption synchronously.
    pendingForm = undefined;
    call.cancelSpeech('superseded', command.id);
  }

  function speakForm(command, question) {
    pendingForm = call.speak(command) ? { command, question, utterance } : undefined;
  }

  function canRetryMandarin(event, started, requestedAt) {
    return event.state === 'stalled' && event.reason === 'audio_unavailable' && !started &&
      event.id.endsWith(':zh') && active && domain === 'lost' && !handoff.ownsConversation() &&
      requestedAt === utterance && !pending.size && callerStream === undefined && !firstExcerptActivity &&
      evaluateLostProperty(ledger)?.route === 'sbs-transit';
  }

  function onPlayback(event) {
    if (event.state === 'started' && event.id?.startsWith('provider-') && (pending.size || firstExcerptActivity)) {
      nativeReplyUtterance = utterance + 1;
    }
    if (pendingForm?.command.id === event.id) {
      if (event.state === 'started') {
        lastCompletedQuestion = undefined;
        pendingForm.started = true;
      } else {
        const form = pendingForm;
        pendingForm = undefined;
        if (event.state === 'completed' && form.started) {
          if (form.question) {
            lastCompletedQuestion = completedQuestion({ ...form.question, id: event.id, route: 'form-station' }, event);
          } else {
            completedFormUtterance = form.utterance;
          }
        } else if (canRetryMandarin(event, form.started, form.utterance)) {
          speakForm({ ...form.command, id: event.id + ':retry-1' }, form.question);
        }
      }
    }
    if (event.id === SPF_RECOVERY_PROMPTS.joke && event.state === 'completed') awaitingJokeAnswer = true;
    if (event.state === 'started' && Object.values(SPF_RECOVERY_PROMPTS).includes(event.id)) lastCompletedQuestion = undefined;
    const next = spoken.get(event.id);
    if (!next || next.settled) return;
    const handoffActive = handoff.ownsConversation();
    if (event.state === 'started') {
      if (handoffActive) return;
      next.started = true;
      lastCompletedQuestion = undefined;
      if (domain === 'lost' && lostPlayback.start(next.id) && next.kind === 'guidance') project();
      if (domain === 'scam' && scam.playback({ ...event, questionId: next.questionId })) call.update(scam.project());
      if (domain === 'neighbour' && next.kind === 'guidance') projectNeighbour();
      return;
    }
    if (!['completed', 'interrupted', 'stalled'].includes(event.state)) return;
    next.settled = true;
    if (currentSpeech?.id === event.id) currentSpeech = undefined;
    if (handoffActive && event.state === 'completed') return;
    if (event.state === 'completed') {
      next.completed = next.started;
      const delivered = domain === 'lost' ? lostPlayback.finish(next.id) : next.started;
      if (next.kind === 'question' && delivered) lastCompletedQuestion = completedQuestion(next, event);
      if (domain === 'lost' && delivered && lostPlayback.getOutcome()) recovery.stopSilence();
      if (domain === 'scam' && delivered) scam.playback({ ...event, questionId: next.questionId });
      if (domain === 'neighbour' && next.kind === 'guidance' && delivered) {
        recovery.stopSilence();
        projectNeighbour();
      }
      if (callerStream !== undefined || pending.size) projectAfterUtterance = true;
      else project();
    } else if (domain === 'lost' && lostPlayback.interrupt(next.id, event.reason ?? event.state)) {
      // A queued form response already follows the referral. Never reorder them.
      if (next.kind === 'guidance' && !pendingForm && !currentSpeech &&
          canRetryMandarin(event, next.started, referralUtterance)) {
        const retry = lostPlayback.retryUnheardReferral(next.id);
        if (retry) scheduleDecision(retry, mandarinReferral);
      }
      if (active && next.kind === 'guidance' && event.reason !== 'superseded') project();
      if (!handoffActive && lostPlayback.relevantQuestion(next) &&
          (event.reason === 'local_interruption' || event.state === 'stalled')) {
        projectAfterUtterance = true;
        if (callerStream === undefined) settleCaption();
      }
    } else if (domain === 'scam') {
      const safetyInterruption = event.reason === 'safety_check';
      const retry = next.kind === 'question' && !next.started && !next.retry &&
        (safetyInterruption || !handoffActive && event.state === 'stalled');
      if (scam.playback({ ...event, questionId: next.questionId, retry }) && !handoffActive) call.update(scam.project());
      if (retry && !handoffActive) scheduleQuestionFallback();
    } else if (!handoffActive && domain === 'neighbour' && next.kind === 'guidance') {
      projectNeighbour();
    } else if (!handoffActive && domain === 'neighbour' && next.route === 'neighbour-intake' &&
        !next.started && !next.retry && event.state === 'stalled') {
      neighbourRetry = true;
      scheduleQuestionFallback();
    }
  }

  function onMedia(event) {
    if (event.state === 'speech_started' && !lastActivity) {
      const continuingExcerpt = firstExcerptActivity && (captionTimer !== undefined || pending.size);
      clock.clearTimeout(captionTimer);
      captionTimer = undefined;
      callerStream = event.offsetMs;
      if (!continuingExcerpt) {
        firstExcerptActivity = event;
        // A caption can arrive before browser VAD reports the first burst.
        for (const fragment of pending.values()) fragment.speechActivity = event;
      }
      latestExcerptActivity = lastActivity = event;
      call.deferRoutineSpeech?.(true);
      if (!pendingForm?.started) cancelForm();
      clock.clearTimeout(transcriptTimer);
      expiredTranscriptActivity = undefined;
      if (pendingRecoveryAssessment?.intent === 'unclear_speech') pendingRecoveryAssessment = undefined;
    }
    if (event.state === 'speech_ended' && lastActivity !== undefined) {
      callerStream = undefined;
      settleCaption();
      const speechActivity = lastActivity;
      lastActivity = undefined;
      clock.clearTimeout(transcriptTimer);
      transcriptTimer = schedule(() => {
        expiredTranscriptActivity = speechActivity;
        drainRecovery();
      }, noCaptionMs);
    }
    if (['disconnected', 'muted', 'stalled'].includes(event.state)) {
      const interruptedActivity = lastActivity;
      callerStream = undefined;
      lastActivity = undefined;
      if (pending.size || projectAfterUtterance) settleCaption();
      else {
        // Keep the association for a completed burst whose captions may still arrive.
        if (interruptedActivity) {
          firstExcerptActivity = undefined;
          latestExcerptActivity = undefined;
        }
        call.deferRoutineSpeech?.(false);
      }
    }
  }

  function onEvent(event) {
    if (event.type === 'scenario-playback') {
      recovery.setPlaybackPaused(event.paused);
      handoff.setPlaybackPaused(event.paused);
      return;
    }
    if (event.type !== 'fragment') handoff.onEvent(event);
    if (event.type !== 'fragment') recovery.onEvent(event);
    if (event.type === 'call') {
      active = event.state === 'active';
      if (!active) {
        pendingForm = undefined;
        referralUtterance = undefined;
      }
      if (event.state === 'reset') urgentLocations.clear();
    }
    if (event.type === 'media') {
      onMedia(event);
      if (['connected', 'recovered', 'unmuted'].includes(event.state)) drainRecovery();
    }
    if (event.type === 'playback') {
      onPlayback(event);
      if (['completed', 'interrupted', 'stalled'].includes(event.state)) drainRecovery();
    }
    if (!active) return;
    if (event.type === 'fragment' && event.speaker === 'caller') {
      pending.set(event.eventId, { ...event, speechActivity: latestExcerptActivity });
      const start = providerStart(event);
      if (start !== undefined) {
        const end = event.endMs >= start ? event.endMs : start;
        latestProviderBoundary = Math.max(latestProviderBoundary, end);
      }
      if (event.offsetMs >= latestOffset) recovery.observeBufferedCaption(event);
      call.deferRoutineSpeech?.(true);
      if (!pendingForm?.started) cancelForm();
      checkImmediateDanger();
      if (callerStream === undefined) settleCaption();
    }
    if (event.type === 'delegation') {
      delegates.set(event.requestId, event);
      if (!pending.size && callerStream === undefined) settleCaption();
    }
  }

  return {
    onEvent,
    onRequest: handoff.onRequest,
    close() {
      active = false;
      locations.clear();
      urgentLocations.clear();
      clock.clearTimeout(captionTimer);
      clock.clearTimeout(transcriptTimer);
      pending.clear();
      delegates.clear();
      recovery.close();
      handoff.close();
    },
  };
}

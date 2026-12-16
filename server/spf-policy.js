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
const audioFailure = event => event.state === 'stalled' &&
  ['audio_unavailable', 'playback_timeout', 'media_stall'].includes(event.reason);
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
const transferActions = [
  { id: 'confirmed', description: 'The caller confirms their own completed transfer. A direct affirmative with a payment method or elapsed time counts.', requiresEvidence: true },
  { id: 'denied', description: 'The caller explicitly denies sending money. Use the latest correction.', requiresEvidence: true },
  { id: 'clarify', description: 'Ask if the caller sent money. Fear, uncertainty, a third party’s claim, payment instructions, and a payment method alone leave the answer open.' },
];
const urgentHandoffAction = {
  id: 'start-urgent-handoff',
  description: 'Start the urgent operator handoff. Quote a direct, current caller assertion of immediate danger, including the person at risk and the words indicating what is happening now. Exclude speculation, denials, past events, and quoted or hypothetical examples.',
  requiresEvidence: true,
};
const ordinaryHandoffAction = {
  id: 'start-ordinary-handoff',
  description: 'Connect the caller to an operator when they ask to be put through to a person. Quote their request.',
  requiresEvidence: true,
};
const safetyQuestionAction = {
  id: 'check-immediate-danger',
  description: 'Ask whether anyone is in immediate danger now when the caller raises a possible safety concern and the evidence does not establish its immediacy.',
};
const clarification = { id: 'clarify-request', kind: 'question', text: 'What do you need help with?' };
const jokeCue = /\b(?:just kidding|only kidding|just joking|only joking|this is (?:just |only )?a prank|made (?:that|it) up)\b/i;
const unclearCue = /^\s*(?:(?:\[\s*(?:inaudible|unintelligible|unclear)\s*\]|\(\s*(?:inaudible|unintelligible|unclear)\s*\)|uh+|um+|hm+|ah+|eh+|erm+|mm+|huh|mhm|ahem|inaudible|unintelligible)(?:[,?.!…\p{Dash}\s]+|$))+$/iu;
const providerNoise = /\[[ \t]{0,8}(?:clear(?:s|ing)? (?:the )?throat|cough(?:s|ing)?|sigh(?:s|ing)?|breath(?:ing)?|(?:background )?noise)[ \t]{0,8}/i;
const providerNoiseCue = new RegExp('^' + providerNoise.source + '\\]?$', 'i');
const embeddedNoise = new RegExp(providerNoise.source + '\\]', 'gi');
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
  fragmentQuietMs = 850,
  noCaptionMs = 1800,
  recovery: recoverySettings,
  handoff: handoffSettings,
  resolveLocation,
  resolveTurn,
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
  const scam = createScamIntake(ledger, { offerDraft: !scamDemo, tamilDemo: scamDemo });
  const pending = new Map();
  const delegates = new Map();
  const lastQuestions = new Set();
  const spoken = new Map();
  let captionTimer;
  let recentTurn;
  let turnExpiry;
  let continuation;
  const seenCaptions = new Set();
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
  let pendingForm;
  let pendingResolution;
  let clarificationSpeech;
  let correctionCaptionDeadline;
  let completedFormUtterance;
  let referralUtterance;
  let mandarin = false;
  let mentionedRecords = false;
  let lastCourtesy;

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
    const next = { ...decision, ...(localized && { spokenText: localized }) };
    spoken.set(next.id, next);
    if (domain !== 'lost' && next.kind === 'question') lastQuestions.add(next.text);
    currentSpeech = next;
    call.diagnostic('policy.decision_scheduled', { id: next.id, revision: next.revision });
    let language;
    if (scamDemo && domain === 'scam') {
      if (next.id.startsWith('scam-check-transfer:clarify')) language = 'ta';
      else if (/^(?:scam-check-transfer|scam-bank-first)(?::|$)/.test(next.id) && !/\p{Script=Tamil}/u.test(next.text)) language = 'en';
    }
    if (neighbourDemo && next.route === 'neighbour-intake') language = 'en';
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
      forgetTurn();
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
    const current = excerpt(continuation ? [...continuation.fragments, ...fragments] : fragments);
    const clause = handoff.findImmediateDangerClause(current.text);
    if (!clause) return;
    urgentRequested = handoff.requestImmediateDanger(current.evidence(clause.start, clause.end));
  }

  function resolveAmbiguity({ current, question, actions, clip }, apply) {
    const controller = new AbortController();
    pendingResolution = controller;
    const thisUtterance = utterance;
    const thisDomain = domain;
    call.diagnostic('policy.luna_started', {});
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5500)]);
    const finish = result => {
      if (pendingResolution !== controller || !active || utterance !== thisUtterance || callerStream !== undefined ||
          pending.size || domain !== thisDomain || handoff.ownsConversation()) return;
      pendingResolution = undefined;
      call.diagnostic('policy.luna_finished', {});
      apply(actions.some(action => action.id === result?.action) ? result : undefined);
    };
    Promise.resolve().then(() => resolveTurn({ text: current.text, question: question?.spokenText ?? question?.text, actions, signal, clip }))
      .then(finish, () => finish(undefined));
  }

  function clarifyTurn(current, question, unverifiedGuidance, evidenceIds) {
    const actions = [{ id: 'clarify', description: 'Ask the caller to clarify what they need help with.' }];
    if (question) actions.push({ id: 'repeat-question', description: 'Ask the pending question again when the caller seems to be trying to answer it.' });
    if (unverifiedGuidance) actions.push({ id: 'unverified-guidance', description: 'Say Atlas could not verify the answer and offer help from the demo operator.' });
    const checkSafety = domain === 'neighbour' && handoff.canCheckSafety();
    if (domain === 'neighbour') actions.push(urgentHandoffAction, ordinaryHandoffAction);
    if (checkSafety) actions.push(safetyQuestionAction);
    resolveAmbiguity({ current, question, actions }, result => {
      if (result?.action === urgentHandoffAction.id || result?.action === ordinaryHandoffAction.id) {
        const urgent = result.action === urgentHandoffAction.id;
        const cited = handoff.handoffProposalEvidence(current.text, result.evidence, urgent ? 'urgent' : 'ordinary');
        if (cited) {
          const evidence = current.evidence(cited.start, cited.end);
          const started = urgent ? handoff.requestImmediateDanger(evidence) : handoff.request({
            priority: 'ordinary', reason: 'Caller asked to speak with a person',
            evidenceIds: evidence.map(ref => ref.eventId), evidence,
          });
          if (started) {
            if (urgent) {
              urgentRequested = true;
              urgentIntake.capture(current, { urgent: true });
              projectNeighbour();
            }
            return;
          }
        }
      }
      const needsSafetyCheck = result?.action === urgentHandoffAction.id || result?.action === safetyQuestionAction.id;
      if (needsSafetyCheck && handoff.checkUnconfirmedSafety(evidenceIds)) {
        recovery.stopSilence('handoff');
        return;
      }
      const repeat = result?.action === 'repeat-question' && question;
      const guidance = unverifiedGuidance && result?.action === 'unverified-guidance';
      const id = 'luna-clarification:' + utterance;
      const text = guidance
        ? 'Explain briefly that you could not verify an answer to the question. Offer the demo operator if the caller would like help.'
        : repeat ? question.spokenText ?? question.text
          : needsSafetyCheck ? 'Is anyone in immediate danger right now?' : clarification.text;
      const language = ['ta', 'en', 'zh', 'ms'].includes(result?.language) ? result.language : undefined;
      if (call.speak({ id, text, language, deferDuringCallerTurn: true })) {
        clarificationSpeech = { id, question: repeat || undefined };
      }
    });
  }

  function speakReply(command) {
    const previous = recentTurn?.previousReply;
    if (previous && previous.text === command.text && previous.language === command.language) {
      recentTurn.reply = previous;
      return true;
    }
    if (!call.speak(command)) return false;
    if (recentTurn) recentTurn.reply = command;
    return true;
  }

  function speakCourtesy(prefix, text, kind) {
    if (speakReply({ id: prefix + ':' + utterance, text, language: 'en', deferDuringCallerTurn: true })) {
      lastCourtesy = kind;
    }
  }

  function forgetTurn() {
    clock.clearTimeout(turnExpiry);
    recentTurn = undefined;
  }

  function continuesTurn(event) {
    if (!recentTurn || firstExcerptActivity || callerStream !== undefined || event.offsetMs < latestOffset) return false;
    const last = recentTurn.fragments.at(-1);
    const start = event.providerStartMs;
    if (Number.isFinite(start) && Number.isFinite(last.providerStartMs)) {
      return start - (last.endMs ?? last.providerStartMs) <= noCaptionMs;
    }
    return !/[.!?。！？]\s*$/u.test(last.text);
  }

  function rememberTurn(turn) {
    forgetTurn();
    recentTurn = turn;
    turnExpiry = schedule(forgetTurn, noCaptionMs);
  }

  function processExcerpt() {
    const incoming = orderedFragments();
    const last = incoming.at(-1);
    if (!last) return;
    pending.clear();
    const prior = continuation;
    continuation = undefined;
    const fragments = prior ? [...prior.fragments, ...incoming] : incoming;
    const speechActivity = prior?.activity ?? firstExcerptActivity;
    firstExcerptActivity = undefined;
    latestExcerptActivity = undefined;
    const previousRecords = prior ? prior.previousRecords : mentionedRecords;
    mentionedRecords = false;
    const stale = last.offsetMs < latestOffset;
    utterance += 1;
    const streamId = prior?.streamId ?? `caller:excerpt-${utterance}`;
    for (const { speechActivity, ...fragment } of incoming) {
      ledger.appendFragment({ ...fragment, streamId, sequence: fragmentSequence++ });
      if (!stale) recovery.onEvent({ type: 'fragment', ...fragment, streamId, speechActivity });
    }
    const current = excerpt(fragments);
    if (stale) {
      call.diagnostic('policy.stale_excerpt', { eventId: last.eventId });
      return;
    }
    const turn = {
      fragments, activity: speechActivity, streamId, previousRecords,
      question: prior ? prior.question : lastCompletedQuestion,
      previousReply: prior?.reply,
      playingForm: prior?.playingForm,
      restoreFacts: prior?.restoreFacts ?? (speechActivity && ledger.checkpointFacts()),
      restoreScam: prior?.restoreScam,
      mandarin: prior?.mandarin ?? mandarin,
    };
    if (speechActivity) rememberTurn(turn);
    latestOffset = last.offsetMs;
    if (prior) {
      prior.restoreFacts();
      mandarin = prior.mandarin;
    }
    decideExcerpt(turn, current, prior);
    if (turn.previousReply && !prior.replyStarted && turn.reply !== turn.previousReply) {
      call.cancelSpeech('superseded', turn.previousReply.id);
    }
    turn.previousReply = undefined;
    if (prior?.playbackStarted) forgetTurn();
  }

  function decideExcerpt(turn, current, prior) {
    const { fragments, activity: speechActivity, streamId, previousRecords } = turn;
    const last = fragments.at(-1);
    const speechStart = speechActivity?.offsetMs;
    const micOnsetMs = speechActivity?.browserTimeMs;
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
    const recoveryText = text.replace(embeddedNoise, ' ').trim().replace(/^[.…,!?\p{Dash}\s]+/u, '').replace(/\s+/g, ' ');
    if (noise || unclearCue.test(recoveryText) || incompleteRequest.test(recoveryText.replace(recoveryPreface, ''))) {
      const assessment = { ...analysis, intent: 'unclear_speech' };
      if (recovery.assess(assessment)) return;
      if (recovery.hasActivePlayback()) {
        pendingRecoveryAssessment = assessment;
        return;
      }
    } else if (text) recovery.resume(analysis);
    const greeting = /^(?:hello|hi|hey|good morning|good afternoon|good evening)[.! ]*$/i.test(recoveryText);
    const thanks = /^(?:thanks|thank you)(?: for your help)?[.! ]*$/i.test(recoveryText);
    const goodbye = /^(?:bye|goodbye)[.! ]*$/i.test(recoveryText);
    if (call.liveSpeech && !speechActivity && (greeting && lastCourtesy === 'greeting' ||
        thanks && ['thanks', 'goodbye'].includes(lastCourtesy) || goodbye && lastCourtesy === 'goodbye')) return;
    if (!greeting && !thanks && !goodbye) lastCourtesy = undefined;
    if (call.liveSpeech && greeting) {
      speakCourtesy('server-greeting', 'Hello. How can I help you?', 'greeting');
      return;
    }
    const previousDomain = domain;
    const priorRevision = ledger.snapshot().revision;
    const nextDomain = domain ? correctedDomain(current.text)
      : isScamIntake(text) ? 'scam'
      : identifiesMrtLoss(text) ? 'lost'
      : neighbour ? 'neighbour' : undefined;
    selectDomain(nextDomain);
    if (!domain && text && callerClauses(text).every(clause => !clause.text.trim() || vagueAssistance.test(clause.text.trim()))) {
      action(clarification);
      return;
    }

    const question = prior ? prior.question : lastCompletedQuestion;
    const browserTiming = micOnsetMs !== undefined || question?.browserTimeMs !== undefined;
    const followsBrowserPlayback = micOnsetMs > question?.browserTimeMs;
    const followsAudibleEnd = browserTiming ? followsBrowserPlayback : speechStart >= question?.offsetMs;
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
      if (stationReply && ledger.get('mrtAlightingStation')?.status === 'confirmed') lastCompletedQuestion = undefined;
    } else if (domain === 'neighbour') {
      urgentIntake.capture(current, { urgent: false, ...safety });
    }
    let consumed;
    const next = call.liveSpeech && domain === 'lost' ? evaluateLostProperty(ledger) : undefined;
    const answer = call.liveSpeech && voiceGuidanceForQuestion(current.text, domain,
      domain === 'neighbour' ? urgentIntake.referral() : next, previousRecords);
    if (domain === 'scam') {
      mentionedRecords = call.liveSpeech && !answer && mentionsScamRecords(callerAssertions(current.text, { omitReportedClaims: true }));
      const before = prior?.restoreScam?.();
      if (speechActivity) turn.restoreScam ??= scam.checkpointReply();
      consumed = scam.receive(current, {
        before,
        question: afterQuestion ? question : undefined,
        canConfirmDraft: followsBrowserPlayback,
        answeringQuestion: Boolean(answer),
        speechStartMs: speechStart,
        classifyUnclear: Boolean(resolveTurn),
      });
      if (consumed && consumed !== 'classify-transfer') lastCompletedQuestion = undefined;
      if (consumed === 'classify-transfer') {
        if (prior && currentSpeech) project();
        resolveAmbiguity({ current, question, actions: transferActions, clip: speechActivity?.clip }, result => {
          lastCompletedQuestion = undefined;
          let citedTurn = current;
          if (result?.recoveredText && speechActivity?.clip === 'scam-transfer') {
            const recovered = call.recordRecoveredCaption?.({ text: result.recoveredText,
              offsetMs: fragments[0].offsetMs, endMs: last.endMs ?? last.offsetMs });
            if (recovered) {
              ledger.appendFragment({ ...recovered, streamId, sequence: fragmentSequence++ });
              citedTurn = excerpt([recovered]);
            } else {
              result = undefined;
            }
          }
          scam.resolveTransferClassification(citedTurn, result);
          project();
        });
        return;
      }
    }
    if (prior && pendingForm && !pendingForm.started && next?.route !== 'sbs-transit') cancelForm();
    if (domain) project();
    if (call.liveSpeech) {
      if (domain === 'lost' && next?.route === 'sbs-transit' && (stationReply || answer)) {
        const station = ledger.get('mrtAlightingStation');
        const exit = station?.status === 'confirmed' ? station.value : null;
        if (exit && (stationReply || mandarin && asksMandarinForm(text))) {
          const journey = ` You can include ${exit} as your exit station.`;
          speakForm({ id: 'lost-form-answer:' + utterance + (mandarin ? ':zh' : ''),
            ...(!mandarin && { language: 'en' }),
            text: mandarin ? mandarinForm(exit) : question.text + journey, deferDuringCallerTurn: true });
          return;
        }
      }
      if (domain === 'lost' && answer && next?.route === 'sbs-transit' && ledger.get('mrtAlightingStation')?.status !== 'confirmed') {
        const id = 'lost-form-station:' + utterance + (mandarin ? ':zh' : '');
        speakForm({ id, ...(!mandarin && { language: 'en' }),
          text: mandarin ? mandarinStation : 'Where did you get off?', deferDuringCallerTurn: true }, answer);
        return;
      }
      const canClose = !currentSpeech;
      const finishedLostGuidance = domain === 'lost' && (lostPlayback.getOutcome() ||
        completedFormUtterance === utterance - 1 && next?.route === 'sbs-transit');
      if (finishedLostGuidance && canClose && !mandarin &&
          /\b(?:thanks for|thank you for|(?:thank you|thanks)[, ]+goodbye|i(?:'| wi)ll do that)\b/i.test(text) && !text.includes('?')) {
        speakCourtesy('lost-close', 'You’re welcome. Happy to help.', 'goodbye');
        return;
      }
      if (domain === 'scam' && canClose && !answer && !recovery.hasActivePlayback() && scam.snapshot().bank.status === 'advice-delivered' &&
          /\b(?:i(?:’|'| wi)ll|i am going to|i['’]m going to) (?:keep (?:them|both|it) and )?(?:call|contact|ring|phone) (?:them|(?:my |the )?bank)\b/i.test(callerAssertions(current.text, { omitReportedClaims: true }))) {
        speakCourtesy('scam-close', 'You’re welcome. Take care.', 'goodbye');
        return;
      }
      if (domain === 'neighbour' && canClose && !answer && !recovery.hasActivePlayback() &&
          call.snapshot().outcome?.status === 'guidance-given' &&
          /^(?:(?:thanks|thank you)(?: for explaining)?[,.!\s]+)?(?:goodbye|bye)[.!]*$/i.test(current.text.trim())) {
        speakCourtesy('neighbour-close', 'You’re welcome. Take care.', 'goodbye');
        return;
      }
      if (!answer && !currentSpeech && !recovery.hasActivePlayback() && thanks) {
        speakCourtesy('server-thanks', 'You’re welcome. Happy to help.', 'thanks');
        return;
      }
      if (!answer && !currentSpeech && goodbye) {
        speakCourtesy('server-goodbye', 'Goodbye. Take care.', 'goodbye');
        return;
      }
      if (answer && domain === 'neighbour' && currentSpeech?.id === answer.id) return;
      if (!answer) {
        const unverifiedGuidance = asksForVoiceGuidance(current.text);
        if (currentSpeech) return;
        if (resolveTurn && text && !consumed && previousDomain === domain &&
            (domain === 'neighbour' || priorRevision === ledger.snapshot().revision) && !recovery.hasActivePlayback()) {
          clarifyTurn(current, afterQuestion ? question : undefined, unverifiedGuidance, evidenceIds);
          return;
        }
        if (!unverifiedGuidance) return;
      }
      const reply = answer?.text ??
        'Explain briefly that you could not verify an answer to the question. Offer the demo operator if the caller would like help.';
      const id = domain === 'scam' && answer ? (answer.tamil ? 'scam-evidence-answer:ta:' : 'scam-evidence-answer:') : 'caller-answer:';
      const language = scamDemo && domain === 'scam' && answer && !answer.tamil ? 'en' : undefined;
      speakReply({ id: id + utterance, text: reply, ...(language && { language }), deferDuringCallerTurn: true });
    }
  }

  function flush() {
    captionTimer = undefined;
    if (active && callerStream === undefined) {
      if (domain === 'lost' && pending.size) {
        const text = excerpt(orderedFragments()).text.trim();
        const unfinishedDenial = text.match(/[，,]\s*(?:不是|并非|並非)\s*([^，,。！？.!?;；\n]{0,12})$/u);
        if (unfinishedDenial && findMrtLines(text.slice(0, unfinishedDenial.index)).length &&
            !findMrtLines(unfinishedDenial[1]).length) {
          correctionCaptionDeadline ??= clock.now() + noCaptionMs;
          const remaining = correctionCaptionDeadline - clock.now();
          if (remaining > 0) {
            captionTimer = schedule(flush, remaining);
            return;
          }
        }
      }
      correctionCaptionDeadline = undefined;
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
    pendingForm = undefined;
    call.cancelSpeech('superseded', command.id);
  }

  function speakForm(command, question) {
    const existing = pendingForm?.command ?? recentTurn?.playingForm;
    if (existing && existing.text === command.text && existing.language === command.language) {
      if (pendingForm) pendingForm.utterance = utterance;
      else if (!question) completedFormUtterance = utterance;
      return;
    }
    if (pendingForm && !pendingForm.started) cancelForm();
    pendingForm = call.speak(command) ? { command, question, utterance } : undefined;
  }

  function canRetryLostSpeech(event, started, requestedAt) {
    return audioFailure(event) && !started && !event.id.endsWith(':retry-1') &&
      active && domain === 'lost' && !handoff.ownsConversation() &&
      requestedAt === utterance && !pending.size && callerStream === undefined && !firstExcerptActivity &&
      evaluateLostProperty(ledger)?.route === 'sbs-transit';
  }

  function onPlayback(event) {
    if (clarificationSpeech?.id === event.id) {
      if (event.state === 'started') {
        clarificationSpeech.started = true;
        lastCompletedQuestion = undefined;
      } else {
        if (event.state === 'completed' && clarificationSpeech.question) {
          lastCompletedQuestion = completedQuestion(clarificationSpeech.question, event);
        }
        clarificationSpeech = undefined;
      }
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
            lastCompletedQuestion = completedQuestion({ ...form.question, id: event.id, route: 'form-station', spokenText: form.command.text }, event);
          } else {
            completedFormUtterance = form.utterance;
          }
        } else if (canRetryLostSpeech(event, form.started, form.utterance)) {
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
      if (next.kind === 'guidance' && !pendingForm && !currentSpeech &&
          event.id.endsWith(':zh') &&
          canRetryLostSpeech(event, next.started, referralUtterance)) {
        const retry = lostPlayback.retryUnheardReferral(next.id);
        if (retry) scheduleDecision(retry, mandarinReferral);
      }
      if (active && next.kind === 'guidance' && event.reason !== 'superseded') project();
      if (!handoffActive && lostPlayback.relevantQuestion(next) &&
          (event.reason === 'local_interruption' || !next.started && audioFailure(event))) {
        projectAfterUtterance = true;
        if (callerStream === undefined) settleCaption();
      }
    } else if (domain === 'scam') {
      const resumeUnheard = event.reason === 'safety_check' && !next.started;
      const retry = next.kind === 'question' && !next.started && !next.retry &&
        (resumeUnheard || !handoffActive && audioFailure(event));
      if (scam.playback({ ...event, questionId: next.questionId, retry }) && !handoffActive) call.update(scam.project());
      const canRetryDemoSpeech = scamDemo && !next.started && audioFailure(event) && !handoffActive && callerStream === undefined && !pending.size;
      const retryDemoSpeech = canRetryDemoSpeech && (scam.retryTamilQuestion(event.id) ||
        event.id === 'scam-bank-first' && scam.repeatBankGuidance());
      if (retryDemoSpeech || retry && !handoffActive) scheduleQuestionFallback();
    } else if (!handoffActive && domain === 'neighbour' && next.kind === 'guidance') {
      projectNeighbour();
    } else if (!handoffActive && domain === 'neighbour' && next.route === 'neighbour-intake' &&
        !next.started && !next.retry && audioFailure(event)) {
      neighbourRetry = true;
      scheduleQuestionFallback();
    }
  }

  function cancelPendingResolution() {
    pendingResolution?.abort();
    pendingResolution = undefined;
    if (clarificationSpeech && !clarificationSpeech.started) {
      const { id } = clarificationSpeech;
      clarificationSpeech = undefined;
      call.cancelSpeech('superseded', id);
    }
  }

  function onMedia(event) {
    if (event.state === 'speech_started' && !lastActivity) {
      if (continuation) {
        clock.clearTimeout(captionTimer);
        processExcerpt();
      }
      forgetTurn();
      const continuingExcerpt = firstExcerptActivity && (captionTimer !== undefined || pending.size);
      clock.clearTimeout(captionTimer);
      captionTimer = undefined;
      cancelPendingResolution();
      callerStream = event.offsetMs;
      if (!continuingExcerpt) {
        firstExcerptActivity = event;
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
        forgetTurn();
        continuation = undefined;
        seenCaptions.clear();
        pendingResolution?.abort();
        pendingResolution = undefined;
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
      if (event.state === 'started') {
        forgetTurn();
        if (continuation) {
          continuation.playbackStarted = true;
          if (continuation.reply?.id === event.id) continuation.replyStarted = true;
          if (pendingForm?.command.id === event.id) continuation.playingForm = pendingForm.command;
        }
      }
      onPlayback(event);
      if (['completed', 'interrupted', 'stalled'].includes(event.state)) drainRecovery();
    }
    if (!active) return;
    if (event.type === 'fragment' && event.speaker === 'caller') {
      if (seenCaptions.has(event.eventId)) return;
      seenCaptions.add(event.eventId);
      if (!pending.size) {
        if (continuesTurn(event)) continuation = recentTurn;
        forgetTurn();
      }
      cancelPendingResolution();
      pending.set(event.eventId, { ...event, speechActivity: latestExcerptActivity });
      const start = providerStart(event);
      if (start !== undefined) {
        const end = event.endMs >= start ? event.endMs : start;
        latestProviderBoundary = Math.max(latestProviderBoundary, end);
      }
      if (event.offsetMs >= latestOffset) recovery.observeBufferedCaption(event);
      call.deferRoutineSpeech?.(true);
      if (!continuation && !pendingForm?.started) cancelForm();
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
      pendingResolution?.abort();
      forgetTurn();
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

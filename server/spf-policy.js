import { createEvidenceLedger } from './spf-evidence.js';
import { callerAssertions, callerClauses } from './spf-caller-text.js';
import { createSpfHandoff, findImmediateDangerClause } from './spf-handoff.js';
import {
  applyLostPropertyProposal, createLostPropertyPlayback, evaluateLostProperty, projectLostProperty,
} from './spf-lost-property.js';
import { findMrtLines, findMrtOperators } from './spf-mrt-directory.js';
import { createSpfRecovery, SPF_RECOVERY_PROMPTS } from './spf-recovery.js';
import { createSpfLocationProjection } from './spf-triage-location.js';
import { createSpfUrgentIntake } from './spf-urgent-intake.js';
import { createScamIntake, SCAM_FIELDS, validateScamFact } from './spf-scam.js';

const quietClock = { setTimeout, clearTimeout };
const lostRail = /\b(?:mrt|train|rail|station|platform|line)\b/i;
const loss = /\b(?:lost|left|misplaced|forgot|missing|stolen|theft|took|taken|pickpocket(?:ed)?)\b/i;
const lostItem = /\b(?:lost|left|misplaced|forgot)(?:\s+behind)?\s+(?:my|a|the|an)\s+([a-z -]+?)(?=\s+(?:on|at|in|by|near|after|when|during|and|but)\b|[,.!?;]|$)/i;
const correction = /\b(?:actually|sorry|correction|i mean|rather|instead|wait|not)\b/i;
const scamCue = /\b(?:scam(?:med|mer|mers)?|fraud|phishing)\b/i;
const neighbourCue = /\b(?:neighbou?rs?|next door|(?:shouting|noise) (?:in the corridor|outside my flat))\b/i;
const incompleteRequest = /^(?:i(?:'m| am) (?:calling|trying to call) (?:about|because)|i (?:need|want) (?:to|help with)|can you help (?:me )?with)[\s.…,!?-]*$/i;
const credentialCue = /\b(?:otp|one[- ]time (?:code|password)|pin|passcode|password|(?:bank |card |account )number|login)\b/i;
const timingCue = /\b(?:earlier today|just now|today|yesterday|this (?:morning|afternoon|evening)|last (?:night|week|month)|(?:[\w]+(?: [\w]+){0,3}) (?:minutes?|hours?|days?|weeks?|months?) ago|(?:around |at )?\d{1,2}(?::\d{2})? ?(?:a\.?m\.?|p\.?m\.?))\b/gi;
const amountCue = /(?:\bsgd\s*|s?\$\s*)\d(?:[\d,.]*\d)?|\b(?:[\d,.]+|[a-z]+(?:[ -][a-z]+){0,7}) (?:singapore )?dollars?\b|\b[\d,.]+ sgd\b/gi;
const jokeCue = /\b(?:just kidding|only kidding|just joking|only joking|this is (?:just |only )?a prank|made (?:that|it) up)\b/i;
const unclearCue = /^\s*(?:(?:\[\s*(?:inaudible|unintelligible|unclear)\s*\]|\(\s*(?:inaudible|unintelligible|unclear)\s*\)|uh+|um+|hm+|huh|mhm|inaudible|unintelligible)(?:[,?.!…\p{Dash}\s]+|$))+$/iu;
const briefReply = /^(?:y(?:es|eah|ep)|no(?:pe)?|ok(?:ay)?|right|correct|thanks|thank you|that's (?:right|correct)|i confirm)[.!\s]*$/i;
const scamValues = {
  [SCAM_FIELDS.transferStatus]: ['not_transferred', 'transferred'],
  [SCAM_FIELDS.accountCompromised]: ['not_compromised', 'compromised'],
};
const scamAnswers = {
  'scam-check-transfer': SCAM_FIELDS.transferStatus,
  'scam-check-account': SCAM_FIELDS.accountCompromised,
};
const bankRepeatRequest = /^(?:(?:can|could|would) you (?:please )?)?(?:please )?(?:repeat (?:that|the bank (?:advice|guidance|instructions?))|say that again)(?: please)?[.!?]*$/i;
const binaryReply = /^(?:(?<yes>yes)(?:,? i did)?|no(?:,? i did(?: not|n't))?)[.!\s]*$/i;
const scamLabels = {
  [SCAM_FIELDS.transferStatus]: ['Money transfer', { transferred: 'Transferred', not_transferred: 'No transfer' }],
  [SCAM_FIELDS.transferTiming]: ['Transfer timing'],
  [SCAM_FIELDS.accountCompromised]: ['Banking access', { compromised: 'Reported compromise', not_compromised: 'No reported compromise' }],
  [SCAM_FIELDS.transferAmount]: ['Transfer amount'],
};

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

function scamCapture(ledger, current, text) {
  const propose = (field, value, found) => ledger.propose({
    field, value, evidence: found, correction: correction.test(text),
  }, validateScamFact);
  const transferClauses = callerClauses(text).filter(clause => !clause.question && clause.text.trim()).reverse();
  for (const clause of transferClauses) {
    const start = clause.start + clause.text.length - clause.text.trimStart().length;
    const evidence = current.evidence(start, start + clause.text.trim().length);
    if (scamValues[SCAM_FIELDS.transferStatus].some(value => propose(SCAM_FIELDS.transferStatus, value, evidence).ok)) break;
  }
  for (const value of scamValues[SCAM_FIELDS.accountCompromised]) {
    if (propose(SCAM_FIELDS.accountCompromised, value, current.evidence()).ok) break;
  }

  if (ledger.get(SCAM_FIELDS.transferStatus)?.value !== 'transferred') return;
  for (const [field, pattern] of [[SCAM_FIELDS.transferTiming, timingCue], [SCAM_FIELDS.transferAmount, amountCue]]) {
    for (const match of [...text.matchAll(pattern)].reverse()) {
      const words = match[0].split(' ');
      while (words.length) {
        const value = words.join(' ');
        const start = match.index + match[0].lastIndexOf(value);
        if (propose(field, value, current.evidence(start, start + value.length)).ok) break;
        words.shift();
      }
      if (words.length) break;
    }
  }
}

function lostCapture(ledger, current, text, questionRoute) {
  const options = { questionRoute };
  const propose = (field, value, evidence = current.evidence()) => applyLostPropertyProposal(ledger, {
    field, value, evidence, correction: correction.test(text),
  }, options);
  if (lostRail.test(text) && loss.test(text)) propose('intent', 'MRT lost property');
  for (const [field, discover] of [['mrtLine', findMrtLines], ['mrtOperator', findMrtOperators]]) {
    for (const mention of discover(text).reverse()) {
      if (propose(field, mention.id, current.evidence(mention.start, mention.end)).ok) break;
    }
  }
  for (const value of ['no', 'yes', 'unknown']) {
    if (propose('theftConcern', value).ok) break;
  }
  const itemMatch = lostItem.exec(text);
  const item = itemMatch?.[1]?.trim();
  if (item) {
    const start = text.indexOf(item, itemMatch.index);
    propose('lostItem', item, current.evidence(start, start + item.length));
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
  const handoff = createSpfHandoff(call, handoffSettings);
  const urgentLocations = createSpfLocationProjection({ resolve: resolveLocation, onChange: projectNeighbour });
  const urgentIntake = createSpfUrgentIntake(ledger, urgentLocations);
  const recovery = createSpfRecovery({ call, handoff, clock, ...recoverySettings });
  const lostPlayback = createLostPropertyPlayback(ledger, (event, { guidanceId, revision, reason }) =>
    call.diagnostic(`policy.${event}`, { id: guidanceId, revision, reason }));
  const scam = createScamIntake(ledger);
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
  let neighbourIntake = false;

  function schedule(callback, wait) {
    const timer = clock.setTimeout(callback, wait);
    timer?.unref?.();
    return timer;
  }

  function action(next) {
    if (handoff.ownsConversation()) return;
    if (currentSpeech && currentSpeech.id !== next?.id) {
      const stillCurrent = currentSpeech.text === next?.text;
      if (stillCurrent) return;
      // Bank guidance always finishes unless an urgent conversation takes over
      // or the caller retracts the premise of the bank advice.
      const { bank } = scam.snapshot();
      if (currentSpeech.id === bank.id && bank.status === 'advice-pending') return;
      call.cancelSpeech('superseded');
      currentSpeech = undefined;
    }
    if (!next || spoken.has(next.id) || next.kind === 'question' && lastQuestions.has(next.text)) return;
    if (domain === 'lost' && !lostPlayback.claim(next)) return;
    spoken.set(next.id, next);
    if (next.kind === 'question') lastQuestions.add(next.text);
    currentSpeech = next;
    call.diagnostic('policy.decision_scheduled', { id: next.id, revision: next.revision });
    call.speak({ ...next, deferDuringCallerTurn: true });
  }

  function project() {
    if (handoff.ownsConversation()) return;
    if (domain === 'lost') {
      const next = evaluateLostProperty(ledger);
      if (!next) return;
      const outcome = lostPlayback.getOutcome();
      call.update({
        ...projectLostProperty(ledger, next),
        intent: 'MRT lost property', urgency: 'Routine',
        outcome: outcome && { ...outcome, label: 'Guidance given' },
      });
      action(next);
      return;
    }
    if (domain !== 'scam') return;
    const next = scam.decision();
    const { bank, reportDraft } = scam.snapshot();
    const { fields, changes } = ledger.snapshot();
    const details = Object.entries(scamLabels).flatMap(([field, [label, labels]]) => {
      const fact = fields[field];
      if (!fact) return [];
      const display = entry => ({
        value: labels?.[entry.value] ?? entry.value,
        uncertain: entry.status === 'uncertain',
        evidence: entry.evidence,
      });
      return [{
        label, ...display(fact), superseded: changes.filter(change => change.field === field && change.previous)
          .map(change => display(change.previous)),
      }];
    });
    const nextSteps = [];
    const ruleVersion = next?.ruleVersion ?? bank.ruleVersion;
    const officialSources = sources => sources.map(source => ({ ...source, ruleVersion }));
    if (bank.status !== 'not-required') nextSteps.push({
      title: bank.status === 'advice-delivered' ? 'Bank guidance given' : 'Contact your bank first',
      text: bank.text, sources: officialSources(bank.sources), evidence: bank.evidence,
      transcriptFlag: { tone: 'amber', label: 'Contact your bank first', speechId: bank.id },
    });
    if (reportDraft) nextSteps.push({
      title: ({
        ready: 'Draft ready', 'needs-correction': 'Draft needs correction',
        'awaiting-confirmation': 'Draft awaiting confirmation', 'awaiting-review': 'Draft awaiting readback',
      })[reportDraft.status],
      text: reportDraft.status === 'ready' ? `${reportDraft.summary} ${reportDraft.filingInstruction}` : reportDraft.summary,
      evidence: [...reportDraft.evidence, ...reportDraft.confirmationEvidence], sources: officialSources(reportDraft.sources),
    });
    if (next && !reportDraft && bank.status === 'not-required') nextSteps.push({
      title: next.kind === 'guidance' ? 'Recommended next step' : 'Clarification needed',
      text: next.text, evidence: next.evidence, sources: officialSources(next.sources),
    });
    const ready = reportDraft?.status === 'ready';
    const completed = spoken.get('scamshield-check')?.completed;
    call.update({
      intent: 'Suspected scam', urgency: 'Routine', details, nextSteps,
      outcome: ready ? { status: 'draft-ready', label: 'Draft ready', reportSubmitted: false }
        : bank.status === 'advice-delivered' || completed
          ? { status: 'guidance-given', label: 'Guidance given', reportSubmitted: false }
          : null,
    });
    if (ready || completed) recovery.stopSilence();
    action(next);
  }

  function respond() {
    for (const event of delegates.values()) {
      if (!event.signal?.aborted) event.respond('Atlas is handling the intake. Continue listening. Do not repeat or provide guidance.');
    }
    delegates.clear();
  }

  function orderedFragments() {
    return [...pending.values()].sort((first, second) => first.offsetMs - second.offsetMs || first.sequence - second.sequence);
  }

  function projectNeighbour() {
    const snapshot = call.snapshot();
    if (snapshot.handoff?.priority !== 'urgent' && (!neighbourIntake || domain)) return;
    call.update({ details: urgentIntake.project(snapshot.handoff, snapshot.transcript) });
  }

  function checkImmediateDanger() {
    if (urgentRequested) return;
    const fragments = orderedFragments();
    if (fragments.at(-1).offsetMs < latestOffset) return;
    const current = excerpt(fragments);
    const clause = findImmediateDangerClause(current.text);
    if (!clause) return;
    urgentRequested = handoff.requestImmediateDanger(current.evidence(clause.start, clause.end));
    if (urgentRequested) {
      recovery.stopSilence('handoff');
      projectNeighbour();
    }
  }

  function processExcerpt() {
    const fragments = orderedFragments();
    const last = fragments.at(-1);
    if (!last) return;
    pending.clear();
    const speechStart = firstExcerptActivity?.offsetMs;
    const micOnsetMs = firstExcerptActivity?.browserTimeMs;
    firstExcerptActivity = undefined;
    latestExcerptActivity = undefined;
    const stale = last.offsetMs < latestOffset;
    const streamId = `caller:excerpt-${++utterance}`;
    // Confirmation uses the excerpt's first onset. Recovery matches each burst
    // to the captions received while that burst was the latest caller activity.
    for (const { speechActivity, ...fragment } of fragments) {
      ledger.appendFragment({ ...fragment, streamId, sequence: fragmentSequence++ });
      recovery.onEvent({ type: 'fragment', ...fragment, streamId, speechActivity: stale ? undefined : speechActivity });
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
    if (neighbour && !call.snapshot().intent) call.update({
      intent: 'Neighbour complaint', ...(handoff.hasUrgency() ? {} : { urgency: 'Routine' }),
    });
    neighbourIntake ||= neighbour;
    handoff.onEvent({
      ...last, text: current.text, evidenceIds, evidenceFor: current.evidence,
      completeExcerpt: true, micOnsetMs, speechStartMs: speechStart,
    });
    const urgent = call.snapshot().handoff?.priority === 'urgent';
    if (neighbourIntake && !domain || urgent) {
      urgentIntake.capture(current, { urgent });
      projectNeighbour();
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
    if (unclearCue.test(text) || incompleteRequest.test(text)) {
      const assessment = { ...analysis, intent: 'unclear_speech' };
      if (recovery.assess(assessment)) return;
      if (recovery.hasActivePlayback()) {
        pendingRecoveryAssessment = assessment;
        return;
      }
    }
    if (!domain && scamCue.test(text)) domain = 'scam';
    if (!domain && lostRail.test(text) && loss.test(text)) domain = 'lost';

    const question = lastCompletedQuestion;
    // The browser detects a mic turn after sustained signal. Compare its first
    // signal sample against the actual playback end on the same monotonic clock.
    const browserTiming = micOnsetMs !== undefined || question?.browserTimeMs !== undefined;
    const followsBrowserPlayback = micOnsetMs > question?.browserTimeMs;
    const followsAudibleEnd = browserTiming ? followsBrowserPlayback : speechStart >= question?.offsetMs;
    const afterQuestion = question && Number.isFinite(question.offsetMs) &&
      fragments.every(({ eventId, offsetMs }) => !question.pendingIds.has(eventId) && offsetMs >= question.providerBoundary) &&
      (browserTiming || speechStart !== undefined ? followsAudibleEnd && speechStart !== question.overlappingSpeechStart
        : fragments[0].offsetMs >= question.offsetMs);
    if (domain === 'scam') {
      const draft = scam.snapshot().reportDraft;
      const response = binaryReply.exec(current.text.trim().replaceAll('’', "'"));
      const field = scamAnswers[question?.id];
      if (afterQuestion && field && response && scam.decision()?.id === question.id) {
        const value = scamValues[field][response.groups.yes ? 1 : 0];
        ledger.propose({ field, value, evidence: current.evidence() }, () => ({ value }));
        lastCompletedQuestion = undefined;
        project();
      } else if (afterQuestion && followsBrowserPlayback && draft && question.id === `scam-report-review-${draft.revision}` &&
          scam.confirmDraft({ revision: draft.revision, evidence: current.evidence(), speechStartMs: speechStart })) {
        project();
      } else if (bankRepeatRequest.test(text) && scam.repeatBankGuidance()) {
        project();
      } else if (!briefReply.test(text) && !credentialCue.test(text)) {
        scamCapture(ledger, current, callerAssertions(current.text, { omitReportedClaims: true }));
        project();
      } else if (credentialCue.test(text)) {
        // A credential disclosure can establish compromise. Only the validated
        // status goes into the report and the browser never repeats the secret.
        for (const value of scamValues[SCAM_FIELDS.accountCompromised]) {
          if (ledger.propose({ field: SCAM_FIELDS.accountCompromised, value, evidence: current.evidence() }, validateScamFact).ok) break;
        }
        project();
      }
    } else if (domain === 'lost') {
      lostCapture(ledger, current, assertions, afterQuestion ? question.route : undefined);
      project();
    } else if (neighbourIntake) {
      const question = urgentIntake.question();
      if (question) action({ ...question, id: question.route, kind: 'question' });
    }
  }

  function flush() {
    captionTimer = undefined;
    if (active && callerStream === undefined) {
      processExcerpt();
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
    if (!active || callerStream !== undefined || pending.size || !expiredTranscriptActivity || recovery.hasActivePlayback()) return;
    const speechActivity = expiredTranscriptActivity;
    expiredTranscriptActivity = undefined;
    recovery.assess({ intent: 'unclear_speech', speechActivity });
  }

  function drainRecovery() {
    if (!active || callerStream !== undefined || pending.size || recovery.hasActivePlayback()) return;
    if (pendingRecoveryAssessment && recovery.assess(pendingRecoveryAssessment)) pendingRecoveryAssessment = undefined;
    assessMissingTranscript();
  }

  function onPlayback(event) {
    if (event.id === SPF_RECOVERY_PROMPTS.joke && event.state === 'completed') awaitingJokeAnswer = true;
    if (event.state === 'started' && Object.values(SPF_RECOVERY_PROMPTS).includes(event.id)) lastCompletedQuestion = undefined;
    const next = spoken.get(event.id);
    if (!next) return;
    if (event.state === 'started') {
      next.started = true;
      lastCompletedQuestion = undefined;
      if (next.route) lostPlayback.start(next.id);
      return;
    }
    if (currentSpeech?.id === event.id) currentSpeech = undefined;
    if (event.state === 'completed') {
      next.completed = true;
      if (next.kind === 'question' && next.started) lastCompletedQuestion = {
        ...next, offsetMs: event.offsetMs, browserTimeMs: event.browserTimeMs, providerBoundary: latestOffset,
        pendingIds: new Set(pending.keys()), overlappingSpeechStart: callerStream,
      };
      if (next.route && lostPlayback.finish(next.id) && lostPlayback.getOutcome()) recovery.stopSilence();
      scam.playback(event);
      if (callerStream !== undefined || pending.size) projectAfterUtterance = true;
      else project();
    } else if (next.route) {
      lostPlayback.interrupt(next.id, event.reason ?? event.state);
    } else if (next.started) {
      scam.playback(event);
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
        assessMissingTranscript();
      }, noCaptionMs);
    }
    if (['disconnected', 'muted', 'stalled'].includes(event.state)) {
      callerStream = undefined;
      lastActivity = undefined;
      clock.clearTimeout(transcriptTimer);
      expiredTranscriptActivity = undefined;
      if (pending.size || projectAfterUtterance) settleCaption();
      else {
        firstExcerptActivity = undefined;
        latestExcerptActivity = undefined;
        call.deferRoutineSpeech?.(false);
      }
    }
  }

  function onEvent(event) {
    if (event.type !== 'fragment') handoff.onEvent(event);
    if (event.type !== 'fragment') recovery.onEvent(event);
    if (event.type === 'call') {
      active = event.state === 'active';
      if (event.state === 'reset') urgentLocations.clear();
    }
    if (event.type === 'media') onMedia(event);
    if (event.type === 'playback') {
      onPlayback(event);
      if (['completed', 'interrupted', 'stalled'].includes(event.state)) drainRecovery();
    }
    if (!active) return;
    if (event.type === 'fragment' && event.speaker === 'caller') {
      pending.set(event.eventId, { ...event, speechActivity: latestExcerptActivity });
      call.deferRoutineSpeech?.(true);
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
      clock.clearTimeout(captionTimer);
      clock.clearTimeout(transcriptTimer);
      pending.clear();
      delegates.clear();
      recovery.close();
      handoff.close();
    },
  };
}

import { randomUUID } from 'node:crypto';
import { createSpfDeadline } from './spf-deadline.js';
import { callerAssertions, callerClauses, malayAttribution, omitQuotedSpeech } from './spf-caller-text.js';

export const SPF_EMERGENCY_SOURCE = Object.freeze({
  name: 'Singapore Police Force emergency contact numbers',
  url: 'https://www.police.gov.sg/Contact-Us',
  verifiedAt: '2026-12-10',
  ruleVersion: 'spf-human-handoff-v1',
});

const EMERGENCY_GUIDANCE = Object.freeze({
  text: 'For immediate police assistance in Singapore, call nine nine nine now. If it is unsafe to talk or you cannot speak, text seven zero nine nine nine with what is happening and where, if you know.',
  display: 'Call 999 for immediate police assistance in Singapore. If it is unsafe to talk or you cannot speak, text 70999 with what is happening and where, if you know.',
});
const HANDOFF_NOTICE = 'An operator will take over. Please stay on the line.';
const SAFETY_QUESTION = 'Is anyone in immediate danger right now?';
const ordinaryRequest = /\b(?:speak|talk) (?:to|with) (?:a |an |the )?(?:human|person|operator|officer)\b|\b(?:get|want|need) (?:me )?(?:a |an |the )(?:human|operator|officer)\b/gi;
const refusal = /\b(?:not|don'?t|never|no longer|no need|refuse|decline)(?: (?:really|actually|even|necessarily|please))*(?: (?:think|believe|feel)(?: that)? (?:i|we))?(?: (?:want|need|wish|have|like|to|and|or|nor))*$/i;
const instruction = /\b(?:told|asked|advised|instructed) (?:me|us) to(?: (?:have|need) to)?$/i;
const coordinated = /^,? *(?:and|or|nor)(?: to)?$/i;

function asksForOperator(text) {
  const speech = text.replace(/,? *\b(?:um+|uh+|erm+|er+)\b,? */gi, ' ').replace(/ +/g, ' ');
  let previousEnd = 0;
  for (const match of speech.matchAll(ordinaryRequest)) {
    const before = speech.slice(previousEnd, match.index).trim();
    const sharesScope = previousEnd > 0 && coordinated.test(before);
    previousEnd = match.index + match[0].length;
    if (!sharesScope && !refusal.test(before) && !instruction.test(before)) return true;
  }
  return false;
}

const nounWord = String.raw`(?!(?:and|or|but|nor|that|who|am|is|are|was|were|has|have|do|does|did)\b)[a-z]+(?:[-'][a-z]+)*`;
const nounPhrase = `${nounWord}(?: ${nounWord}){0,3}`;
const determiner = '(?:my|our|your|his|her|their|the|this|that|a|an)';
const premisesOwner = `(?:(?:${determiner} )?${nounPhrase}(?:'s|s')|${determiner})`;
const dangerNow = new RegExp(String.raw`\b(?:attack(?:ing|s)?|assaulting|beating|hitting|choking|strangling|stabbing|shooting|breaking in(?:to (?<entryOwner>${premisesOwner}) (?:(?:front |back )?door|flat|apartment|house|home|unit)(?=$|[.!?,;]|\s+(?:again|at|from|through|while|now|right now|currently|as|in|and)\b))?|trying to (?:break|kick|force) (?:in|down)|forc(?:e|ing) (?:his|her|their) way in|(?:aiming|pointing) (?:a |the )?(?:loaded )?(?:gun|rifle|pistol|weapon) at|(?:has|holding|with|got|brandishing) (?:a |the )?(?:knife|gun|weapon|machete)|(?:threaten(?:ed|ing|s)?|going) to (?:kill|stab|shoot|hurt|attack|hit|punch|kick|beat|strangle|choke)|(?:smash(?:ing)?|kick(?:ing)?) (?:(?<doorOwner>${premisesOwner}) )?(?:(?:front|back) )?door(?: down)?|(?:immediate|real) danger|in danger|(?:cannot|can't) breathe|unconscious)\b`, 'i');
const unspecifiedThreat = /\bthreatening (?:me|us|him|her|them|someone|people|(?:my|our) \w+)\b/i;
const unsafeStatement = /\b(?:not safe|unsafe|(?:do not|don't|does not|doesn't) feel safe)\b/i;
const presentFeeling = /^(?:do not|don't|does not|doesn't) feel safe$/i;
const pastLink = /\b(?:was|were|had been)\s+(?:(?:still|already)\s+)?$/i;
const dangerKind = cue => {
  if (/^(?:breaking in|trying to (?:break|kick|force) (?:in|down)|forc(?:e|ing) )/i.test(cue)) return 'forced-entry';
  if (/^(?:kick|smash)/i.test(cue)) return 'door-impact';
  if (/^(?:threaten|going to)/i.test(cue)) return 'threat';
  if (unsafeStatement.test(cue)) return 'caller-unsafe';
  if (/^(?:(?:immediate|real) danger|in danger)/i.test(cue)) return 'safety';
  return cue.replace(/(?:ing|s)$/, '');
};
function dangerReferent(cue) {
  const owner = cue.groups?.entryOwner ?? cue.groups?.doorOwner;
  if (!owner || /^(?:the|this|that|a|an)$/.test(owner)) return undefined;
  return owner.replace(/^our$/, 'my').replace(/neighbour/g, 'neighbor')
    .replace(/^the neighbor's$/, "my neighbor's");
}

const forceAgainstDoor = /\bsmashing into (?<doorOwner>my|our) (?:front )?door\b/i;
const bodyImpact = /\b(?:(?:his|her|their|someone's|my neighbou?r(?:'?s)?) shoulder|someone|somebody|he|she|they|my neighbou?r)\s+(?:is|are)\s+$/i;
const forceEvidence = /\b(?:over and over|repeatedly|(?:the (?:door )?frame|the door) is (?:splintering|breaking|giving way))\b/i;
const adjacentDoorDamage = /^the (?:door frame|frame|door) is (?:splintering|breaking|giving way)(?: right now)?[.!;]?$/i;
const uncertainty = /\b(?:could be|might be|maybe|probably|not sure|i think|as far as i (?:can tell|know)|sounds? like|can(?:not|'t) tell|(?:don't|do not) know (?:if|whether))\b/i;
const qualifiedDanger = /\b(?:i heard someone scream(?:ing)?|sounds? (?:violent|serious)|someone (?:is )?screaming|someone (?:is )?shouting for help|(?:heard|hear) (?:a |someone )?scream|(?:has |holding )?something (?:sharp|that looks like a weapon)|unsafe|dangerous)\b/i;
const historicalQualifier = /^(?:this|that|it) (?:was|happened|took place)\s+(?:yesterday|last (?:night|week|month|year)|earlier today|in the past|(?:a |\d+ )(?:minutes?|hours?|days?|weeks?|years?) ago)\b/i;
const historic = /\b(?:yesterday|last (?:night|week|month|year)|earlier today|has (?:gone|left)|already left|no longer|(?:a |\d+ )(?:minutes?|hours?|days?|weeks?|years?) ago|in the past|in a (?:movie|film|game)|was joking)\b/i;
const nonLiteral = /\b(?:(?:in|from|for|watching|playing|reading) (?:a|the|this|that) (?:movie|film|game|script|fictional story|novel)|(?:this|that|it) (?:is|was) (?:a|an|only a|just a) (?:quote|line|example|joke|prank|hypothetical)|hypothetically|imagine if|suppose|(?:just|only) (?:kidding|joking))\b/i;
const retraction = /^(?:(?:i(?:'m| was| am) )?(?:just|only) (?:kidding|joking)|(?:this|that|it) (?:is|was) (?:a|an|only a|just a) (?:quote|line|example|joke|prank|hypothetical))\b/i;
const fictionalRetraction = /^(?:sorry[, ]+)?i(?:'m| am) (?:just |only )?(?:quoting|(?:reading|reciting) (?:from )?(?:a|the|this|that) (?:movie script|film script|script|fictional story|novel))\b/i;
const fictionalQualifier = /^(?:(?:this|that|it) (?:is|was)|(?:that|this) happened) (?:just |only )?(?:in|from|for) (?:a|the|this|that) (?:(?:movie|film)(?: script)?|game|script|fictional story|novel)\b/i;
const fictionalQuoteIntroduction = /\b(?:a|the|this|that) (?:training video|movie|film|game|script|fictional story|novel|character|actor) (?:says?|said|reads?|read|shows?|showed)(?:[ ,:]+(?:that|quote))?[: ,]*$/i;
const reportedSpeech = /\b(?:quoted|quoting|pretend(?:ing)?|rehears(?:e|ing))\b/i;
const fictionalFrame = /\b(?:(?:a|the|this|that) (?:training video|movie|film|game|script|fictional story|novel|character|actor)|hypothetically|imagine if|suppose)\b/i;
const returnToPresent = /^\s*(?:wait\b|in real life\b|i(?:'m| am) serious\b|this is real\b)/i;
const conditional = /\b(?:if|whether)\b/i;
const presentLink = /(?:\b(?:am|is|are)|'(?:m|s|re))\s+(?:(?:right now|currently|still|in)\s+)?$/i;
const independentDanger = /^(?:has|got|cannot|can't)\b/i;
const denial = /\b(?:never|no|not|isn't|wasn't|aren't|don't|doesn't|didn't|without)\b(?:\W+\w+){0,3}\W*$/i;
const subjectLocation = `(?:(?:at|by|in|near|on|outside|inside|from) ${determiner} ${nounPhrase}|here|there|nearby|upstairs|downstairs|outside|inside)`;
const negativeActor = `(?:nobody|no one)(?: (?:else|at all|${subjectLocation})){0,3}`;
const negativeSubject = new RegExp(String.raw`\b${negativeActor}(?:'s| (?:is|was))?(?: (?:actually|currently|still|right now|in))?\s*$`, 'i');
const actorCount = String.raw`(?:[1-9][0-9]{0,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|a few|a couple of)`;
const countedActor = `${actorCount} (?:${nounWord} ){0,2}(?:people|persons?|men|man|women|woman|guys?|neighbou?rs?|intruders?|suspects?|adults?|teenagers?|children|kids?|strangers?|officers?)`;
const positiveActor = `(?:he|she|they|i|we|someone|somebody|${countedActor}|${determiner} ${nounPhrase})(?: ${subjectLocation})?`;
const independentSubject = new RegExp(String.raw`^(?:${negativeActor}|${positiveActor})(?: (?:am|is|are|was|were|isn't|aren't|has|have|do|does|don't|doesn't)|'(?:m|s|re))\b`, 'i');
const safeAnswer = /^(?:(?:no|nope)\b(?:[.!?]|$)|(?:(?:no|nope),? )?(?:(?:i(?:'m| am)|we(?:'re| are)|they(?:'re| are)|every(?:one|body) is) (?:safe|fine)\b|(?:nobody|no one) (?:is |was )?(?:hurt|in danger)|no (?:immediate |real )?danger\b))/i;
const noCurrentDanger = /^(?:(?:yes|no|yeah|nope)[, ]+)?(?:i(?:'m| am)|we(?:'re| are)|they(?:'re| are)|(?:he|she|someone|everyone|my \w+|our \w+) is) not (?:in (?:immediate )?danger|at risk)\b|^(?:(?:yes|no|yeah|nope)[, ]+)?(?:he|she|someone|everyone|my \w+|our \w+) isn't in (?:immediate )?danger\b/i;
const yesAnswer = /^(?:(?:yes|yeah|yep)(?:[,]? (?:i am|we are|(?:my|our) (?:child(?:ren)?|son|daughter|partner|friend|neighbou?r)|someone|he is|she is|they are))?|i am|we are)[.!,\s]*$/i;
const restrainedPerson = /\b(?:(?:has|have|got) (?:me|us|him|her|them|my \w+|our \w+) pinned|pinning (?:me|us|him|her|them|my \w+|our \w+)) (?:against (?:a|the) wall|to the (?:floor|ground))\b/i;
const currentRestraint = /\b(?:right now|currently|as we speak|still)\b/i;
const directRestraintActor = /^(?:i (?:can see|see) )?(?:\b(?:he|she|they|someone|somebody|(?:my|our|the) neighbou?r) (?:has|have|got)|\b(?:he|she|they|someone|somebody|(?:my|our|the) neighbou?r)(?: (?:is|are|has|have)|'(?:s|re|ve))\s+(?:got|pinning))\b/i;
const alternativeOperatorRequest = /^(?:please |(?:can|could|would) you )?put me through to (?:an? |the )?(?:real person|human|operator|officer)[.!?]*$/i;

function corroboratedDangerCue(text) {
  return clearDangerCue(text) ?? (currentRestraint.test(text) && directRestraintActor.test(text) ? restrainedPerson.exec(text) : null);
}

const terminalStates = new Set(['missed', 'failed', 'disconnected', 'completed']);
const peerSteps = new Set([
  'peer_created', 'operator_audio_requested', 'operator_audio_acquired', 'operator_setup_failed',
  'local_description_set', 'description_sent', 'remote_description_set', 'signaling_changed', 'signaling_failed',
  'ice_gathering_changed', 'ice_connection_changed', 'peer_connection_changed', 'peer_connection_failed',
  'peer_connection_lost', 'local_track_ended', 'remote_track_ended', 'remote_audio_track',
  'remote_audio_muted', 'remote_audio_unmuted', 'audio_play_requested', 'audio_play_started', 'audio_play_failed',
  'transport_reported_ready', 'transport_report_failed', 'caller_cutoff_requested', 'track_activation_started',
  'tracks_replaced', 'tracks_reported_active', 'track_activation_failed', 'playback_unmuted', 'media_failed',
]);
const maxPeerDiagnostics = 80;
const callerUnavailable = new Set(['disconnected', 'ended', 'lost', 'closed', 'failed']);
const terminalLabels = { missed: 'Operator did not answer', failed: 'Operator audio connection failed', disconnected: 'Handoff disconnected' };

function transcriptBoundary(snapshot) {
  return (snapshot.transcript ?? []).reduce((latest, fragment) => Math.max(latest, fragment.sequence ?? -1), -1);
}

function normalise(value) {
  return value.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
}

function clearDangerCue(text) {
  const cue = dangerNow.exec(text);
  if (cue) return cue;
  const impact = forceAgainstDoor.exec(text);
  return impact && bodyImpact.test(text.slice(0, impact.index)) ? impact : null;
}

const malayLeadIn = /^(?:(?:(?:wait|tunggu|tolong|sekarang)[, ]+|(?:don't|do not) move, *))*/i;
const malayDanger = /^(?:dia|mereka|jiran(?: saya)?|ada orang|orang itu) (?:(?:tengah|sedang|masih) |ternyata (?=(?:menendang|tendang)\b[^.!;]*\bsekarang\b))?(?:(?:menendang|tendang) pintu(?: rumah)? (?:saya|kami|aku)|(?:(?:mengugut|ugut)(?: saya)? (?:nak|mahu|untuk|akan)|(?<intent>nak|mahu|akan)) (?:men)?cederakan (?:saya|kami|aku))(?: (?:sekarang|lagi|ni|ini|sekarang ni|sekarang ini))?[.!;]*$/i;

const malayHistoricalQualifier = /^(?:itu|tu) (?:berlaku )?(?:semalam|tadi|dulu|malam tadi)\b/i;

function directMalayReport(text) {
  if (!/\b(?:tendang|menendang|cederakan|mencederakan)\b/i.test(text)) return false;
  const claims = text.replace(malayLeadIn, '').split(/, *(?:dan +)?| dan /i);
  return claims.every(claim => {
    const report = malayDanger.exec(claim);
    return report && (!report.groups.intent || /\bsekarang\b/i.test(claim) || /^sekarang\b/i.test(text));
  });
}

function unfinishedAttribution(fragment) {
  return fragment?.completeExcerpt && malayAttribution.test(fragment.text.trimEnd().replace(/(?:…+|\.{2,})$/, ''));
}

function dangerAssertion(value, attributed = false, findCue = clearDangerCue) {
  const visible = omitQuotedSpeech(value, { preserveSentenceBoundary: true, speechIntroduction: fictionalQuoteIntroduction });
  const clauses = [];
  let start = 0;
  let transition = false;
  const boundaries = [...visible.matchAll(/\b(?:but|however|actually)\b|(?<coordination>,?[ \t]+and\b|,)|[.!?;\n…]+/gi)];
  for (const [index, boundary] of boundaries.entries()) {
    const after = boundary.index + boundary[0].length;
    const end = /^[.!?;]/.test(boundary[0]) ? after : boundary.index;
    const clause = { start, end, transition };
    if (/^actually$/i.test(boundary[0]) && negativeSubject.test(normalise(visible.slice(start, end)))) continue;
    if (boundary.groups.coordination) {
      const leading = normalise(visible.slice(start, end));
      const clearCue = findCue(leading);
      const cue = clearCue ?? unspecifiedThreat.exec(leading) ?? unsafeStatement.exec(leading);
      const beforeCue = cue ? leading.slice(0, cue.index) : '';
      const following = normalise(visible.slice(after));
      if (!independentSubject.test(following)) continue;
      const afterCue = dangerNow.exec(following) ?? unspecifiedThreat.exec(following) ?? unsafeStatement.exec(following);
      const beforeFollowingCue = afterCue ? following.slice(0, afterCue.index) : '';
      const nextAssertion = normalise(visible.slice(after, boundaries[index + 1]?.index));
      if (!retraction.test(leading) && !negativeSubject.test(beforeCue) && !denial.test(beforeCue) &&
          !(cue && afterCue && (negativeSubject.test(beforeFollowingCue) || denial.test(beforeFollowingCue))) &&
          !(clearCue && independentSubject.test(leading) && findCue(nextAssertion)) &&
          !(safeAnswer.test(leading) && unsafeStatement.test(following))) continue;
    }
    clauses.push(clause);
    start = after;
    transition = /^[a-z]/i.test(boundary[0]);
  }
  clauses.push({ start, end: value.length, transition });
  let fictional = false;
  let assertions = [];
  const forget = (kind, referent) => {
    assertions = assertions.filter(assertion => assertion.kind !== kind ||
      assertion.referent && referent && assertion.referent !== referent);
  };
  const remember = (kind, assertion) => {
    forget(kind, assertion.referent);
    assertions.push({ ...assertion, kind });
  };
  let priorImpact;
  for (const clause of clauses) {
    const original = visible.slice(clause.start, clause.end);
    const text = normalise(original);
    const followsAttribution = attributed;
    const closedQuote = /[”’"']$/.test(value.slice(clause.start, clause.end));
    attributed = !closedQuote && malayAttribution.test(text.replace(/(?:…+|\.{2,})$/, '')) ||
      followsAttribution && !/[!?;]$|(?<!\.)\.$/.test(text);
    const previousImpact = priorImpact;
    priorImpact = undefined;
    if (clause.transition || returnToPresent.test(text)) fictional = false;
    if (retraction.test(text)) {
      assertions = [];
      continue;
    }
    if (fictionalQualifier.test(text) || historicalQualifier.test(text)) {
      assertions.pop();
      continue;
    }
    if (fictionalRetraction.test(text)) {
      assertions = [];
      fictional = true;
      continue;
    }
    if (fictionalFrame.test(text)) {
      const boundary = /[.!?…]+$/.exec(original)?.[0];
      const quoted = boundary && !value.endsWith(boundary, clause.end) &&
        fictionalQuoteIntroduction.test(original.slice(0, -boundary.length));
      if (!quoted) fictional = true;
      continue;
    }
    if (fictional || nonLiteral.test(text) || reportedSpeech.test(text) || conditional.test(text) && !uncertainty.test(text) || text.endsWith('?')) continue;
    const bounded = /(?:[!;]|(?<!\.)\.)$/.test(text);
    if (malayHistoricalQualifier.test(text) && assertions.at(-1)?.kind === 'malay-report') {
      assertions.pop();
      continue;
    }
    if (!followsAttribution && directMalayReport(text)) {
      if (assertions.at(-1)?.kind === 'malay-report' && assertions.at(-1).bounded) continue;
      remember('malay-report', {
        level: 'urgent', explicit: true, bounded,
        start: clause.start + original.length - original.trimStart().length,
        end: clause.start + original.trimEnd().length,
      });
      continue;
    }
    if (previousImpact && !clause.transition && adjacentDoorDamage.test(text)) {
      remember('door-impact', { ...previousImpact, end: clause.end, bounded });
      continue;
    }
    const clearCue = findCue(text);
    const bodyImpactCue = clearCue && forceAgainstDoor.test(clearCue[0]);
    const possibleCue = unspecifiedThreat.exec(text) ?? unsafeStatement.exec(text) ?? qualifiedDanger.exec(text);
    const cue = clearCue ?? possibleCue;
    const beforeCue = cue ? text.slice(0, cue.index) : '';
    if (cue && (denial.test(beforeCue) || negativeSubject.test(beforeCue) || safeAnswer.test(text))) {
      const denied = text.slice(cue.index);
      for (const match of denied.matchAll(new RegExp(dangerNow.source, 'gi'))) {
        forget(dangerKind(match[0]), dangerReferent(match));
      }
      if (unsafeStatement.test(denied)) forget('caller-unsafe');
      if (unspecifiedThreat.test(denied)) forget('threat');
      if (bodyImpactCue) forget('door-impact', dangerReferent(clearCue));
      continue;
    }
    if (historic.test(text) || pastLink.test(beforeCue)) continue;
    if (cue && (clearCue || presentLink.test(beforeCue) ||
        presentFeeling.test(cue[0]) || uncertainty.test(text) ||
        qualifiedDanger.test(cue[0]) && !unsafeStatement.test(cue[0]))) {
      const grounded = {
        level: !clearCue || uncertainty.test(text) ? 'unclear' : 'urgent',
        start: clause.start + original.length - original.trimStart().length,
        end: clause.start + original.trimEnd().length,
        bounded,
        referent: dangerReferent(cue),
        explicit: presentLink.test(beforeCue) || independentDanger.test(cue[0]),
      };
      if (bodyImpactCue && !forceEvidence.test(text.slice(clearCue.index))) priorImpact = grounded;
      else remember(dangerKind(cue[0]), grounded);
    }
  }
  return assertions.findLast(assertion => assertion.level === 'urgent') ?? assertions.at(-1) ?? null;
}

export function findImmediateDangerClause(value, attributed) {
  const assertion = dangerAssertion(value, attributed);
  return assertion?.level === 'urgent' && assertion.bounded && assertion.explicit
    ? { start: assertion.start, end: assertion.end }
    : null;
}

function publicTransfer(transfer) {
  if (!transfer) return null;
  const { transferId, status, priority, fallback, source, cutoffPending, activationPending } = transfer;
  return { transferId, status, priority, fallback, source, cutoffPending, activationPending };
}

function asError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function createSpfHandoff(call, {
  noAnswerMs = 20_000,
  urgentNoAnswerMs = 12_000,
  connectionMs = 15_000,
  safetyMs = 10_000,
  urgentIntent,
  urgentNotice,
  onUrgent,
  fallbackMs = call.liveSpeech ? 38_000 : 16_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  now,
} = {}) {
  const answerDeadline = createSpfDeadline({ setTimeout: setTimer, clearTimeout: clearTimer, now });
  let transfer;
  let timer;
  let scenarioPaused = false;
  let pendingSafety;
  let safetyAsked = false;
  let proposedSafetyChecks = 0;
  let lastFragment;
  let callActive = false;
  let closed = false;
  let reachable = true;
  let noticeFinished = false;
  let takeoverStarted = false;
  let terminating = false;
  const noticeId = 'handoff-notice';
  const addressAckId = 'handoff-demo-address-ack:ms';
  const safetyId = 'handoff-safety-question';
  const fallbackId = 'handoff-emergency-fallback';
  const readyRoles = new Set();
  const activeTrackRoles = new Set();
  const playingRoles = new Set();
  const signalled = new Set();
  const peerDiagnosticCounts = new Map();

  function stopTimer() {
    answerDeadline.cancel();
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  }

  function schedule(ms, callback) {
    stopTimer();
    timer = setTimer(() => {
      timer = undefined;
      if (!closed) callback();
    }, ms);
    timer?.unref?.();
  }

  function publish(status, reasonCode, patch = {}, extra = {}) {
    transfer = { ...transfer, ...extra, status };
    call.diagnostic('handoff.transition', { transferId: transfer.transferId, status, priority: transfer.priority, reason: reasonCode });
    call.update({ handoff: { ...transfer }, ...patch });
    call.broadcast('spf-handoff', 'caller', publicTransfer(transfer));
  }

  function fallbackAction(status) {
    return {
      title: 'Get emergency assistance',
      text: EMERGENCY_GUIDANCE.display,
      sources: [SPF_EMERGENCY_SOURCE],
      evidence: transfer.evidence?.length ? transfer.evidence : transfer.evidenceIds.map(eventId => ({ eventId })),
      speechId: fallbackId,
      playbackStatus: status,
      tone: 'red',
    };
  }

  function setFallbackPlayback(status) {
    if (!transfer?.fallback || transfer.fallback.playbackStatus === status) return;
    transfer = { ...transfer, fallback: { ...transfer.fallback, playbackStatus: status } };
    call.update({ handoff: { ...transfer }, nextSteps: [fallbackAction(status)] });
  }

  function finishCall(reason) {
    stopTimer();
    call.end(reason);
  }

  function fail(status, reason, { callerReachable = reachable } = {}) {
    if (!transfer || terminating || terminalStates.has(transfer.status)) return;
    terminating = true;
    const urgent = transfer.priority === 'urgent';
    const fallbackScheduled = urgent && callerReachable;
    const fallbackStatus = fallbackScheduled ? 'pending' : 'unavailable';
    stopTimer();
    call.cancelSpeech('handoff_' + status);
    const snapshot = call.snapshot();
    publish(status, reason, {
      outcome: { status: 'unresolved', label: terminalLabels[status], code: 'handoff_' + status },
      nextSteps: urgent ? [fallbackAction(fallbackStatus)] : [],
    }, {
      terminalReason: reason,
      failure: { label: terminalLabels[status], afterSequence: transcriptBoundary(snapshot) },
      cutoffPending: undefined,
      activationPending: undefined,
      fallback: fallbackScheduled ? { ...EMERGENCY_GUIDANCE, playbackStatus: fallbackStatus } : null,
    });
    if (!fallbackScheduled) return finishCall('handoff_' + status);
    call.diagnostic('handoff.emergency_guidance', { transferId: transfer.transferId, reason });
    const started = call.speak({ id: fallbackId, text: EMERGENCY_GUIDANCE.text, priority: 'urgent' });
    if (started === false) {
      setFallbackPlayback('unavailable');
      return finishCall('handoff_' + status);
    }
    schedule(fallbackMs, () => {
      setFallbackPlayback('unavailable');
      finishCall('handoff_' + status);
    });
  }

  function waitForAnswer() {
    stopTimer();
    answerDeadline.start(transfer.priority === 'urgent' ? urgentNoAnswerMs : noAnswerMs,
      () => fail('missed', 'operator_no_answer'));
  }

  function maybeStartTakeover() {
    if (closed || terminating || takeoverStarted || transfer?.status !== 'connecting' || readyRoles.size !== 2 || !noticeFinished) return;
    takeoverStarted = true;
    call.cancelSpeech('human_takeover');
    call.diagnostic('handoff.transport_ready', { transferId: transfer.transferId });
    const providerClose = call.closeProvider('human_takeover');
    function requestCallerCutoff() {
      if (closed || terminating || transfer.status !== 'connecting') return;
      call.diagnostic('handoff.provider_released', { transferId: transfer.transferId });
      transfer = { ...transfer, cutoffPending: true };
      call.update({ handoff: { ...transfer } });
    }
    if (typeof providerClose?.then === 'function') {
      providerClose.then(requestCallerCutoff, () => fail('failed', 'provider_close_failed'));
    } else {
      requestCallerCutoff();
    }
  }

  function confirmCallerCutoff() {
    if (!transfer.simulated) call.cutoffReplay?.();
    call.diagnostic('handoff.caller_cutoff_confirmed', { transferId: transfer.transferId });
    transfer = { ...transfer, cutoffPending: undefined, activationPending: true };
    call.update({ handoff: { ...transfer } });
  }

  function confirmConnection() {
    stopTimer();
    call.diagnostic('handoff.audio_connected', { transferId: transfer.transferId });
    const snapshot = call.snapshot();
    const { serverTime, startedAt } = snapshot;
    publish('connected', 'two_way_audio', {
      outcome: { status: 'transferred', label: 'Operator connected', code: 'handoff_connected' },
    }, {
      activationPending: undefined,
      connectedOffsetMs: Math.max(0, (serverTime ?? 0) - (startedAt ?? 0)),
      ...(transfer.simulated && { connectedAfterSequence: transcriptBoundary(snapshot) }),
    });
  }

  function request({ priority, reason, evidenceIds = [], evidence = [], dangerConfirmed }) {
    if (closed || !callActive || !['urgent', 'ordinary'].includes(priority)) return false;
    if (pendingSafety && priority !== 'urgent') return false;
    if (transfer && (terminalStates.has(transfer.status) || transfer.status === 'connected' || transfer.priority === 'urgent' || priority !== 'urgent')) return false;

    const upgrading = Boolean(transfer);
    if (!upgrading) {
      transfer = { transferId: randomUUID() };
      call.cancelSpeech(priority === 'urgent' ? 'urgent_handoff' : 'ordinary_handoff');
    }
    pendingSafety = null;
    const snapshot = call.snapshot();
    const fragments = snapshot.transcript ?? [];
    const supportedIds = [...new Set(evidenceIds)].filter(id => fragments.some(fragment => fragment.eventId === id && fragment.speaker === 'caller'));
    const supportedEvidence = evidence.filter(({ eventId }) => supportedIds.includes(eventId));
    const requestedAfterSequence = transfer.requestedAfterSequence ?? transcriptBoundary(snapshot);
    publish(transfer.status ?? 'waiting', upgrading ? 'urgent_override' : 'requested', {
      ...(priority === 'urgent' && urgentIntent && {
        intent: urgentIntent({ priority, evidence: supportedEvidence, evidenceIds: supportedIds }, fragments),
      }),
      urgency: priority === 'urgent' ? 'urgent' : 'routine',
      nextSteps: [],
      outcome: { status: 'handoff', label: priority === 'urgent' ? 'Urgent human handoff requested' : 'Human assistance requested', code: 'handoff_requested' },
    }, {
      noticePlayback: transfer.noticePlayback ?? 'pending',
      priority, reason, evidenceIds: supportedIds, evidence: supportedEvidence, dangerConfirmed,
      requestedAfterSequence, source: priority === 'urgent' ? SPF_EMERGENCY_SOURCE : null,
    });
    if (priority === 'urgent') onUrgent?.();
    const report = supportedEvidence.map(({ eventId, start, end }) =>
      fragments.find(fragment => fragment.eventId === eventId)?.text.slice(start, end)).join('');
    const malay = priority === 'urgent' && directMalayReport(normalise(report));
    const notice = priority === 'urgent' && urgentNotice?.({ malay }) || HANDOFF_NOTICE;
    if (!upgrading && call.speak({
      id: noticeId, text: notice, priority: 'urgent', deferDuringCallerTurn: notice !== HANDOFF_NOTICE,
      ...(malay && notice !== HANDOFF_NOTICE && { language: 'ms' }),
    }) === false) {
      setNoticePlayback('unavailable');
    }
    if (transfer.status === 'waiting') waitForAnswer();
    return true;
  }

  function escalate(ids, reason, evidence = [], dangerConfirmed = false) {
    return request({
      priority: 'urgent', reason: reason ?? 'Caller disclosed credible immediate danger',
      evidenceIds: ids, evidence, dangerConfirmed,
    });
  }

  function setNoticePlayback(status) {
    if (!transfer || transfer.noticePlayback === status) return;
    transfer = { ...transfer, noticePlayback: status };
    call.update({ handoff: { ...transfer } });
  }

  function finishAddressAcknowledgement(status) {
    if (transfer?.addressAcknowledgement !== 'pending') return;
    transfer = { ...transfer, addressAcknowledgement: status };
    answerDeadline.setPaused(scenarioPaused);
    call.update({ handoff: { ...transfer } });
  }

  function acknowledgeDemoAddress() {
    if (call.snapshot().scenario?.id !== 'neighbour-turns-urgent' || transfer?.priority !== 'urgent' ||
        transfer.status !== 'waiting' || transfer.noticePlayback !== 'played' || transfer.addressAcknowledgement) return;
    transfer = { ...transfer, confirmedDemoAddress: true, addressAcknowledgement: 'pending' };
    answerDeadline.setPaused(true);
    call.update({ handoff: { ...transfer } });
    if (call.speak({ id: addressAckId, text: 'Baik, saya dah catat alamatnya.', language: 'ms',
      priority: 'urgent', deferDuringCallerTurn: true }) === false) finishAddressAcknowledgement('unavailable');
  }

  function safetyReplyIsFresh(fragment) {
    if (!pendingSafety.completed) return false;
    const { browserTimeMs, offsetMs, priorIds } = pendingSafety.completed;
    if ((fragment.evidenceIds ?? [fragment.eventId]).some(id => priorIds.has(id))) return false;
    if (browserTimeMs !== undefined || fragment.micOnsetMs !== undefined) return fragment.micOnsetMs > browserTimeMs;
    return offsetMs === undefined || (fragment.speechStartMs ?? fragment.offsetMs) >= offsetMs;
  }

  function expireSafety() {
    pendingSafety = null;
    call.diagnostic('handoff.safety_answer', { reason: 'danger_unconfirmed' });
  }

  function checkSafety(ids, { confirmedOnly = false } = {}) {
    if (!confirmedOnly && safetyAsked) return escalate(ids, 'Plausible immediate danger remains after one safety check');
    if (!confirmedOnly) safetyAsked = true;
    const id = confirmedOnly ? safetyId + ':luna-' + ++proposedSafetyChecks : safetyId;
    pendingSafety = { id, ids, confirmedOnly };
    call.cancelSpeech('safety_check');
    call.update({ urgency: 'uncertain', nextSteps: [], outcome: null });
    call.diagnostic('handoff.safety_question', { reason: 'ambiguous_danger' });
    call.speak({ id, text: SAFETY_QUESTION, priority: 'urgent' });
    schedule(safetyMs * 2, confirmedOnly ? expireSafety :
      () => escalate(ids, 'Plausible immediate danger remains after one safety check'));
    return true;
  }

  function onFragment(fragment) {
    if (!callActive || fragment.speaker !== 'caller' || !fragment.text?.trim() || transfer?.priority === 'urgent' || terminalStates.has(transfer?.status) || transfer?.status === 'connected') return;
    const outsideQuotes = omitQuotedSpeech(fragment.text, { preserveSentenceBoundary: true });
    const text = normalise(outsideQuotes);
    const prior = lastFragment;
    if (!prior || fragment.offsetMs >= prior.offsetMs) {
      lastFragment = { ...fragment, followsAttribution: unfinishedAttribution(prior) };
    }
    const nearby = !fragment.completeExcerpt && prior && fragment.offsetMs >= prior.offsetMs && fragment.offsetMs - prior.offsetMs <= 2_500;
    const combined = nearby ? prior.text + ' ' + fragment.text : fragment.text;
    const joined = nearby ? normalise(omitQuotedSpeech(combined, { preserveSentenceBoundary: true })) : text;
    const ownAssertion = dangerAssertion(fragment.text, unfinishedAttribution(prior));
    const ownDanger = (nearby && !dangerAssertion(prior.text) ? dangerAssertion(combined) : ownAssertion)?.level;
    const joinedDanger = ownDanger && nearby && !ownAssertion ? ownDanger : null;
    const currentIds = fragment.evidenceIds ?? [fragment.eventId];
    const joinedIds = [...(prior?.evidenceIds ?? [prior?.eventId]), ...currentIds];
    const ids = joinedDanger ? joinedIds : currentIds;
    if (ownDanger === 'urgent' || joinedDanger === 'urgent') {
      const evidence = ownAssertion && fragment.evidenceFor?.(ownAssertion.start, ownAssertion.end);
      return escalate(ids, undefined, evidence, true);
    }
    if (pendingSafety) {
      const evidence = [...pendingSafety.ids, ...currentIds];
      const fresh = safetyReplyIsFresh(fragment);
      const latestReply = outsideQuotes.split(/\b(?:but|however)\b/i).at(-1);
      const safelyAnswered = !ownDanger && callerClauses(latestReply).find(clause => {
        const assertion = normalise(clause.text);
        return !clause.question && (safeAnswer.test(assertion) || noCurrentDanger.test(assertion)) &&
          !historic.test(assertion) && !uncertainty.test(assertion) && !nonLiteral.test(assertion);
      });
      const validReply = fresh && !historic.test(text) && !nonLiteral.test(text);
      const confirmedDanger = validReply && yesAnswer.test(text);
      if (validReply && (confirmedDanger || !pendingSafety.confirmedOnly && !safelyAnswered &&
          (ownDanger === 'unclear' || joinedDanger === 'unclear' || uncertainty.test(text)))) {
        return escalate(evidence, confirmedDanger ? 'Caller confirmed present danger'
          : 'Plausible immediate danger remains after one safety check', [], confirmedDanger);
      }
      if (fresh && safelyAnswered) {
        pendingSafety = null;
        stopTimer();
        call.update({ urgency: 'routine' });
        call.diagnostic('handoff.safety_answer', { reason: 'caller_reported_safe' });
        const offset = outsideQuotes.length - latestReply.length + safelyAnswered.start;
        const literal = fragment.text.slice(offset, offset + safelyAnswered.text.length);
        return { safetyAnswer: { start: offset + literal.search(/\S/), text: literal.trim() } };
      }
      return;
    }
    if ((ownDanger === 'unclear' || joinedDanger === 'unclear') && !transfer) {
      checkSafety(ids);
      if (pendingSafety && ownAssertion?.start !== undefined) return {
        safetyConcern: { start: ownAssertion.start, text: fragment.text.slice(ownAssertion.start, ownAssertion.end).trimEnd() },
      };
      return;
    }
    if (ownDanger === 'unclear' || joinedDanger === 'unclear') return escalate(ids, 'Plausible immediate danger disclosed during handoff');
    if (asksForOperator(joined)) {
      request({ priority: 'ordinary', reason: 'Caller asked to speak with a person', evidenceIds: nearby && !asksForOperator(text) ? joinedIds : ids });
    }
  }

  function onEvent(event) {
    if (closed) return;
    if (event.type === 'call') {
      if (event.state === 'ready' || event.state === 'active') {
        callActive = event.state === 'active';
      } else if (event.state === 'review' || event.state === 'reset') {
        callActive = false;
        if (event.state === 'review' && transfer && !terminalStates.has(transfer.status)) {
          const connected = transfer.status === 'connected';
          const completedHandoff = connected && event.reason === 'hangup';
          const needsFallback = transfer.priority === 'urgent' && !connected;
          publish(completedHandoff ? 'completed' : 'disconnected', event.reason ?? 'call_ended', {
            ...(needsFallback && { nextSteps: [fallbackAction('unavailable')] }),
            outcome: completedHandoff
              ? { status: 'transferred', label: 'Call ended after handoff', code: 'handoff_completed' }
              : { status: 'unresolved', label: 'Call disconnected', code: 'handoff_disconnected' },
          }, {
            terminalReason: event.reason,
            ...(!completedHandoff && { failure: {
              label: 'Call disconnected', afterSequence: transcriptBoundary(call.snapshot()),
            } }),
            cutoffPending: undefined,
            activationPending: undefined,
          });
        } else if (['pending', 'playing'].includes(transfer?.fallback?.playbackStatus)) {
          setFallbackPlayback('unavailable');
        }
        stopTimer();
        if (event.state === 'reset') closed = true;
      }
    } else if (event.type === 'fragment') {
      return onFragment(event);
    } else if (event.type === 'media') {
      reachable = !callerUnavailable.has(event.state);
      if (!reachable && transfer?.fallback && ['pending', 'playing'].includes(transfer.fallback.playbackStatus)) {
        setFallbackPlayback('unavailable');
        finishCall('handoff_' + transfer.status);
      } else if (!reachable) {
        fail('disconnected', 'caller_disconnected', { callerReachable: false });
      }
    } else if (event.type === 'playback') {
      const status = { started: 'playing', completed: 'played', interrupted: 'unavailable', stalled: 'unavailable' }[event.state];
      if (event.id === noticeId && status) {
        setNoticePlayback(status);
        if (event.state !== 'started') {
          noticeFinished = true;
          queueMicrotask(maybeStartTakeover);
        }
      } else if (event.id === addressAckId && status && transfer?.addressAcknowledgement === 'pending') {
        if (event.state !== 'started') finishAddressAcknowledgement(status);
      } else if (pendingSafety && event.id === pendingSafety.id && status && event.state !== 'started') {
        if (event.state === 'completed') pendingSafety.completed = {
          ...event, priorIds: new Set((call.snapshot().transcript ?? []).map(fragment => fragment.eventId)),
        };
        schedule(safetyMs, pendingSafety.confirmedOnly ? expireSafety :
          () => escalate(pendingSafety.ids, 'Plausible immediate danger remains after one safety check'));
      } else if (event.id === fallbackId && transfer?.fallback && status &&
        ['pending', 'playing'].includes(transfer.fallback.playbackStatus)) {
        setFallbackPlayback(status);
        if (event.state !== 'started') queueMicrotask(() => {
          if (!closed) finishCall('handoff_' + transfer.status);
        });
      }
    }
  }

  function onRequest({ route, role, method, body = {} }) {
    if (!['handoff/answer', 'handoff/signal', 'handoff/media', 'handoff/diagnostic'].includes(route)) return;
    if (method !== 'POST') throw asError(405, 'Handoff commands require POST.');
    if (route === 'handoff/answer' && role !== 'operator') throw asError(403, 'Operator authorization required.');
    if (!['operator', 'caller'].includes(role)) throw asError(403, 'Call authorization required.');
    if (closed || !callActive || !transfer || body.transferId !== transfer.transferId) throw asError(409, 'This handoff is no longer available.');

    if (route === 'handoff/diagnostic') {
      if (!peerSteps.has(body.step)) throw asError(400, 'Invalid handoff diagnostic.');
      const count = peerDiagnosticCounts.get(role) ?? 0;
      if (count < maxPeerDiagnostics) {
        peerDiagnosticCounts.set(role, count + 1);
        call.diagnostic('handoff.peer.' + body.step, { ...body, transferId: transfer.transferId, role },
          body.step.endsWith('_failed') ? 'warn' : 'info');
      }
      return { ok: true };
    }

    if (route === 'handoff/answer') {
      if (transfer.status !== 'waiting') throw asError(409, 'This handoff has already been answered or closed.');
      const simulated = body.simulated === true;
      if (simulated && (call.snapshot().scenario?.id !== 'neighbour-turns-urgent' || transfer.priority !== 'urgent')) {
        throw asError(409, 'A simulated operator is unavailable for this call.');
      }
      publish('connecting', 'operator_answered', {}, simulated ? { simulated } : {});
      schedule(connectionMs, () => {
        for (const peerRole of ['caller', 'operator']) {
          call.diagnostic('handoff.connection_timeout', {
            transferId: transfer.transferId, role: peerRole, descriptionSent: signalled.has(peerRole),
            transportReady: readyRoles.has(peerRole), tracksInstalled: activeTrackRoles.has(peerRole),
            providerCutoffStarted: takeoverStarted, durationMs: connectionMs,
          }, 'warn');
        }
        fail('failed', 'audio_connection_timeout');
      });
      if (transfer.addressAcknowledgement === 'pending') {
        call.cancelSpeech('operator_answered', addressAckId);
        finishAddressAcknowledgement('unavailable');
      }
      return { ok: true };
    }

    if (route === 'handoff/signal') {
      const { description } = body;
      const expected = role === 'operator' ? 'offer' : 'answer';
      if (description?.type !== expected || typeof description.sdp !== 'string' || description.sdp.length > 48_000 || !description.sdp.startsWith('v=0')) {
        throw asError(400, 'Invalid handoff session description.');
      }
      if (transfer.status !== 'connecting') throw asError(409, 'Handoff audio negotiation has ended.');
      if (signalled.has(role)) return { ok: true };
      if (role === 'caller' && !signalled.has('operator')) throw asError(409, 'Handoff audio offer is pending.');
      signalled.add(role);
      call.diagnostic('handoff.signal_forwarded', { transferId: transfer.transferId, role, descriptionType: expected });
      call.broadcast('spf-handoff-signal', role === 'operator' ? 'caller' : 'operator', {
        transferId: transfer.transferId,
        description: { type: expected, sdp: description.sdp },
      });
      return { ok: true };
    }

    if (terminalStates.has(transfer.status)) throw asError(409, 'This handoff has ended.');
    if (body.state === 'playback_unmuted') {
      if (transfer.status !== 'connected' || !activeTrackRoles.has(role)) throw asError(409, 'Handoff audio has not connected.');
      if (playingRoles.has(role)) return { ok: true };
      playingRoles.add(role);
      call.diagnostic('handoff.playback_unmuted', { transferId: transfer.transferId, role });
    } else if (body.state === 'caller_cutoff') {
      if (role !== 'caller') throw asError(403, 'Caller authorization required.');
      if (transfer.status === 'connected' || transfer.activationPending) return { ok: true };
      if (transfer.status !== 'connecting' || !transfer.cutoffPending) throw asError(409, 'Caller takeover is not ready.');
      confirmCallerCutoff();
    } else if (body.state === 'tracks_active') {
      if (activeTrackRoles.has(role)) return { ok: true };
      if (transfer.status !== 'connecting' || !transfer.activationPending) throw asError(409, 'Handoff microphone activation is not ready.');
      activeTrackRoles.add(role);
      call.diagnostic('handoff.browser_tracks_active', { transferId: transfer.transferId, role });
      if (activeTrackRoles.size === 2) confirmConnection();
    } else if (body.state === 'disconnected') {
      if (transfer.status === 'waiting' && role !== 'caller') throw asError(409, 'Awaiting an operator answer.');
      fail('disconnected', role + '_disconnected', { callerReachable: role === 'operator' && reachable });
    } else if (body.state === 'failed') {
      if (transfer.status === 'connected' && activeTrackRoles.has(role)) {
        fail('disconnected', role + '_disconnected', { callerReachable: role === 'operator' && reachable });
      } else {
        if (transfer.status !== 'connecting') throw asError(409, 'Handoff audio is no longer connecting.');
        fail('failed', role + '_media_failed');
      }
    } else if (body.state === 'connected') {
      if (transfer.status !== 'connecting' || signalled.size !== 2) throw asError(409, 'Handoff audio is no longer connecting.');
      if (readyRoles.has(role)) return { ok: true };
      readyRoles.add(role);
      call.diagnostic('handoff.browser_audio_ready', { transferId: transfer.transferId, role });
      maybeStartTakeover();
    } else {
      throw asError(400, 'Invalid handoff media state.');
    }
    return { ok: true };
  }

  function handoffProposalEvidence(text, quote, priority) {
    if (typeof quote !== 'string' || !quote.trim()) return;
    const literal = quote.trim();
    const assertions = callerAssertions(text, { omitReportedClaims: true });
    const start = assertions.indexOf(literal);
    const end = start + literal.length;
    if (start < 0) return;
    if (priority === 'ordinary') {
      if (callerClauses(assertions).some(clause => normalise(clause.text) === normalise(literal) &&
          alternativeOperatorRequest.test(normalise(literal)))) return { start, end };
      return;
    }
    if (lastFragment?.text === text && lastFragment.followsAttribution) return;
    const current = dangerAssertion(text, false, corroboratedDangerCue);
    const cited = dangerAssertion(literal, false, corroboratedDangerCue);
    if (current?.level !== 'urgent' || cited?.level !== 'urgent' || start < current.start || end > current.end) return;
    const safetyCorrection = callerClauses(assertions.slice(current.end)).some(clause => {
      const statement = normalise(clause.text);
      return !clause.question && (safeAnswer.test(statement) || noCurrentDanger.test(statement));
    });
    if (!safetyCorrection) return { start, end };
  }

  return {
    onEvent,
    onRequest,
    setPlaybackPaused(paused) {
      scenarioPaused = paused;
      answerDeadline.setPaused(paused || transfer?.addressAcknowledgement === 'pending');
    },
    request,
    acknowledgeDemoAddress,
    handoffProposalEvidence,
    canCheckSafety: () => callActive && !closed && !transfer && !pendingSafety,
    checkUnconfirmedSafety: ids => callActive && !closed && !transfer && !pendingSafety &&
      checkSafety(ids, { confirmedOnly: true }),
    findImmediateDangerClause: text => findImmediateDangerClause(text, unfinishedAttribution(lastFragment)),
    requestImmediateDanger(evidence) {
      return request({
        priority: 'urgent', reason: 'Caller disclosed credible immediate danger',
        evidenceIds: evidence.map(({ eventId }) => eventId), evidence, dangerConfirmed: true,
      });
    },
    ownsConversation: () => Boolean(transfer || pendingSafety),
    hasUrgency: () => transfer?.priority === 'urgent' || Boolean(pendingSafety),
    close() {
      closed = true;
      stopTimer();
    },
  };
}

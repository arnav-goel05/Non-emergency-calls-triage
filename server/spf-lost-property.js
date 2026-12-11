import {
  findMrtLines, findMrtOperators, getMrtLine, getMrtOperator,
  LOST_PROPERTY_CHANNELS, MRT_OPERATOR_POLICY,
} from './spf-mrt-directory.js';
import { callerAssertionEvidence } from './spf-caller-text.js';

export const LOST_PROPERTY_RULE_VERSION = 'spf-mrt-lost-property-v1';
export const LOST_PROPERTY_FIELDS = Object.freeze({
  intent: 'intent',
  item: 'lostItem',
  line: 'mrtLine',
  operator: 'mrtOperator',
  routeUncertainty: 'mrtRouteUncertainty',
  routeUnable: 'mrtRouteUnable',
  theft: 'theftConcern',
});

const TRANSPORT = /\b(?:mrt|train|rail|station|platform|line)\b/i;
const LOSS = /\b(?:lost|left|misplaced|forgot|missing|stolen|theft|took|taken|pickpocket(?:ed)?)\b/i;
const CORRECTION = /\b(?:actually|sorry|correction|i mean|rather|instead|wait)\b/i;
const UNCERTAIN = /\b(?:maybe|might|could|perhaps|i guess|i think|(?:not|aren't|wasn't|am not)\s+sure|(?:don't|do not)\s+(?:know|remember)|can't\s+remember|possibly|probably|either)\b/i;
const THEFT = /\b(?:stol(?:e|en)|theft|pickpocket(?:ed)?|snatched|(?:someone|somebody|(?:a|the)\s+person|they)\s+took|(?:was|got|been)\s+taken)\b/i;
const THEFT_DENIED = /\b(?:no (?:suspected )?theft|(?:i|we) (?:didn't|did not|don't|do not) (?:have (?:any )?reason to )?(?:think|suspect|believe)|no (?:reason|sign|evidence) (?:of|to (?:think|suspect|believe))|(?:wasn't|was not|not|never|didn't get|did not get) (?:stolen|theft|taken|pickpocketed)|(?:nobody|no one) (?:took|stole|snatched))\b/i;
const SIMPLY_MISPLACED = /\b(?:i|we) (?:have )?(?:just|only|simply) (?:left|lost|forgot|misplaced) (?:it|the |my |our )\b/i;
const META_THEFT = /\b(?:(?:didn't|did not|never|don't|do not)\s+(?:say|claim|suggest|mean|tell)|(?:asked|wondered)\s+(?:me\s+)?(?:if|whether)|(?:if|hypothetically|for example|in the story|in a movie|quoted|quoting))\b/i;
const SCOPED_THEFT = /\b(?:(?:stole|snatched|took) (?:it|this|my|our|the)\b|(?:it|this|my|our|the) [^.!?;]*\b(?:stolen|snatched|pickpocketed|taken)\b|(?:i|we) (?:was|were|got) pickpocketed|(?:i|we) (?:think|suspect|believe)[^.!?;]*\btheft)\b/i;
const OTHER_TRAVELLER = /\b(?:(?:my|your|his|her|their)\s+(?:friend|family|partner|colleague|brother|sister|wife|husband|parent|mother|father|son|daughter|child|neighbou?r|coworker)|he|she|they|someone|somebody|another passenger)\s+(?:was|were|took|got|rode|used|said|thought)\b/i;
const NEITHER_ANSWER = /\b(?:no idea|can't tell|can't say|cannot tell|cannot say|hard to say|not sure|don't know|do not know)\b/i;
const ROUTE_UNKNOWN_REPLY = /^(?:no[, ]+)?(?:(?:i|we)(?:'m|'re| am| are)? (?:still )?)?(?:not sure|unsure|(?:really )?(?:don't|do not) (?:know|remember)|(?:can't|cannot) (?:tell|say|remember)|no idea)(?:\s+(?:(?:which|what) (?:mrt line|line|operator|company|one)\b[^.!?]*|between (?:those|the two) lines))?[.!\s]*$/i;

function normalized(value) {
  return value.trim().toLowerCase().replace(/[’]/g, "'").replace(/[\s-]+/g, ' ');
}

function clauseBefore(text, position) {
  return text.slice(0, position).split(/[,.;!?\n]|\b(?:but|instead)\b/i).at(-1);
}

function negatedMention(text, mention) {
  const before = clauseBefore(text, mention.start);
  const after = text.slice(mention.end).split(/[,.;!?\n]|\b(?:but|instead)\b/i)[0];
  return /\b(?:not|wasn't|isn't|weren't|was not|is not|weren't on|rather than)\s+(?:on\s+)?(?:the\s+)?$/i.test(before) ||
    /^\s+(?:wasn't|was not|isn't|is not)\s+(?:the\s+)?(?:line|operator)/i.test(after);
}

function otherTravellerMention(text, position) {
  const before = text.slice(0, position).split(/[.;!?\n]/).at(-1);
  const speakerClause = before.split(/\b(?:but|whereas|while|and)\s+(?=i\b|we\b)/i).at(-1);
  return OTHER_TRAVELLER.test(speakerClause);
}

function mentionMatches(value, mention, discover) {
  return value === normalized(mention.id) || value === normalized(mention.label) ||
    discover(value).some(({ id }) => id === mention.id);
}

function directoryMentions(text, discover) {
  const candidates = discover(text)
    .filter((mention) => !negatedMention(text, mention) && !otherTravellerMention(text, mention.start));
  const firstCurrent = candidates.findLastIndex((mention, index) => {
    if (index === 0) return false;
    const transition = text.slice(candidates[index - 1].end, mention.start);
    return CORRECTION.test(transition) && !UNCERTAIN.test(transition) && !/\bor\b/i.test(transition);
  });
  return candidates.slice(Math.max(0, firstCurrent));
}

function competingLines(text) {
  return [...new Set(directoryMentions(text, findMrtLines).map(({ id }) => id))];
}

function validateDirectoryFact({ text, context, value }, discover) {
  const supplied = discover(text);
  if (!supplied.length) return null;
  const candidates = directoryMentions(context, discover);
  const last = candidates.at(-1);
  if (!last || !mentionMatches(normalized(value), last, discover) ||
      !supplied.some((mention) => mention.id === last.id && !negatedMention(text, mention))) return null;
  if (new Set(candidates.map(({ id }) => id)).size > 1) return null;
  return {
    value: last.id,
    uncertain: UNCERTAIN.test(clauseBefore(context, last.start)) ||
      NEITHER_ANSWER.test(context.slice(last.end)) ||
      /^[^.!?\n]*\?/.test(context.slice(last.end)),
  };
}

function latestTheftAssertion(text) {
  const sentences = text.match(/[^.!?;\n]+[.!?;\n]?/g) ?? [];
  const clauses = sentences.filter(sentence => !sentence.endsWith('?')).flatMap(sentence =>
    sentence.split(/\b(?:but|however|actually|instead)\b/i));
  for (const clause of clauses.reverse()) {
    const statement = normalized(clause);
    if (NEITHER_ANSWER.test(statement)) return { value: 'unknown', uncertain: true };
    if (META_THEFT.test(statement)) continue;
    if (THEFT.test(statement)) {
      if (THEFT_DENIED.test(statement)) return { value: 'no' };
      if (SCOPED_THEFT.test(statement)) {
        const directConcern = /\b(?:think|suspect|believe|saw|seen)\b/i.test(statement);
        return { value: 'yes', uncertain: UNCERTAIN.test(statement) && !directConcern };
      }
    } else if (SIMPLY_MISPLACED.test(statement)) {
      return { value: 'no' };
    }
  }
  return null;
}

function validateProposal({ field, value, text, context, contextRanges }, questionRoute) {
  if (typeof value !== 'string' || !value.trim() || value.length > 180) return null;
  const assertions = callerAssertionEvidence({ text, context, contextRanges });
  const exact = assertions.exact.replace(/[’]/g, "'");
  const conversation = assertions.conversation.replace(/[’]/g, "'");
  const clean = normalized(value);
  switch (field) {
    case LOST_PROPERTY_FIELDS.intent:
      return clean === 'mrt lost property' && TRANSPORT.test(exact) && LOSS.test(exact)
        ? { value: 'mrt-lost-property' }
        : null;
    case LOST_PROPERTY_FIELDS.line:
      return validateDirectoryFact({ text: exact, context: conversation, value }, findMrtLines);
    case LOST_PROPERTY_FIELDS.operator:
      return validateDirectoryFact({ text: exact, context: conversation, value }, findMrtOperators);
    case LOST_PROPERTY_FIELDS.routeUncertainty: {
      const candidates = competingLines(exact);
      if (candidates.length > 1) return { value: candidates.join('|'), uncertain: true };
      const [line] = directoryMentions(exact, findMrtLines).slice(-1);
      const [operator] = directoryMentions(exact, findMrtOperators).slice(-1);
      const definite = [
        line && validateDirectoryFact({ text: exact, context: conversation, value: line.id }, findMrtLines),
        operator && validateDirectoryFact({ text: exact, context: conversation, value: operator.id }, findMrtOperators),
      ].some(candidate => candidate && !candidate.uncertain);
      return definite ? { value: 'resolved' } : null;
    }
    case LOST_PROPERTY_FIELDS.routeUnable:
      return questionRoute === 'clarify-operator' &&
        (ROUTE_UNKNOWN_REPLY.test(exact.trim()) || competingLines(exact).length > 1)
        ? { value: 'unknown', uncertain: true } : null;
    case LOST_PROPERTY_FIELDS.item:
      return normalized(exact) === clean && !/\n/.test(exact)
        ? { value: exact.trim(), uncertain: UNCERTAIN.test(conversation), affectsRouting: false }
        : null;
    case LOST_PROPERTY_FIELDS.theft: {
      // A short reply only has meaning when the application asked this question.
      if (questionRoute === 'clarify-theft' && (
        (clean === 'no' && /^(?:no|nope|i (?:don't|do not) think so)[.!\s]*$/i.test(conversation)) ||
        (clean === 'yes' && /^(?:yes|yeah|i think so)[.!\s]*$/i.test(conversation))
      )) return { value: clean };
      if (clean === 'unknown' && questionRoute !== 'clarify-theft') return null;
      const asserted = latestTheftAssertion(conversation);
      return asserted?.value === clean && latestTheftAssertion(exact)?.value === clean ? asserted : null;
    }
    default:
      return null;
  }
}

export function applyLostPropertyProposal(ledger, proposal, { questionRoute } = {}) {
  const evidence = proposal?.evidence ?? ledger.findEvidence(proposal?.quote, { streamId: proposal?.streamId });
  return ledger.propose({ ...proposal, evidence }, (input) => validateProposal(input, questionRoute));
}

export function evaluateLostProperty(ledgerOrSnapshot) {
  const { fields, revision, routingRevision } = typeof ledgerOrSnapshot.snapshot === 'function'
    ? ledgerOrSnapshot.snapshot()
    : ledgerOrSnapshot;
  const { intent, theftConcern, mrtLine, mrtOperator, mrtRouteUncertainty, mrtRouteUnable } = fields;
  if (intent?.value !== 'mrt-lost-property' || intent.status !== 'confirmed') return null;

  const evidenceOf = (...facts) => facts.flatMap((fact) => fact?.evidence ?? []);
  const result = (kind, route, text, evidence, sources = []) => ({
    kind, route, text, evidence, sources, version: LOST_PROPERTY_RULE_VERSION,
    id: `lost-property:${routingRevision}:${route}`, revision: routingRevision, evidenceRevision: revision,
    intent: 'mrt-lost-property', urgency: 'routine',
  });
  const guidance = (route, text, evidence, sources) =>
    result('guidance', route, `${text} I haven't contacted anyone or submitted a report.`, evidence, sources);
  const question = (route, text, evidence) => result('question', route, text, evidence);

  if (theftConcern?.status !== 'confirmed' && theftConcern?.value !== 'unknown') {
    return question(
      'clarify-theft', 'Do you have any reason to think someone stole the item?',
      evidenceOf(intent, theftConcern),
    );
  }
  if (theftConcern.status === 'confirmed' && theftConcern.value === 'yes') {
    return guidance(
      'spf-police-report',
      'For suspected theft, you can use the Singapore Police Force’s Lodge Police Report service.',
      evidenceOf(intent, theftConcern),
      [LOST_PROPERTY_CHANNELS['spf-police-report'], LOST_PROPERTY_CHANNELS['spf-lost-property']],
    );
  }
  const line = mrtLine?.status === 'confirmed' ? getMrtLine(mrtLine.value) : null;
  const operator = mrtOperator?.status === 'confirmed' ? getMrtOperator(mrtOperator.value) : null;
  const lineIsNewer = (mrtLine?.revision ?? 0) > (mrtOperator?.revision ?? 0);
  const inconsistent = line && operator && line.operator !== operator.id;
  const latest = lineIsNewer ? mrtLine : mrtOperator;
  const selected = inconsistent && latest?.correction
    ? (lineIsNewer ? line.operator : operator.id)
    : (inconsistent ? null : line?.operator ?? operator?.id);
  if (!selected || latest?.status === 'uncertain' || mrtRouteUncertainty?.status === 'uncertain') {
    const evidence = evidenceOf(intent, theftConcern, mrtLine, mrtOperator, mrtRouteUncertainty, mrtRouteUnable);
    if (mrtRouteUnable) return guidance(
      'rail-lost-property',
      'Ask staff at an MRT station for help identifying the train operator and reporting the missing item. Have the item description, your journey details, and the approximate time you lost it ready.',
      evidence,
      [MRT_OPERATOR_POLICY],
    );
    return question(
      'clarify-operator', 'Which MRT line were you on, or do you know which company operated the train?',
      evidence,
    );
  }
  const channel = LOST_PROPERTY_CHANNELS[selected];
  const usedLine = line?.operator === selected;
  const usedOperator = operator?.id === selected;
  return guidance(
    selected,
    `You can report the missing item through ${channel.label}. Include where and when you last had it and a description of the item.`,
    evidenceOf(intent, theftConcern, usedLine && mrtLine, usedOperator && mrtOperator),
    usedLine ? [channel, MRT_OPERATOR_POLICY] : [channel],
  );
}

const FIELD_LABELS = Object.freeze({
  lostItem: 'Lost item',
  mrtLine: 'MRT line',
  mrtOperator: 'MRT operator',
  mrtRouteUncertainty: 'MRT route',
  mrtRouteUnable: 'Line or operator',
  theftConcern: 'Reason to suspect theft',
});

function displayValue(field, value) {
  if (field === 'mrtLine') return getMrtLine(value)?.label ?? value;
  if (field === 'mrtOperator') return getMrtOperator(value)?.label ?? value;
  if (field === 'mrtRouteUncertainty') return value.split('|').map(id => getMrtLine(id)?.label ?? id).join(' or ');
  if (field === 'mrtRouteUnable') return 'Unsure';
  if (field === 'theftConcern') return { yes: 'Yes', no: 'No', unknown: 'Unsure' }[value] ?? value;
  return value;
}

export function projectLostProperty(ledger, decision = evaluateLostProperty(ledger)) {
  const snapshot = ledger.snapshot();
  const active = evaluateLostProperty(snapshot);
  const details = Object.entries(snapshot.fields)
    .filter(([field, fact]) => Object.hasOwn(FIELD_LABELS, field) &&
      (field !== 'mrtRouteUncertainty' || fact.status === 'uncertain') &&
      (field !== 'mrtRouteUnable' || active?.route === 'rail-lost-property'))
    .map(([field, fact]) => ({
      label: FIELD_LABELS[field],
      value: displayValue(field, fact.value),
      evidence: fact.evidence,
      uncertain: fact.status === 'uncertain',
      superseded: snapshot.changes.filter((change) => change.field === field && change.previous)
        .map(({ previous }) => ({
          value: displayValue(field, previous.value),
          evidence: previous.evidence,
          uncertain: previous.status === 'uncertain',
        })),
    }));
  const nextSteps = decision && decision.id === active?.id ? [{
    title: active.route === 'rail-lost-property' ? 'General rail lost-property guidance'
      : active.kind === 'guidance' ? 'Recommended next step' : 'Clarification needed',
    text: active.text,
    evidence: active.evidence,
    sources: active.sources.map((source) => ({
      ...source, verifiedAt: source.verifiedOn, version: active.version,
    })),
  }] : [];
  return { details, nextSteps };
}

export function createLostPropertyPlayback(ledger, observe = () => {}) {
  const issued = new Map();
  const questions = new Map();
  let outcome = null;

  function record(event, record, reason) {
    observe(event, { guidanceId: record.id, revision: record.revision, ...(reason && { reason }) });
  }

  function relevantQuestion(candidate, current = evaluateLostProperty(ledger)) {
    return candidate?.kind === 'question' && current?.kind === 'question' &&
      candidate.route === current.route && candidate.text === current.text;
  }

  function stillRelevant(decision) {
    const current = evaluateLostProperty(ledger);
    return decision.id === current?.id || relevantQuestion(decision, current);
  }

  function claim(candidate) {
    const current = evaluateLostProperty(ledger);
    if (!candidate || !current || candidate.id !== current.id || candidate.revision !== current.revision) {
      if (candidate) {
        const trusted = issued.get(candidate.id)?.decision;
        if (trusted) record('guidance.suppressed', trusted, 'stale_revision');
        else observe('guidance.suppressed', { revision: current?.revision, reason: 'stale_revision' });
      }
      return null;
    }
    const attempts = current.kind === 'question' ? questions.get(current.route) ?? [] : null;
    const previous = attempts?.at(-1);
    if (attempts ? attempts.length >= 2 || previous && previous.status !== 'interrupted' : issued.has(current.id)) {
      record('guidance.suppressed', current, 'duplicate');
      return null;
    }
    const decision = previous ? { ...current, id: `${current.id}:fallback` } : current;
    const entry = { decision, status: 'scheduled' };
    issued.set(decision.id, entry);
    if (attempts) questions.set(current.route, [...attempts, entry]);
    record('guidance.scheduled', decision);
    return decision;
  }

  function start(id) {
    const entry = issued.get(id);
    if (entry?.status !== 'scheduled') return false;
    if (!stillRelevant(entry.decision)) {
      entry.status = 'superseded';
      record('guidance.suppressed', entry.decision, 'stale_revision');
      return false;
    }
    entry.status = 'playing';
    record('guidance.started', entry.decision);
    return true;
  }

  function finish(id) {
    const entry = issued.get(id);
    if (entry?.status !== 'playing') return false;
    if (!stillRelevant(entry.decision)) {
      entry.status = 'superseded';
      record('guidance.suppressed', entry.decision, 'stale_revision');
      return false;
    }
    entry.status = 'finished';
    record('guidance.finished', entry.decision);
    if (entry.decision.kind === 'guidance') {
      outcome = Object.freeze({
        status: 'guidance-given', decisionId: id, revision: entry.decision.revision,
        route: entry.decision.route, contacted: false, reportSubmitted: false,
      });
    }
    return true;
  }

  function interrupt(id, reason) {
    const entry = issued.get(id);
    if (!entry || !['scheduled', 'playing'].includes(entry.status)) return false;
    entry.status = 'interrupted';
    record('guidance.interrupted', entry.decision, reason);
    return true;
  }

  return {
    claim, start, finish, interrupt, relevantQuestion,
    getOutcome: () => outcome?.decisionId === evaluateLostProperty(ledger)?.id ? outcome : null,
  };
}

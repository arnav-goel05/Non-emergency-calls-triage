import { mandarinAlighting, mandarinClaim, mrtClaimTail, mrtCorrection, qualifiedMandarinTheft } from './spf-mrt-mandarin.js';
import {
  findMrtLines, findMrtOperators, getMrtLine, getMrtOperator,
  LOST_PROPERTY_CHANNELS, MRT_OPERATOR_POLICY,
} from './spf-mrt-directory.js';
import { callerAssertionEvidence, callerClauses } from './spf-caller-text.js';
import { checklistQuestion, projectChecklistFields } from './spf-triage-checklist.js';

export const LOST_PROPERTY_RULE_VERSION = 'spf-mrt-lost-property-v1';
export const LOST_PROPERTY_FIELDS = Object.freeze({
  intent: 'intent',
  item: 'lostItem',
  line: 'mrtLine',
  operator: 'mrtOperator',
  routeUncertainty: 'mrtRouteUncertainty',
  routeUnable: 'mrtRouteUnable',
  theft: 'theftConcern',
  timing: 'mrtLossTiming',
  boarding: 'mrtBoardingStation',
  alighting: 'mrtAlightingStation',
  station: 'mrtStation',
  direction: 'mrtDirection',
});

const TRANSPORT = /\b(?:mrt|train|rail|station|platform|line)\b/i;
const LOSS = /\b(?:lost|left|misplaced|forgot|missing|stolen|theft|took|taken|pickpocket(?:ed)?)\b/i;
const CORRECTION = /\b(?:actually|sorry|correction|i mean|rather|instead|wait|hang on)\b/i;
const UNCERTAIN = /\b(?:maybe|might|could|perhaps|i guess|i think|(?:not|aren't|wasn't|am not)\s+sure|(?:don't|do not)\s+(?:know|remember)|can't\s+remember|possibly|probably|either)\b/i;
const THEFT = /\b(?:stol(?:e|en)|theft|pickpocket(?:ed)?|snatched|(?:someone|somebody|anyone|anybody|(?:a|the)\s+person|they)\s+took|(?:was|got|been)\s+taken)\b/i;
const THEFT_DENIED = /\b(?:no (?:suspected )?theft|(?:i|we) (?:didn't|did not|don't|do not) (?:have (?:any )?reason to )?(?:think|suspect|believe)|no (?:reason|sign|evidence) (?:of|to (?:think|suspect|believe))|(?:wasn't|was not|not|never|didn't get|did not get) (?:stolen|theft|taken|pickpocketed)|(?:nobody|no one) (?:took|stole|snatched))\b/i;
const NO_ONE_TOOK_ITEM = /\b(?:nobody|no one) (?:took|stole|snatched) (?:it\b|(?:my|our)\s+\p{L})/iu;
const HEDGED_DENIAL = /\b(?:assumed?|hoped?|not convinced)\b/i;
const WITNESSED_THEFT = /^(?:i|we) (?:saw|have seen) (?:someone|somebody|(?:a|the) person|them) (?:take|steal|snatch) (?:it|this|my|our|the)\b/i;
const SIMPLY_MISPLACED = /\b(?:i|we) (?:have )?(?:just|only|simply) (?:left|lost|forgot|misplaced) (?:it|the |my |our )\b/i;
const LEFT_ON_SEAT = /^i(?:'m| am) (?:pretty |fairly )?sure i left (?:it|my bag|the bag) on (?:the|my) seat[.!]?$/i;
const META_THEFT = /\b(?:(?:didn't|did not|never|don't|do not)\s+(?:say|claim|suggest|mean|tell)|(?:asked|wondered)\s+(?:me\s+)?(?:if|whether)|(?:if|hypothetically|for example|in the story|in a movie|quoted|quoting))\b/i;
const REPORTED_ASSERTION = /\b(?:said|says|claimed|claims|told (?:me|us)|heard|read)\b/i;
const SCOPED_THEFT = /\b(?:(?:stole|snatched|took) (?:it|this|my|our|the)\b|(?:it|this|my|our|the) [^.!?;]*\b(?:stolen|snatched|pickpocketed|taken)\b|(?:i|we) (?:was|were|got) pickpocketed|(?:i|we) (?:think|suspect|believe)[^.!?;]*\btheft)\b/i;
const OTHER_TRAVELLER = /\b(?:(?:my|your|his|her|their)\s+(?:friend|family|partner|colleague|brother|sister|wife|husband|parent|mother|father|son|daughter|child|neighbou?r|coworker)|he|she|they|someone|somebody|another passenger)\s+(?:was|were|took|got|rode|used|said|thought)\b/i;
const NEITHER_ANSWER = /\b(?:no idea|can't tell|can't say|cannot tell|cannot say|hard to say|not sure|don't know|do not know)\b/i;
const BARE_THEFT_UNCERTAINTY = /^(?:(?:i|we)(?:'m|'re| am| are)?\s+)?(?:(?:really|still)\s+)?(?:not sure|don't know|do not know|no idea|(?:can't|cannot) (?:tell|say)|hard to say)[.!]*$/i;
const ROUTE_UNKNOWN_REPLY = /^(?:no[, ]+)?(?:(?:i|we)(?:'m|'re| am| are)? (?:still )?)?(?:not sure|unsure|(?:really )?(?:don't|do not) (?:know|remember)|(?:can't|cannot) (?:tell|say|remember)|no idea)(?:\s+(?:(?:which|what) (?:mrt line|line|operator|company|one)\b[^,.!?]*|between (?:those|the two) lines))?(?:[, ]+sorry)?[.!\s]*$/i;

const STATION_WORDS = String.raw`[\p{L}][\p{L}\d’' -]*?`;
const STATION_BOUNDARY = String.raw`(?=\s+(?:and|but|then|before|after|about|around|to|for|when|where|towards?|on|not)\b|[,.;!?]|$)`;
const STATION_NAME = `(${STATION_WORDS})${STATION_BOUNDARY}`;
const BOARDING = String.raw`(?:boarded|got on|joined|caught)(?:\s+(?:the|a|an)\s+[^,.;!?]+?\s+)?\s+(?:at|from)\s+`;
const ALIGHTING = String.raw`(?:alighted|got off|exited)(?:\s+(?:the|a|an)\s+[^,.;!?]+?\s+)?\s+at\s+`;
const TRAVELLER = String.raw`(?:I(?: had)?|we)\s+`;
const JOURNEY_CAPTURES = [
  [LOST_PROPERTY_FIELDS.timing, /\b((?:(?:about|around|roughly|approximately)\s+)?(?:\d+|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|half)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine)| an?)?)\s+(?:minutes?|hours?|days?)\s+ago|earlier today|just now|today|yesterday|this (?:morning|afternoon|evening)|last night|(?:about |around |at )?\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/gi],
  [LOST_PROPERTY_FIELDS.boarding, new RegExp(String.raw`\b(?:(?<=\bI )|(?<=\bwe )|(?<=\bI had ))(?:boarded|got on|joined|caught)(?:\s+(?:the|a|an)\s+[^,.;!?]+?\s+)?\s+(?:at|from)\s+` + STATION_NAME + String.raw`|\bboarding station (?:was|is)\s+` + STATION_NAME, 'giu')],
  [LOST_PROPERTY_FIELDS.alighting, new RegExp(
    String.raw`\b${TRAVELLER}(?:${BOARDING}${STATION_WORDS}${STATION_BOUNDARY}\s*,?\s+and\s+(?:then\s+)?)?${ALIGHTING}${STATION_NAME}|\balighting station (?:was|is)\s+${STATION_NAME}`, 'giu',
  )],
  [LOST_PROPERTY_FIELDS.station, /\b(?:at|near|inside)\s+([\p{L}][\p{L}\d’' -]*?\s+(?:MRT(?:\s+station)?|station))\b/giu],
  [LOST_PROPERTY_FIELDS.direction, new RegExp(String.raw`\b(?:headed|heading|going|bound|travelling|traveling)\s+towards?\s+` + STATION_NAME, 'giu')],
];

const ITEM_NAME = String.raw`(?<item>[\p{L}\p{N}][\p{L}\p{N}'’ -]*?)`;
const ITEM_UNCERTAINTY = /\bmay (?:be|have)\b/i;
const ITEM_STILL_ON_RAIL = new RegExp(
  String.raw`^\s*(?:(?:actually|sorry)[, ]+)?(?:(?:maybe|perhaps|possibly|i think)\s+)?(?:my|our)\s+${ITEM_NAME}\s+(?:is|was|might be|may be|could be)\s+still\s+(?:on|in|at)\s+[^,]{0,60}\b(?:mrt|train|rail|station|platform|line)\b`, 'diu',
);
const LEFT_WITHOUT_ITEM = /\b(?:i|we) (?:got off|exited|alighted from) (?:the )?(?:mrt|train) without (?:my|our) (?<item>(?:[\w-]+ ){0,2}(?:bag|backpack|wallet|phone|purse|luggage|suitcase|laptop|umbrella|keys))(?=\s*(?:lah\b|[,!.]|$))/di;
const ITEM_MENTIONS = [
  LEFT_WITHOUT_ITEM,
  new RegExp(String.raw`\b(?:i|we)(?:['’]ve| have| had)?\s+(?:(?:just|only|simply|maybe|possibly|might have|may have|could have)\s+)?(?:lost|left|misplaced|forgot)(?:\s+behind)?\s+(?:my|our|a|an|the)\s+${ITEM_NAME}(?=(?:\s+behind)?\s+(?:on|at|in|by|near|after|when|during|and|but)\b|,|$)`, 'diu'),
  ITEM_STILL_ON_RAIL,
];

export function identifiesMrtLoss(text) {
  return TRANSPORT.test(text) && (LOSS.test(text) ||
    callerClauses(text).some(clause => !clause.question && (ITEM_STILL_ON_RAIL.test(clause.text) ||
      LEFT_WITHOUT_ITEM.test(clause.text) && !META_THEFT.test(clause.text) && !REPORTED_ASSERTION.test(clause.text))));
}

const BACKPACK_DESCRIPTION = /^\s*it(?:['’]s| is| was) a (?<item>(?:gr[ae]y|black|blue|red|green|white|brown) backpack)\s*$/diu;

function lostItemMentions(text, previous) {
  const patterns = /^(?:bag|backpack)$/i.test(previous) ? [...ITEM_MENTIONS, BACKPACK_DESCRIPTION] : ITEM_MENTIONS;
  return callerClauses(text).flatMap(clause => {
    if (clause.question) return [];
    const match = patterns.map(pattern => pattern.exec(clause.text)).find(Boolean);
    const intro = match && clause.text.slice(0, match.index);
    if (!match || META_THEFT.test(intro) || REPORTED_ASSERTION.test(intro)) return [];
    const value = match.groups.item.trim();
    const start = clause.start + match.indices.groups.item[0];
    const assertion = clause.text.slice(0, match.index + match[0].length);
    return [{
      value, start, end: start + value.length,
      uncertain: UNCERTAIN.test(assertion) || ITEM_UNCERTAINTY.test(assertion),
    }];
  });
}

export function captureLostItem(ledger, text, evidence) {
  const item = lostItemMentions(text, ledger.get(LOST_PROPERTY_FIELDS.item)?.value).at(-1);
  if (!item) return;
  applyLostPropertyProposal(ledger, {
    field: LOST_PROPERTY_FIELDS.item, value: item.value, evidence: evidence(item.start, item.end),
    correction: CORRECTION.test(text),
  });
}

export function captureLostTheft(ledger, text, evidence, { questionRoute, correction }) {
  const assertion = latestTheftAssertion(text.replace(/[’]/g, "'"));
  const excerpt = assertion ? evidence(assertion.start, assertion.end) : evidence();
  for (const value of assertion ? [assertion.value] : ['no', 'yes']) {
    if (applyLostPropertyProposal(ledger, {
      field: LOST_PROPERTY_FIELDS.theft, value, evidence: excerpt, correction,
    }, { questionRoute }).ok) break;
  }
}

function journeyMentions(text, field) {
  const [, pattern] = JOURNEY_CAPTURES.find(([name]) => name === field) ?? [];
  if (!pattern) return [];
  return [...text.matchAll(pattern)].flatMap(match => {
    const value = match[1] ?? match[2];
    const start = match.index + match[0].lastIndexOf(value);
    if (field === LOST_PROPERTY_FIELDS.timing) {
      return [{ value, start, end: start + value.length }];
    }
    if (/^(?:(?:the|a|an|that|this)\s+)?(?:MRT(?: station)?|train|platform|station)$/i.test(value) ||
        /\b(?:line|train)\b/i.test(value) || otherTravellerMention(text, start)) return [];
    return [{ value, start, end: start + value.length }];
  });
}

export function captureLostJourney(ledger, text, evidence, questionRoute) {
  const station = mandarinAlighting(text, questionRoute === 'form-station');
  if (station) applyLostPropertyProposal(ledger, {
    field: LOST_PROPERTY_FIELDS.alighting, value: station.value, evidence: evidence(station.start, station.end),
    correction: mrtCorrection.test(text),
  }, { questionRoute });
  for (const [field] of JOURNEY_CAPTURES) {
    const matches = journeyMentions(text, field);
    // One volunteered station can already have a more specific journey role.
    if (field === LOST_PROPERTY_FIELDS.station && matches.some(station =>
      [LOST_PROPERTY_FIELDS.boarding, LOST_PROPERTY_FIELDS.alighting].some(role =>
        journeyMentions(text, role).some(mention => mention.start === station.start)))) continue;
    for (const { value, start, end } of matches.reverse()) {
      if (applyLostPropertyProposal(ledger, {
        field, value, evidence: evidence(start, end),
        correction: CORRECTION.test(text.slice(0, start).split(/[.;!?\n]/).at(-1)),
      }).ok) break;
    }
  }
}

function normalized(value) {
  return value.trim().toLowerCase().replace(/[’]/g, "'").replace(/[\s-]+/g, ' ');
}

function clauseBefore(text, position) {
  return text.slice(0, position).split(/[,.;!?\n]|\b(?:but|instead)\b/i).at(-1);
}

function negatedMention(text, mention) {
  const before = clauseBefore(text, mention.start);
  const after = text.slice(mention.end).split(/[,.;!?\n]|\b(?:but|instead)\b/i)[0];
  return /\b(?:not|never|wasn't|isn't|weren't|rather than|instead of)\s+(?:(?:on|at|near|inside|in|from)\s+)?(?:the\s+)?$/i.test(before) ||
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
    .filter((mention) => !negatedMention(text, mention) && !otherTravellerMention(text, mention.start) &&
      mandarinClaim(text, mention) !== 'excluded');
  const firstCurrent = candidates.findLastIndex((mention, index) => {
    if (index === 0) return false;
    const transition = text.slice(candidates[index - 1].end, mention.start);
    return (CORRECTION.test(transition) || mrtCorrection.test(transition)) && !UNCERTAIN.test(transition) && !/\bor\b/i.test(transition);
  });
  return candidates.slice(Math.max(0, firstCurrent));
}

// The same name can occur in a denial and an assertion. Match by position
// in the original stream, including when the name spans caption fragments.
function coveredByEvidence(mention, ranges) {
  return mention.start >= ranges[0].start && mention.end <= ranges.at(-1).end;
}

function competingLines(context, ranges) {
  const candidates = directoryMentions(context, findMrtLines).filter(line => coveredByEvidence(line, ranges));
  return [...new Set(candidates.map(({ id }) => id))];
}

function validateDirectoryFact(context, ranges, value, discover) {
  const candidates = directoryMentions(context, discover);
  const last = candidates.at(-1);
  if (!last || mandarinClaim(context, last) !== 'asserted' || !mentionMatches(normalized(value), last, discover) ||
      !candidates.some(mention => mention.id === last.id && coveredByEvidence(mention, ranges))) return null;
  if (new Set(candidates.map(({ id }) => id)).size > 1) return null;
  return {
    value: last.id,
    uncertain: UNCERTAIN.test(clauseBefore(context, last.start)) ||
      NEITHER_ANSWER.test(context.slice(last.end)) ||
      /[?？]$/u.test(mrtClaimTail(context, last.end)),
  };
}

// A following route guess can be separated by a comma. Keep reported,
// conditional or conflicting claims out of the theft decision.
function mandarinTheft(text) {
  const match = /(?:^|[。！;；])\s*((?:我的?(?:背包|包|钱包|手機|手机))?(?:[没沒]有?被偷|不是被偷的?|被偷了?|被人偷了?))(?=\s*(?:[，,。！;；]|$))/u.exec(text);
  if (!match || qualifiedMandarinTheft(text, match[1]) ||
      text.split('偷').length !== 2 || THEFT.test(text)) return;
  const start = match.index + match[0].length - match[1].length;
  return { start, end: start + match[1].length, value: /[没沒不]/u.test(match[1]) ? 'no' : 'yes' };
}

function latestTheftAssertion(text) {
  const theft = mandarinTheft(text);
  if (theft) return theft;
  const clauses = callerClauses(text).filter(clause => !clause.question).flatMap(clause => {
    const parts = [];
    let start = 0;
    for (const boundary of clause.text.matchAll(/\b(?:but|however|actually|instead)\b[:,]?|,?\s+\band\s+(?=(?:i|we) (?:saw|have seen)\b)/gi)) {
      parts.push({ start: clause.start + start, text: clause.text.slice(start, boundary.index) });
      start = boundary.index + boundary[0].length;
    }
    parts.push({ start: clause.start + start, text: clause.text.slice(start) });
    return parts;
  });
  for (const clause of clauses.reverse()) {
    const statement = normalized(clause.text);
    const start = clause.start + clause.text.length - clause.text.trimStart().length;
    const span = { start, end: start + clause.text.trim().length };
    if (META_THEFT.test(statement)) continue;
    if (BARE_THEFT_UNCERTAINTY.test(statement) ||
        NEITHER_ANSWER.test(statement) && (THEFT.test(statement) || NO_ONE_TOOK_ITEM.test(statement))) {
      return { ...span, value: 'unknown', uncertain: true };
    }
    if (LEFT_ON_SEAT.test(statement)) return { ...span, value: 'no' };
    if (WITNESSED_THEFT.test(statement)) return { ...span, value: 'yes' };
    const denial = NO_ONE_TOOK_ITEM.exec(statement);
    if (denial) {
      const intro = statement.slice(0, denial.index);
      if (REPORTED_ASSERTION.test(intro) || /\b(?:don't|do not|didn't|did not)\s+(?:think|believe)\b/i.test(intro)) continue;
      return { ...span, value: 'no', uncertain: UNCERTAIN.test(statement) || HEDGED_DENIAL.test(intro) };
    }
    if (THEFT.test(statement)) {
      if (THEFT_DENIED.test(statement)) return { ...span, value: 'no' };
      if (SCOPED_THEFT.test(statement)) {
        const directConcern = /\b(?:think|suspect|believe|saw|seen)\b/i.test(statement);
        return { ...span, value: 'yes', uncertain: UNCERTAIN.test(statement) && !directConcern };
      }
    } else if (SIMPLY_MISPLACED.test(statement)) {
      return { ...span, value: 'no' };
    }
  }
  return null;
}

function validateProposal({ field, value, text, context, contextRanges }, questionRoute, previous) {
  if (typeof value !== 'string' || !value.trim() || value.length > 180) return null;
  const assertions = callerAssertionEvidence({ text, context, contextRanges });
  const exact = assertions.exact.replace(/[’]/g, "'");
  const conversation = assertions.conversation.replace(/[’]/g, "'");
  const clean = normalized(value);
  switch (field) {
    case LOST_PROPERTY_FIELDS.intent:
      return clean === 'mrt lost property' && identifiesMrtLoss(exact)
        ? { value: 'mrt-lost-property' }
        : null;
    case LOST_PROPERTY_FIELDS.line:
      return validateDirectoryFact(conversation, contextRanges, value, findMrtLines);
    case LOST_PROPERTY_FIELDS.operator:
      return validateDirectoryFact(conversation, contextRanges, value, findMrtOperators);
    case LOST_PROPERTY_FIELDS.routeUncertainty: {
      const candidates = competingLines(conversation, contextRanges);
      if (candidates.length > 1) return { value: candidates.join('|'), uncertain: true };
      const [line] = directoryMentions(exact, findMrtLines).slice(-1);
      const [operator] = directoryMentions(exact, findMrtOperators).slice(-1);
      const definite = [
        line && validateDirectoryFact(conversation, contextRanges, line.id, findMrtLines),
        operator && validateDirectoryFact(conversation, contextRanges, operator.id, findMrtOperators),
      ].some(candidate => candidate && !candidate.uncertain);
      return definite ? { value: 'resolved' } : null;
    }
    case LOST_PROPERTY_FIELDS.routeUnable:
      return questionRoute === 'clarify-operator' &&
        (ROUTE_UNKNOWN_REPLY.test(exact.trim()) || competingLines(conversation, contextRanges).length > 1)
        ? { value: 'unknown', uncertain: true } : null;
    case LOST_PROPERTY_FIELDS.item: {
      const mention = lostItemMentions(conversation, previous?.value).at(-1);
      return mention && normalized(mention.value) === clean && normalized(exact) === clean
        ? { value: exact.trim(), uncertain: mention.uncertain, affectsRouting: false } : null;
    }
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
    case LOST_PROPERTY_FIELDS.alighting: {
      const match = mandarinAlighting(conversation, questionRoute === 'form-station');
      if (match && value === match.value && coveredByEvidence(match, contextRanges) && exact === conversation.slice(match.start, match.end)) {
        return { value, affectsRouting: false };
      }
      // English alighting evidence uses the standard journey validator.
    }
    default: {
      const match = journeyMentions(conversation, field).findLast(mention => normalized(mention.value) === clean);
      if (!match || normalized(exact) !== clean) return null;
      const station = [LOST_PROPERTY_FIELDS.boarding, LOST_PROPERTY_FIELDS.alighting, LOST_PROPERTY_FIELDS.station].includes(field);
      const negated = station && negatedMention(conversation, match);
      const after = conversation.slice(match.end).split(/[.!;\n]|\b(?:but|instead)\b/i)[0];
      const uncertain = station && (negated || UNCERTAIN.test(clauseBefore(conversation, match.start)) ||
        /\b(?:or|possibly)\b/i.test(match.value) || /^\s*or\b/i.test(after) ||
        NEITHER_ANSWER.test(after) || after.includes('?'));
      return { value: exact.trim(), uncertain, negated, affectsRouting: false };
    }
  }
}

export function applyLostPropertyProposal(ledger, proposal, { questionRoute, refreshRouteEvidence } = {}) {
  const evidence = proposal?.evidence ?? ledger.findEvidence(proposal?.quote, { streamId: proposal?.streamId });
  return ledger.propose({ ...proposal, evidence }, (input) => {
    const previous = ledger.get(input.field);
    const validated = validateProposal(input, questionRoute, previous);
    const station = [LOST_PROPERTY_FIELDS.boarding, LOST_PROPERTY_FIELDS.alighting, LOST_PROPERTY_FIELDS.station].includes(input.field);
    const directory = [LOST_PROPERTY_FIELDS.line, LOST_PROPERTY_FIELDS.operator].includes(input.field);
    if (validated?.negated && (!previous || normalized(previous.value) !== normalized(validated.value))) return null;
    if (validated && input.field === LOST_PROPERTY_FIELDS.item && previous?.status === 'confirmed' &&
        (validated.uncertain || input.uncertain || input.hasGap)) return null;
    if (validated && previous && previous.value !== validated.value &&
        (directory && validated.uncertain || station && (!input.correction || validated.uncertain))) return null;
    if (validated && directory && refreshRouteEvidence && !validated.uncertain) {
      return { ...validated, refreshEvidence: true };
    }
    return validated;
  });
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

  const selected = selectMrtOperator(fields);
  const routeEvidence = [mrtLine, mrtOperator, mrtRouteUncertainty, mrtRouteUnable];
  const prompt = checklistQuestion(MRT_CHECKLIST, fields, { selected });
  if (prompt) {
    const routed = prompt.route === 'clarify-theft' ? [] : routeEvidence;
    return question(prompt.route, prompt.text, evidenceOf(intent, theftConcern, ...routed));
  }
  if (theftConcern?.status === 'confirmed' && theftConcern.value === 'yes') {
    return guidance(
      'spf-police-report',
      'For suspected theft, you can use the Singapore Police Force’s Lodge Police Report service.',
      evidenceOf(intent, theftConcern),
      [LOST_PROPERTY_CHANNELS['spf-police-report'], LOST_PROPERTY_CHANNELS['spf-lost-property']],
    );
  }
  if (!selected && mrtRouteUnable) {
    return guidance(
      'rail-lost-property',
      'Ask staff at an MRT station for help identifying the train operator and reporting the missing item. Have the item description, your journey details, and the approximate time you lost it ready.',
      evidenceOf(intent, theftConcern, ...routeEvidence),
      [MRT_OPERATOR_POLICY],
    );
  }
  if (!selected) return null;
  const line = mrtLine?.status === 'confirmed' ? getMrtLine(mrtLine.value) : null;
  const operator = mrtOperator?.status === 'confirmed' ? getMrtOperator(mrtOperator.value) : null;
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

function selectMrtOperator({ mrtLine, mrtOperator, mrtRouteUncertainty }) {
  if (mrtRouteUncertainty?.status === 'uncertain') return null;
  const line = mrtLine?.status === 'confirmed' ? getMrtLine(mrtLine.value) : null;
  const operator = mrtOperator?.status === 'confirmed' ? getMrtOperator(mrtOperator.value) : null;
  const lineIsNewer = (mrtLine?.revision ?? 0) > (mrtOperator?.revision ?? 0);
  const latest = lineIsNewer ? mrtLine : mrtOperator;
  if (latest?.status === 'uncertain') return null;
  if (line && operator && line.operator !== operator.id) {
    return latest?.correction ? (lineIsNewer ? line.operator : operator.id) : null;
  }
  return line?.operator ?? operator?.id ?? null;
}

const MRT_CHECKLIST = [
  { field: LOST_PROPERTY_FIELDS.item, label: 'Lost item', displayLabel: 'Item', gap: 'Item description?' },
  {
    field: LOST_PROPERTY_FIELDS.line, label: 'MRT line', displayLabel: 'Journey',
    format: value => getMrtLine(value)?.label,
    question: { route: 'clarify-operator', text: 'Which MRT line were you on, or do you know which company operated the train?' },
    needsAnswer: (fields, { selected }) =>
      !selected && !fields.mrtRouteUnable && (fields.theftConcern?.value === 'unknown' ||
        fields.theftConcern?.status === 'confirmed' && fields.theftConcern.value === 'no'),
    gaps: (fields, { selected }) =>
      !selected && !fields.mrtRouteUnable && fields.theftConcern?.value !== 'yes' ? ['Line or operator?'] : [],
    rows: [
      { field: LOST_PROPERTY_FIELDS.operator, label: 'MRT operator', format: value => getMrtOperator(value)?.label },
      {
        field: LOST_PROPERTY_FIELDS.routeUncertainty, label: 'MRT route',
        format: value => value.split('|').map(id => getMrtLine(id)?.label ?? id).join(' or '),
      },
      { field: LOST_PROPERTY_FIELDS.routeUnable, label: 'Line or operator', format: () => 'Unsure' },
      { field: LOST_PROPERTY_FIELDS.direction, label: 'Direction' },
      { field: LOST_PROPERTY_FIELDS.boarding, label: 'Boarding station', gap: 'Boarding station?', locationKind: 'station' },
      { field: LOST_PROPERTY_FIELDS.alighting, label: 'Alighting station', gap: 'Alighting station?', locationKind: 'station' },
      { field: LOST_PROPERTY_FIELDS.station, label: 'Station', locationKind: 'station' },
    ],
  },
  { field: LOST_PROPERTY_FIELDS.timing, label: 'When', gap: 'When last seen?' },
  {
    field: LOST_PROPERTY_FIELDS.theft, label: 'Reason to suspect theft', displayLabel: 'Circumstances',
    format: value => ({ yes: 'Suspected theft', no: 'No suspected theft', unknown: 'Unsure about theft' })[value],
    gap: 'Reason to suspect theft?',
    question: { route: 'clarify-theft', text: 'Do you have any reason to think someone stole the item?' },
    needsAnswer: fields => fields.theftConcern?.status !== 'confirmed' && fields.theftConcern?.value !== 'unknown',
  },
];
export function projectLostProperty(ledger, decision = evaluateLostProperty(ledger), { playback, location } = {}) {
  const snapshot = ledger.snapshot();
  const active = evaluateLostProperty(snapshot);
  const { mrtRouteUnable, mrtRouteUncertainty, ...otherFields } = snapshot.fields;
  const generalGuidance = active?.route === 'rail-lost-property';
  const fields = {
    ...otherFields,
    ...(mrtRouteUncertainty?.status === 'uncertain' && { mrtRouteUncertainty }),
    ...(generalGuidance && { mrtRouteUnable }),
  };
  const changes = snapshot.changes.filter(({ field, previous }) =>
    field !== LOST_PROPERTY_FIELDS.routeUncertainty || previous?.value !== 'resolved');
  const details = projectChecklistFields(MRT_CHECKLIST, { fields, changes }, {
    selected: selectMrtOperator(fields), location,
  }).map(row => {
    if (row.label === 'MRT line' && !row.value) return { ...row, label: 'Journey' };
    if (row.label === 'Reason to suspect theft') {
      const value = fields.theftConcern?.value;
      return { ...row, value: ({ yes: 'Yes', no: 'No', unknown: 'Unsure' })[value], displayValue: row.value };
    }
    return row;
  });
  const currentSpeech = playback?.currentGuidance(active);
  const nextSteps = active?.kind === 'guidance' && decision?.id === active.id ? [{
    title: generalGuidance ? 'General rail lost-property guidance'
      : active.route === 'spf-police-report' ? 'Report suspected theft' : 'Contact operator',
    text: active.text,
    instruction: ({
      smrt: 'Report the loss to SMRT',
      'sbs-transit': 'Report the loss to SBS Transit',
      'spf-police-report': 'Lodge a police report for suspected theft',
      'rail-lost-property': 'Ask staff at an MRT station for help',
    })[active.route],
    evidence: active.evidence,
    officialSource: active.sources[0],
    sources: active.sources.map((source) => ({
      ...source, verifiedAt: source.verifiedOn, version: active.version,
    })),
    playbackStatus: playback?.status(currentSpeech?.id ?? active.id) ?? 'pending',
    playbackId: currentSpeech?.id,
    speechId: currentSpeech && playback.started(currentSpeech.id) ? currentSpeech.id : undefined,
  }] : [];
  return { details, nextSteps };
}

export function createLostPropertyPlayback(ledger, observe = () => {}) {
  const issued = new Map();
  const questions = new Map();
  let outcome = null;
  let guidance;
  let intentResumptions = 0;

  function record(event, record, reason) {
    observe(event, { guidanceId: record.id, revision: record.revision, ...(reason && { reason }) });
  }

  function relevantQuestion(candidate, current = evaluateLostProperty(ledger)) {
    return candidate?.kind === 'question' && current?.kind === 'question' &&
      candidate.route === current.route && candidate.text === current.text;
  }

  function equivalent(first, second) {
    if (first?.kind === 'question') return relevantQuestion(first, second);
    return first?.kind === 'guidance' && second?.kind === 'guidance' &&
      first.route === second.route && first.text === second.text;
  }

  function currentGuidance(current = evaluateLostProperty(ledger)) {
    if (!equivalent(guidance?.decision, current)) {
      guidance = undefined;
      outcome = null;
    }
    return guidance?.decision;
  }

  function stillRelevant(decision) {
    const current = evaluateLostProperty(ledger);
    return decision.kind === 'guidance' ? currentGuidance(current)?.id === decision.id
      : relevantQuestion(decision, current);
  }

  function claim(candidate, language) {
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
    const switched = language === 'zh' && previous?.status === 'finished' && !previous.decision.id.endsWith(':zh');
    if (attempts ? attempts.length >= 2 || previous && previous.status !== 'interrupted' && !switched :
      currentGuidance(current) || !intentResumptions && issued.has(current.id)) {
      record('guidance.suppressed', current, 'duplicate');
      return null;
    }
    const attemptId = previous ? `${current.id}:fallback` : current.id;
    const resumedId = intentResumptions ? `${attemptId}:resume-${intentResumptions}` : attemptId;
    const id = language === 'zh' ? resumedId + ':zh' : resumedId;
    if (issued.has(id)) return null;
    return issue(current, id, attempts);
  }

  function retryUnheardReferral(id) {
    const decision = currentGuidance();
    if (decision?.id !== id || decision.route !== 'sbs-transit' || !id.endsWith(':zh') ||
        guidance.started || guidance.status !== 'interrupted') return null;
    return issue(decision, id + ':retry-1');
  }

  function issue(current, id, attempts) {
    const decision = { ...current, id };
    const entry = { decision, status: 'scheduled' };
    issued.set(decision.id, entry);
    if (attempts) questions.set(current.route, [...attempts, entry]);
    else guidance = entry;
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
    entry.started = true;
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
    claim, retryUnheardReferral, start, finish, interrupt, relevantQuestion, equivalent, currentGuidance,
    started: id => issued.get(id)?.started === true,
    status(id) {
      return ({
        playing: 'playing', finished: 'played', interrupted: 'unavailable',
      })[issued.get(id)?.status] ?? 'pending';
    },
    getOutcome: () => outcome?.decisionId === currentGuidance()?.id ? outcome : null,
    deactivate() {
      intentResumptions += 1;
      questions.clear();
      // A change of intent leaves audibly completed guidance on record.
      if (guidance?.status === 'finished') return;
      guidance = undefined;
      outcome = null;
    },
  };
}

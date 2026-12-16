import { tamilBankIntro, tamilFear, tamilScamFacts } from './spf-scam-tamil.js';
import { latestCallerStream } from './spf-evidence.js';
import { callerAssertionEvidence, callerAssertions, callerClauses } from './spf-caller-text.js';
import { checklistQuestion, projectChecklistFields } from './spf-triage-checklist.js';

export const SCAM_FIELDS = Object.freeze({
  transferStatus: 'transferStatus',
  transferTiming: 'transferTiming',
  accountCompromised: 'accountCompromised',
  transferAmount: 'transferAmount',
  transferMethod: 'transferMethod',
  transferCurrency: 'transferCurrency',
  contactChannel: 'contactChannel',
  claimedIdentity: 'claimedIdentity',
  records: 'records',
});

const ruleVersion = 'spf-scam-2026-12-11';
const source = (id, label, url) => Object.freeze({ id, label, url, verifiedOn: '2026-12-11' });

export const SCAM_SOURCES = Object.freeze({
  response: source('scamshield-response', 'ScamShield · What to do if you have been scammed', 'https://www.scamshield.gov.sg/i-have-been-scammed/'),
  bank: source('scamshield-bank-hotlines', 'ScamShield · Bank anti-scam hotlines', 'https://www.scamshield.gov.sg/bank-s-anti-scam-hotline/'),
  report: source('spf-police-report', 'SPF · Lodge a police report', 'https://www.police.gov.sg/e-services/lodge-police-report/'),
  reportDetails: source('scamshield-report-details', 'ScamShield · What to include in a police report', 'https://www.scamshield.gov.sg/important-information-for-police-report/'),
  helpline: source('scamshield-helpline', 'ScamShield · 24/7 helpline', 'https://www.scamshield.gov.sg/check-for-scams/scamshield-helpline/'),
});

const bankId = 'scam-bank-first';
const bankText = 'Call your bank immediately using its official fraud hotline. Ask them to secure your account and stop any further loss.';
const filingText = 'You still need to file the report through the Singapore Police Force website or at a Neighbourhood Police Centre or Post. Keep your messages and payment records for the official report.';
const bankSources = Object.freeze([SCAM_SOURCES.response, SCAM_SOURCES.bank]);
const reportSources = Object.freeze([SCAM_SOURCES.report, SCAM_SOURCES.reportDetails]);

const normalise = text => text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const transfer = /\b(?:transferred|i did transfer\b|paid|wired|paynowed|lost (?:my )?money|sent (?:them |the scammer )?(?:money\b|(?:s?\$|sgd ?)\s*\d|\d[\d,.]* (?:(?:singapore|us|american|australian) )?dollars?\b|(?:the|my) (?:money|payment)|it (?:by|via|through|using) paynow\b)|made (?:a |the )?(?:bank )?(?:transfer|payment)|money (?:went through|left (?:my |the )?account))/;
const noTransfer = /\b(?:(?:did(?: not|n't)|never|haven't|have not)\s+(?:actually\s+|yet\s+)?(?:transfer(?:red)?|send|sent|pay|paid|lose|lost|make (?:a |the )?(?:transfer|payment))|no (?:money|payment|transfer)(?: was)? (?:sent|made|lost)|(?:transfer|payment) (?:did(?: not|n't) go through|failed))\b/;
const conditionalTransfer = /\b(?:almost|nearly|about to|tried to|was going to|wanted to|planned to|would have)\b/i;
const reportedTransfer = /\b(?:said|claimed|thought|assumed|told (?:me|us)|heard|read|believed)\s+(?:that\s+)?(?:i|we)\b/i;
const payer = /\b(?:i|we)(?:\s+|'(?:ve|d)\s+)(?:(?:had|have|just|already|did|actually|might|may|could|think|i)\s+)*$/;
const ownedPayment = /\b(?:my|our) (?:bank )?(?:account|payment|transfer|money)\b/;
const otherTransfer = /\b(?:he|she|they|someone|somebody|you|(?:my|the) (?:friend|scammer|caller))\s+(?:(?:has|had|just|already)\s+)*(?:transferred|paid|wired|paynowed|lost|sent|made)\b/;
const credentialNoun = /\b(?:bank(?:ing)? (?:details|credentials|password|login)|(?:bank )?account number|(?:credit |debit )?card (?:details|number)|one[ -]time (?:password|passcode|code|pin)|(?:verification|authentication|security) code|password|passcode|otp(?: code)?|pin(?: code)?)\b/i;
const disclosureVerb = /(?:shared|gave|entered|disclosed|told|texted|provided|read out)\b/i;
const credentialLead = /(?:i|we|he|she|they|you|my|our|the|their|his|her|did|never|not|using|with|after|before|while|without)\b/i;
const disclosureLead = String.raw`(?:${credentialLead.source}|${disclosureVerb.source}|(?:read|recited|said|sent|showed|spoke|typed|copied|pasted|keyed|revealed)\b)`;
const credentialGap = String.raw`(?:(?![.!?;]|\b(?:and|then|so|but)\s+${disclosureLead}|\b(?:would|will|should|can|could|never|did not|didn't)\b).){0,50}?`;
const disclosedCredential = new RegExp(String.raw`\b(?:${disclosureVerb.source}|read(?=${credentialGap}${credentialNoun.source}\s+(?:aloud|out)\b))\b${credentialGap}(?<credential>${credentialNoun.source})`, 'i');
const nonCredentialCompromise = /\b(?:(?:account|card) (?:is |was |has been )?(?:compromised|hacked)|unauthori[sz]ed (?:transaction|payment|transfer))\b/i;
const compromise = text => disclosedCredential.exec(text) ?? nonCredentialCompromise.exec(text);
const noCompromise = new RegExp(String.raw`\b(?:(?:did(?: not|n't)|never|haven't|have not)\s+(?:share|give|enter|disclose|tell|text|provide|read out)\b${credentialGap}(?<credential>${credentialNoun.source})|(?:account|card) (?:is|was|has) not (?:been )?(?:compromised|hacked))\b`, 'i');
const noAccountAccess = /\b(?:nobody|no one)\s+(?:got into|accessed|logged in to|logged into)\s+(?:my|our)\s+(?:bank(?:ing)? account|(?:credit |debit )?card)\b/i;
const accountDenialHedge = /\b(?:or (?:at least )?|at least )(?:i|we) (?:just )?hope\b/i;
const timeWords = 'a few|a couple of|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|half an|an|a|\\d{1,3}';
const timeExpression = new RegExp(`^(?:just now|today|yesterday|this (?:morning|afternoon|evening)|last (?:night|week|month)|earlier today|(?:${timeWords}) (?:minutes?|hours?|days?|weeks?|months?) ago|(?:around |at )?\\d{1,2}(?::[0-5]\\d)? ?(?:a\\.?m\\.?|p\\.?m\\.?))$`);
const amountNumber = '(?:[1-9]\\d{0,5}|[1-9]\\d{0,2}(?:,\\d{3}){1,2})(?:\\.\\d{1,2})?|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a|hundred|thousand|and)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and)){0,7}';
const amountExpression = new RegExp(`^(?:(?:(?:sgd|usd|aud) ?|(?:s|us|a)?\\$ ?)(?:${amountNumber})|(?:${amountNumber}) (?:(?:singapore|us|american|australian) )?dollars?|(?:${amountNumber}) (?:sgd|usd|aud))$`);
const uncertainWords = /\b(?:might have|may have|could have|maybe|possibly|not sure|unsure|i think|i don't know|i do not know|what if|if i)\b/;

function accountDenial(clause) {
  const access = noAccountAccess.exec(clause);
  if (access) {
    const intro = clause.slice(0, access.index).trim();
    if (!intro || /^(?:i|we)\b[^,.;!?]*\band$/i.test(intro) && noTransfer.test(normalise(intro)) &&
        !/\b(?:said|think|believe|told|heard|assume|claim)\b/i.test(intro)) return access;
  }
  return noCompromise.exec(clause);
}

function scamClauses(text) {
  return callerClauses(text).filter(clause => !clause.question).flatMap(clause => {
    const clauses = [];
    let start = 0;
    for (const boundary of clause.text.matchAll(/,?\s+\b(?:but|however)\b[,]?\s+(?=(?:i|we)\b)/gi)) {
      clauses.push({ start: clause.start + start, text: clause.text.slice(start, boundary.index) });
      start = boundary.index + boundary[0].length;
    }
    clauses.push({ start: clause.start + start, text: clause.text.slice(start) });
    return clauses;
  });
}

const splitClauses = text => scamClauses(text).map(clause => normalise(clause.text));
const disclosureStart = new RegExp(String.raw`^${disclosureLead}`, 'i');
const explicitCaller = /^(?:i|we)\b/i;
const transferBoundary = /\s*,?\s+\b(?:and(?: then)?|then|so|but)\s+|,\s+/gi;
const credentialAdjunct = /,?\s+(?:using|with|via|by|through|after|before|without|for|from|to(?: (?:ask for|request|get|obtain|collect))?)(?=\s+)/gi;
const credentialObjectLead = /^(?:(?:my|our|a|the|their|his|her|your)\s+|(?:[a-z]*\$\s*)?\d[\d,.-]*\s+|(?:as|for)\s+)*$/i;
const unqualifiedAmountAdjunct = new RegExp(
  String.raw`,?\s+\b(?:with|using|via|by|through|in)\s+(?=${amountExpression.source.slice(1, -1)}(?=\s|[,;.!?]|$))`, 'gi',
);
const amountAfterAnd = new RegExp(String.raw`^(?:${amountNumber}) (?:(?:singapore|us|american|australian) )?dollars?\b`, 'i');

function joinsSpokenAmount(prefix, separator, following) {
  return /\b(?:hundred|thousand)$/i.test(prefix) && /\band\s+$/i.test(separator) &&
    amountAfterAnd.test(following);
}

function credentialFreeClauses(text, raw, start, sharedSubject = false) {
  const mention = credentialNoun.exec(raw);
  if (!mention) return [{ text, start, sharedSubject }];

  const before = text.slice(0, mention.index);
  const coordination = [...before.matchAll(transferBoundary)].find(match => {
    const following = before.slice(match.index + match[0].length);
    const prefix = text.slice(0, match.index);
    if (joinsSpokenAmount(prefix, match[0], following)) return false;
    return disclosureStart.test(following) || !following.trim() ||
      transferAssertion(transferText({ text: prefix, sharedSubject }));
  });
  const adjunct = [...raw.slice(0, mention.index).matchAll(credentialAdjunct)].find(match =>
    credentialObjectLead.test(raw.slice(match.index + match[0].length, mention.index).trimStart()));
  const safeEnd = Math.min(coordination?.index ?? Infinity, adjunct?.index ?? Infinity);
  const safeClauses = Number.isFinite(safeEnd) ? [{ text: text.slice(0, safeEnd), start, sharedSubject }] : [];
  const disclosure = disclosedCredential.exec(text);
  const subjectContinues = sharedSubject || disclosure &&
    payer.test(text.slice(0, disclosure.index).trimStart().toLowerCase().replace(/\s+/g, ' '));
  const suffixStart = mention.index + mention[0].length;
  for (const separator of text.slice(suffixStart).matchAll(/\b(?:and|then|so|but)\s+/gi)) {
    const after = suffixStart + separator.index + separator[0].length;
    const tail = text.slice(after);
    if (explicitCaller.test(tail)) return [...safeClauses, ...credentialFreeClauses(tail, raw.slice(after), start + after)];
    if (subjectContinues && transfer.exec(normalise(tail))?.index === 0) {
      return [...safeClauses, ...credentialFreeClauses(tail, raw.slice(after), start + after, true)];
    }
    const report = contactReport.exec(tail);
    if (report) safeClauses.push({ text: report[0], start: start + after, sharedSubject: false, postCredentialContact: true });
  }
  return safeClauses;
}

function boundTransferClause(clause) {
  const parts = [];
  let start = 0;
  let sharedSubject = clause.sharedSubject;
  const boundaries = [
    ...Array.from(clause.text.matchAll(transferBoundary), match => ({ match, amountAdjunct: false })),
    ...Array.from(clause.text.matchAll(unqualifiedAmountAdjunct), match => ({ match, amountAdjunct: true })),
  ].sort((first, second) => first.match.index - second.match.index);
  let detachedAmount = false;
  for (const { match: boundary, amountAdjunct } of boundaries) {
    if (boundary.index < start) continue;
    const text = clause.text.slice(start, boundary.index);
    const after = boundary.index + boundary[0].length;
    const following = clause.text.slice(after);
    if (joinsSpokenAmount(text, boundary[0], following)) continue;
    const assertion = transferAssertion(transferText({ text, sharedSubject }));
    const next = normalise(following.split(transferBoundary, 1)[0]);
    if (boundary[0].trim() === ',' && /^(?:at|around|by|using|via|through|with|in|today|yesterday|last|this|earlier|just now)\b/i.test(following)) continue;
    if (!detachedAmount && !assertion && !transferAssertion(next) && !(amountAdjunct && correctionPhrase.test(text))) continue;
    if (!detachedAmount) parts.push({ text, start: clause.start + start, sharedSubject });
    start = after;
    detachedAmount = amountAdjunct;
    sharedSubject = Boolean(assertion && transfer.exec(next)?.index === 0 && transferAssertion(`i ${next}`) === 'transferred');
  }
  if (!detachedAmount) parts.push({ text: clause.text.slice(start), start: clause.start + start, sharedSubject });
  return parts;
}

const transferClauses = (text, raw = text) => scamClauses(text).flatMap(({ text: clause, start }) =>
  credentialFreeClauses(clause, raw.slice(start, start + clause.length), start)
    .flatMap(excerpt => excerpt.postCredentialContact ? [excerpt] : boundTransferClause(excerpt)));
const transferText = ({ text, sharedSubject }) => normalise(sharedSubject ? `I ${text}` : text);

const sentAmount = new RegExp(`\\bi (?:have |had |just |already )*sent (?:them |the scammer )?(?:${amountNumber}) (?:(?:singapore|us|american|australian) )?dollars?\\b`);
const correctionPhrase = /\b(?:i mean|make that)\b|(?:^|[,.;\n]\s*)(?:sorry|actually|correction|no(?=,))\b/i;
const standaloneAmountCorrection = new RegExp(
  `^(?:actually|correction|sorry|i mean|make that|no(?=,))[, :]+(?:(?:it|(?:the|my|our) (?:amount|transfer|payment)) was )?(?:about |approximately )?(${amountExpression.source.slice(1, -1)})[.! ]*$`,
);
const credentialReference = new RegExp(
  String.raw`^(?:it|that|this|which|(?:that|the) (?:number|value|code)) (?:is|was) (?:(?:my|our|the|a) )?${credentialNoun.source}`, 'i',
);
const paymentDetail = /^(?:the|my|our) (?:amount|transfer|payment) (?:was|went through)\b/;
const negatedDetail = /\b(?:not|rather than|instead of)\s+(?=(?:sgd\b|s?\$|\d|today\b|yesterday\b|last\b))/i;

const timingCue = /\b(?:earlier today|just now|today|yesterday|this (?:morning|afternoon|evening)|last (?:night|week|month)|(?:[\w]+(?: [\w]+){0,3}) (?:minutes?|hours?|days?|weeks?|months?) ago|(?:around |at )?\d{1,2}(?::\d{2})? ?(?:a\.?m\.?|p\.?m\.?))\b/gi;
const amountCue = /(?:\b(?:sgd|usd|aud)\s*|(?:s|us|a)?\$\s*)\d(?:[\d,.]*\d)?|\b(?:[\d,.]+|[a-z]+(?:[ -][a-z]+){0,7}) (?:(?:singapore|us|american|australian) )?dollars?\b|\b[\d,.]+ (?:sgd|usd|aud)\b/gi;
const methodCue = /\b(?:(?:by|using|via|through|with|in)(?: (?:my|a|the))? (paynow|paylah!?|bank transfer|credit card|debit card|paypal|wise|wire transfer|cash)\b|paynowed\b)/gi;
const currencyCue = /\b(?:sgd|singapore dollars?|usd|(?:us|american) dollars?|aud|australian dollars?)\b|(?:us|s|a)\$(?=\s*\d)/gi;
const contactName = 'whatsapp|telegram|sms|text message|email|phone call|instagram|facebook|messenger|wechat';
const contactCue = new RegExp(String.raw`\b(${contactName})\b`, 'gi');
const identityName = String.raw`(?:my bank|the bank|a bank|bank staff|bank officer|dbs|posb|ocbc|uob|the police|police|spf|singapore police force|the government|a government official|a delivery company|singpost|a friend|a family member)\b`;
const messageClaim = String.raw`sent (?:me|us) a (?:${contactName}) message saying (?:they|he|she) (?:was|were) from`;
const employerClaim = String.raw`said (?:they|he|she) worked for`;
const identityCue = new RegExp(
  String.raw`\b(?:(?:(?:claimed|pretended|said) to be|(?:claimed|said) (?:they|he|she) (?:was|were)) (?:from )?|` +
    String.raw`${messageClaim} |${employerClaim} )(${identityName})`, 'gi',
);
const scopedIdentity = new RegExp(String.raw`\b(?:${messageClaim}|${employerClaim}) ${identityName}`, 'i');
const directContact = String.raw`(?:contacted|messaged|called|reached) (?:me|us)\b(?: (?:on|via|by|through) ${contactCue.source})?`;
const contactHedge = String.raw`(?:(?:i(?: am|'m)|we(?: are|'re)) (?:not sure|unsure)|(?:i|we) (?:don't know|do not know|can't remember|cannot remember)|not sure|unsure|maybe|possibly)\b`;
const contactReport = new RegExp(
  String.raw`^(?:someone|they|he|she|a fellow|the (?:scammer|person))\s+(?:on ${contactCue.source}\s+)?` +
    String.raw`(?:${identityCue.source}|${directContact})(?=\s*$|,?\s+(?:(?:and|then|so|but|however,?)\s+|${contactHedge}))`, 'i',
);
const adjacentContactHedge = new RegExp(
  String.raw`^(?:[,.;][ \t]*|[ \t]+)(?:(?:and|but|however),?[ \t]+)?${contactHedge}([^,.;!?…\n]*)`, 'i',
);
const channelHedgeTopic = new RegExp(
  String.raw`^(?:(?:on|via|by|through) )?(?:${contactCue.source}|(?:the |which )?(?:contact (?:channel|method)|platform|app)\b)`, 'i',
);
const identityHedgeTopic = new RegExp(
  String.raw`^(?:from )?(?:${identityName}|(?:the |their )?(?:claimed )?identity\b|(?:who|which bank)\b)`, 'i',
);

function boundContactReport(clause) {
  const trimmed = clause.text.trimStart();
  const report = contactReport.exec(trimmed);
  return report && { text: report[0], start: clause.start + clause.text.length - trimmed.length };
}

function hedgesContactReport(clause, utterance, field) {
  const hedge = adjacentContactHedge.exec(utterance.slice(clause.start + clause.text.length));
  if (!hedge) return false;
  const topic = normalise(hedge[1]).split(/\s+(?:and|but|however|then)\s+/, 1)[0]
    .replace(/^(?:if|whether|about|that) /, '');
  if (!topic || /^(?:it|this|that)(?: (?:was|is) (?:right|correct|true))?$/.test(topic)) return true;
  const subject = topic.replace(/^(?:it|this|that|they|he|she) (?:was|were|is) /, '');
  return (field === SCAM_FIELDS.contactChannel ? channelHedgeTopic : identityHedgeTopic).test(subject);
}

const recordsCue = /\b(?:i (?:still )?have|i (?:kept|saved|took)|i(?:'ve| have) (?:still )?(?:saved|kept|got)) (?:the |a |my |some )?(?:transaction |payment |chat |bank )?(screenshot(?:s)?|messages|records|receipt(?:s)?|(?:whatsapp )?chat(?: logs?)?(?: and (?:the |a )?(?:(?:transfer|transaction) )?screenshots?)?)\b/gi;
const correction = /\b(?:actually|sorry|correction|i mean|rather|instead|wait|not)\b/i;
const exposureConflict = /\bor\b|\b(?:unsure|not sure|don['’]t know|cannot remember)\b/i;
const unknownReply = /^(?:i (?:don't|do not) (?:know|remember)(?: (?:if|whether|when|how much).+)?|i(?:'m| am) not sure|not sure|i can't remember|no idea|i'd rather not say)[.! ]*$/i;
const negativeDraft = /\b(?:no (?:draft|report draft|need for (?:a |the )?draft)|(?:don['’]t|do not) (?:want|need) (?:help with )?(?:(?:a|the) (?:draft|report draft)|(?:you )?to (?:help|prepare|draft|write)[^.!?]{0,25}(?:report|draft))|(?:decline|skip) (?:a |the )?(?:draft|report draft))\b/i;
const requestDraft = /\b(?:i(?:'d| would) like|i (?:want|need)|(?:can|could|would) you (?:please )?|help me|please)\b[^.!?]{0,55}\b(?:prepare|draft|write|put together|make|with)\b[^.!?]{0,35}\b(?:police report|report (?:draft|summary)|a report|a draft)\b|\b(?:i(?:'d| would) like|i (?:want|need)) (?:a|the) (?:police report draft|draft (?:police )?report|report draft|report summary|draft)\b/i;
const bankRepeatRequest = /^(?:(?:can|could|would) you (?:please )?)?(?:please )?(?:repeat (?:that|the bank (?:advice|guidance|instructions?))|say that again)(?: please)?[.!?]*$/i;
const binaryReply = /^(?:(?<yes>yes|yeah|yep)(?:,? i did)?|no(?:pe|(?:,? i did(?: not|n't)))?(?:,? thank(?:s| you))?)[.!\s]*$/i;
const bankContext = /\b(?:bank|card)\b/i;
const directExposure = /\b(?:my (?:bank )?account|my (?:credit |debit )?card|i (?:have |had )?(?:shared|gave|entered|disclosed|spotted|saw|found|noticed))\b/;
const reportedExposure = /\b(?:(?:they|he|she|someone) (?:claimed|said|told me)|asked (?:whether|if))\b/;
const scamContact = /\b(?:(?:they|he|she|someone|a fellow|the (?:scammer|person)) (?:on |[^.!?]{0,45}\b(?:sent|messaged|called|contacted|reached|claimed|pretended)\b)|i (?:got|received|was contacted|was messaged|was called))\b/;
const disclaimerContext = /\b(?:training|example|pretend|fictional)\b/i;

export function isScamIntake(text) {
  return /மோசடி|ஏமாந்து|ஏமாற்றப்பட்ட/u.test(text) || /\b(?:scam(?:med|mer|mers)?|fraud|phishing)\b/i.test(text) ||
    !disclaimerContext.test(text) && (
      /\b(?:someone|they|he|she) (?:[^.!?]{0,65} )?(?:claimed|pretended) to be\b/i.test(text) ||
      /\b(?:suspicious (?:payment request|bank message)|unauthori[sz]ed (?:transaction|payment|transfer))\b/i.test(text) ||
      bankContext.test(text) && compromise(normalise(text))
    );
}

const labels = {
  transferred: 'Transferred', not_transferred: 'No transfer', compromised: 'Reported compromise',
  not_compromised: 'No reported compromise', paynow: 'PayNow', 'paylah!': 'PayLah!',
  paylah: 'PayLah!', paynowed: 'PayNow', whatsapp: 'WhatsApp', sms: 'SMS', telegram: 'Telegram',
  paypal: 'PayPal', instagram: 'Instagram', facebook: 'Facebook', messenger: 'Messenger',
  wechat: 'WeChat', wise: 'Wise', dbs: 'DBS', posb: 'POSB', ocbc: 'OCBC', uob: 'UOB',
  spf: 'SPF', singpost: 'SingPost', unknown: '',
};

function displayValue(value) {
  return labels[value] ?? value.replace(/^(?:(?:s|us|a)\$|(?:sgd|usd|aud)\b)/, prefix => prefix.toUpperCase());
}

const groups = [
  { label: 'Transfer', entries: [
    { field: SCAM_FIELDS.transferStatus, label: 'Money transfer', gap: 'Whether money was sent',
      route: 'scam-check-transfer', question: 'Did you transfer any money?' },
    { field: SCAM_FIELDS.transferAmount, label: 'Transfer amount', gap: 'Amount',
      route: 'scam-report-amount', question: 'How much did you transfer?' },
    { field: SCAM_FIELDS.transferTiming, label: 'Transfer timing', gap: 'Approximate time',
      route: 'scam-report-timing', question: 'About when did you transfer the money?' },
    { field: SCAM_FIELDS.transferCurrency, label: 'Currency', gap: 'Currency' },
    { field: SCAM_FIELDS.transferMethod, label: 'Method', gap: 'Method' },
    { field: 'transferRecipient', label: 'Recipient', gap: 'Recipient (optional)' },
    { field: 'transactionReference', label: 'Transaction reference', gap: 'Transaction reference (optional)' },
  ] },
  { label: 'Contact', entries: [
    { field: SCAM_FIELDS.contactChannel, label: 'Contact method', gap: 'Contact method' },
    { field: SCAM_FIELDS.claimedIdentity, label: 'Claimed identity', gap: 'Claimed identity' },
  ] },
  { label: 'Account and evidence', entries: [
    { field: SCAM_FIELDS.accountCompromised, label: 'Bank account or card', gap: 'Whether access was compromised',
      route: 'scam-check-account', question: 'Was any bank account or card access compromised? Please share only whether it happened.' },
    { field: SCAM_FIELDS.records, label: 'Supporting records', gap: 'Supporting records' },
  ] },
];

const questions = Object.fromEntries(groups.flatMap(({ entries }) =>
  entries.filter(entry => entry.route).map(entry => [entry.route, {
    field: entry.field,
    question: { route: entry.route, text: entry.question },
    needsAnswer: fields => needsAnswer(fields[entry.field]),
  }])));

const statusChecks = [questions['scam-check-transfer'], questions['scam-check-account']];
const reportChecks = [questions['scam-report-amount'], questions['scam-report-timing']];
const needsAnswer = fact => !fact || fact.status === 'uncertain' && fact.value !== 'unknown';

const binaryValues = {
  [SCAM_FIELDS.transferStatus]: ['not_transferred', 'transferred'],
  [SCAM_FIELDS.accountCompromised]: ['not_compromised', 'compromised'],
};

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const includesPhrase = (text, phrase) => new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(phrase)}(?:$|[^a-z0-9])`).test(text);

function patternMatchesDetail(clause, candidate, field) {
  const scope = field === SCAM_FIELDS.transferAmount
    ? clause.matchAll(amountCue).next().value?.[0] : clause;
  return Boolean(scope && includesPhrase(scope, candidate));
}

function currencyCode(value) {
  if (/^(?:s\$|sgd|singapore)/.test(value)) return 'SGD';
  if (/^(?:us\$|usd|us |american)/.test(value)) return 'USD';
  return 'AUD';
}

function transferAssertion(clause) {
  if (otherTransfer.test(clause) || reportedTransfer.test(clause) || conditionalTransfer.test(clause)) return null;
  if (noTransfer.test(clause)) return 'not_transferred';
  const explicit = transfer.exec(clause);
  if (sentAmount.test(clause) || explicit && (
    payer.test(clause.slice(0, explicit.index)) || /^i did transfer\b/.test(explicit[0]) ||
    /^money /.test(explicit[0]) && ownedPayment.test(clause)
  )) return 'transferred';
  return null;
}

function callerCompromise(clause, exposure) {
  if (!exposure.groups?.credential) return directExposure.test(clause);
  if (exposure.groups.credential === 'pin' && /\b(?:map|location)\b/.test(clause)) return false;
  const prefix = clause.slice(0, exposure.index);
  if (payer.test(prefix)) return true;
  const priorTransfer = /^(.*?)\s*,?\s+\b(?:and|then|so|but)\s+$/.exec(prefix);
  return priorTransfer && transferAssertion(priorTransfer[1]) !== null;
}

export function validateScamFact({ field, value, text, context, contextRanges, uncertain = false, answerField, correctingAmount = false }) {
  if (typeof value !== 'string' || typeof text !== 'string' || !text.trim()) return null;
  const { exact, conversation } = callerAssertionEvidence({ text, context, contextRanges }, { omitReportedClaims: true });
  const captured = normalise(exact);
  const utterance = conversation.replace(/[’‘]/g, "'");
  const candidate = normalise(value);
  const assertions = scamClauses(utterance);
  const clauses = assertions.map(clause => normalise(clause.text));
  const rawUtterance = context ?? text;
  const hasCredential = credentialNoun.test(rawUtterance);
  const scopedClauses = transferClauses(utterance, rawUtterance);
  const needsScopedEvidence = hasCredential || !rawUtterance.matchAll(unqualifiedAmountAdjunct).next().done;
  const containsEvidence = clause => contextRanges
    ? contextRanges.every(({ start, end }) => clause.start <= start && end <= clause.start + clause.text.length)
    : normalise(clause.text).includes(normalise(text));
  const suppliedScope = needsScopedEvidence ? scopedClauses.filter(containsEvidence) : scopedClauses;
  const suppliedTransferClauses = suppliedScope.map(transferText);
  const flags = (clause, hedged = false) => ({ uncertain: uncertain || hedged || uncertainWords.test(clause) });
  const openAnswer = !needsScopedEvidence && (field === answerField ||
    field === SCAM_FIELDS.transferCurrency && answerField === SCAM_FIELDS.transferAmount);
  const [answer, ...otherClauses] = clauses.filter(Boolean);
  const directDetail = pattern => openAnswer && pattern.test(candidate) && !otherClauses.length &&
    answer?.replace(/^(?:it was )?(?:about |approximately )?/, '') === candidate ? answer : null;
  const transferClause = scopedClauses.map(transferText).findLast(transferAssertion);
  const correctionSource = needsScopedEvidence ? scopedClauses.map(transferText).join('\n') : utterance;
  const correctionParts = correctionSource.split(correctionPhrase);
  const corrected = correctionParts.at(-1).split(negatedDetail)[0].replace(/^[\s,:]+/, '');
  const readbackCorrection = correctingAmount && transferAssertion(transferClause ?? '') !== 'not_transferred'
    ? scopedClauses.findLast(clause => correctionPhrase.test(transferText(clause))) : null;
  const correctionTail = readbackCorrection
    ? rawUtterance.slice(readbackCorrection.start + readbackCorrection.text.length).replace(/^[\s,.;]+(?:and\s+)?/i, '')
    : '';
  const correctedAmount = readbackCorrection && suppliedScope.includes(readbackCorrection) &&
    !credentialReference.test(normalise(correctionTail)) &&
    standaloneAmountCorrection.exec(transferText(readbackCorrection).split(negatedDetail)[0].replace(/[, ]+$/, ''))?.[1];
  const mentionsDetail = clause => patternMatchesDetail(clause, candidate, field);
  const supportedDetail = pattern => {
    if (!pattern.test(candidate) || !includesPhrase(captured, candidate) ||
        transferAssertion(transferClause ?? '') === 'not_transferred') return null;
    if (hasCredential) {
      if (correctionParts.length > 1 && !includesPhrase(normalise(corrected), candidate)) return null;
      return suppliedTransferClauses.findLast(clause => mentionsDetail(clause) &&
        transferAssertion(clause) === 'transferred');
    }
    return (correctionParts.length > 1 ? transferClauses(corrected).map(transferText) : suppliedTransferClauses)
      .findLast(clause => mentionsDetail(clause) &&
      (transferAssertion(clause) === 'transferred' || paymentDetail.test(clause) ||
        correctionParts.length > 1 && (/^it was\b/.test(clause) || transferAssertion(transferClause ?? '') === 'transferred')));
  };

  switch (field) {
    case SCAM_FIELDS.transferStatus:
      if (transferClause && transferAssertion(transferClause) === candidate && suppliedScope.some(({ sharedSubject }) =>
        splitClauses(exact).some(clause => transferAssertion(sharedSubject ? `i ${clause}` : clause) === candidate))) {
        return { value: candidate, ...flags(transferClause) };
      }
      return null;
    case SCAM_FIELDS.accountCompromised: {
      const clause = clauses.findLast(clause => accountDenial(clause) || compromise(clause));
      if (!clause || !captured || !clause.includes(captured) && !captured.includes(clause) ||
          reportedExposure.test(clause)) return null;
      const denied = Boolean(accountDenial(clause));
      if (!denied && !callerCompromise(clause, compromise(clause))) return null;
      return candidate === (denied ? 'not_compromised' : 'compromised')
        ? { value: candidate, ...flags(clause, denied && accountDenialHedge.test(clause)) } : null;
    }
    case SCAM_FIELDS.transferTiming: {
      const clause = supportedDetail(timeExpression) || directDetail(timeExpression);
      return clause ? { value: candidate, ...flags(clause) } : null;
    }
    case SCAM_FIELDS.transferAmount: {
      const clause = supportedDetail(amountExpression) || directDetail(amountExpression) ||
        (correctedAmount === candidate && includesPhrase(captured, candidate) ? correctedAmount : null) ||
        (openAnswer && /^[1-9]\d{0,5}(?:\.\d{1,2})?$/.test(candidate) && candidate === captured && suppliedTransferClauses.includes(candidate)
          ? candidate : null);
      return clause ? { value: candidate, ...flags(clause), affectsRouting: false } : null;
    }
    case SCAM_FIELDS.transferMethod:
    case SCAM_FIELDS.transferCurrency:
    case SCAM_FIELDS.contactChannel:
    case SCAM_FIELDS.claimedIdentity:
    case SCAM_FIELDS.records: {
      const patterns = {
        [SCAM_FIELDS.transferMethod]: methodCue,
        [SCAM_FIELDS.transferCurrency]: currencyCue,
        [SCAM_FIELDS.contactChannel]: contactCue,
        [SCAM_FIELDS.claimedIdentity]: identityCue,
        [SCAM_FIELDS.records]: recordsCue,
      };
      const transferScoped = field === SCAM_FIELDS.transferMethod || field === SCAM_FIELDS.transferCurrency;
      const matches = clause => [...clause.matchAll(patterns[field])].some(match => normalise(match[1] ?? match[0]) === candidate);
      const contactField = field === SCAM_FIELDS.contactChannel || field === SCAM_FIELDS.claimedIdentity;
      const requiresScope = transferScoped || hasCredential;
      const scope = requiresScope ? suppliedScope.findLast(excerpt => matches(transferText(excerpt)))
        : contactField ? assertions.findLast(excerpt => containsEvidence(excerpt) && matches(transferText(excerpt))) : null;
      const clause = requiresScope || contactField ? scope && transferText(scope) : clauses.findLast(matches);
      if (!clause || captured !== candidate) return null;
      const amountCurrency = field === SCAM_FIELDS.transferCurrency && correctedAmount &&
        [...correctedAmount.matchAll(currencyCue)].some(match => normalise(match[0]) === candidate);
      if (transferScoped && hasCredential && !amountCurrency && transferAssertion(clause) !== 'transferred') return null;
      if (transferScoped && !amountCurrency && transferAssertion(clause) !== 'transferred' && clause !== supportedDetail(new RegExp('^' + escapeRegExp(candidate) + '$')) &&
          !openAnswer && !paymentDetail.test(clause)) return null;
      if (field === SCAM_FIELDS.contactChannel && !scamContact.test(clause)) return null;
      const value = field === SCAM_FIELDS.transferCurrency ? currencyCode(candidate) : candidate;
      const report = contactField && boundContactReport(scope);
      const supportedReport = report && containsEvidence(report) && matches(normalise(report.text));
      if (field === SCAM_FIELDS.claimedIdentity && scopedIdentity.test(clause) && !supportedReport) return null;
      const hedged = supportedReport && hedgesContactReport(report, utterance, field);
      return { value, ...flags(clause, hedged), affectsRouting: false };
    }
    default:
      return null;
  }
}

function confirmed(ledger, field) {
  const fact = ledger.get(field);
  return fact?.status === 'confirmed' && fact.evidence?.length ? fact : null;
}

function evidenceFrom(...facts) {
  const unique = new Map();
  for (const fact of facts) {
    for (const span of fact?.evidence ?? []) unique.set(JSON.stringify([span.eventId, span.start, span.end]), span);
  }
  return [...unique.values()];
}

function resolveReply(ledger, evidence, review, speechStartMs) {
  const resolved = ledger.resolveEvidence(evidence);
  const latest = latestCallerStream(ledger.snapshot().fragments);
  if (!resolved || resolved.hasGap || !latest || resolved.evidence.length !== latest.length) return null;
  const complete = latest.every((fragment, index) => {
    const span = resolved.evidence[index];
    return span.eventId === fragment.eventId && span.start === 0 && span.end === fragment.text.length &&
      !review.priorEventIds.has(fragment.eventId) &&
      (!Number.isFinite(review.offsetMs) || (speechStartMs ?? fragment.offsetMs) >= review.offsetMs);
  });
  return complete ? resolved : null;
}

const approvedReply = /^(?:yes|(?:(?:yes )?(?:that(?:'s| is)|that summary is|the summary is) (?:right|correct|accurate))|correct|right|accurate|i confirm)[.!]?$/;
const rejectedReply = /^(?:no(?: that(?:'s| is) (?:wrong|incorrect))?|incorrect|wrong|that's (?:wrong|incorrect)|that is (?:wrong|incorrect))[.!]?$/;
const replyText = text => normalise(text).replace(/[,\u2014]/g, '').replace(/ +/g, ' ');

const offerId = 'scam-offer-report-draft';

function captureFacts(ledger, current, answerField) {
  const text = callerAssertions(current.text, { omitReportedClaims: true });
  let correctingAmount = false;
  const propose = (field, value, start, end) => {
    const evidence = current.evidence(start, end);
    const previous = confirmed(ledger, field);
    const explicitCorrection = correction.test(text);
    return ledger.propose({ field, value, evidence, correction: explicitCorrection }, input => {
      const verified = validateScamFact({ ...input, answerField, correctingAmount });
      if (!verified || previous && previous.value !== verified.value &&
          (verified.uncertain || exposureConflict.test(text))) return null;
      return verified;
    }).ok;
  };

  const clauses = scamClauses(text.replace(/[’‘]/g, "'")).filter(clause => clause.text.trim()).reverse().map(clause => {
    const denial = accountDenial(clause.text);
    return { ...clause, exposure: denial ?? compromise(clause.text), denied: Boolean(denial) };
  });
  const transferExcerpts = transferClauses(text.replace(/[’‘]/g, "'"), current.text).reverse();
  let transferStart;
  for (const excerpt of transferExcerpts) {
    const start = excerpt.start + excerpt.text.length - excerpt.text.trimStart().length;
    if (excerpt.text.trim() && binaryValues[SCAM_FIELDS.transferStatus].some(value =>
      propose(SCAM_FIELDS.transferStatus, value, start, start + excerpt.text.trim().length))) {
      transferStart = start;
      break;
    }
  }

  for (const { start: offset, exposure, denied } of clauses) {
    if (!exposure) continue;
    const end = offset + exposure.index + exposure[0].length;
    const credential = exposure.groups?.credential;
    const start = credential ? end - credential.length : offset + exposure.index;
    const value = denied ? 'not_compromised' : 'compromised';
    if (propose(SCAM_FIELDS.accountCompromised, value, start, end)) break;
  }

  const scan = (field, pattern, trimPrefix = false, excerpt = text, at = 0) => {
    for (const match of [...excerpt.matchAll(pattern)].reverse()) {
      const value = match[1] ?? match[0];
      const offset = at + match.index + match[0].lastIndexOf(value);
      const words = value.split(' ');
      while (words.length) {
        const candidate = words.join(' ');
        const start = offset + value.length - candidate.length;
        if (propose(field, candidate, start, start + candidate.length)) return { candidate, start };
        if (!trimPrefix) break;
        words.shift();
      }
    }
  };
  scan(SCAM_FIELDS.contactChannel, contactCue);
  scan(SCAM_FIELDS.claimedIdentity, identityCue);
  scan(SCAM_FIELDS.records, recordsCue);
  if (confirmed(ledger, SCAM_FIELDS.transferStatus)?.value !== 'transferred') return;
  correctingAmount = Boolean(confirmed(ledger, SCAM_FIELDS.transferAmount));
  const scanTransfer = (field, pattern, trimPrefix) => {
    for (const { text: excerpt, start } of transferExcerpts) {
      const result = scan(field, pattern, trimPrefix, excerpt, start);
      if (result) return result;
    }
  };
  scanTransfer(SCAM_FIELDS.transferTiming, timingCue, true);
  const amount = scanTransfer(SCAM_FIELDS.transferAmount, amountCue, true);
  if (!amount && answerField === SCAM_FIELDS.transferAmount) {
    scanTransfer(SCAM_FIELDS.transferAmount, /^\s*([1-9]\d{0,5}(?:\.\d{1,2})?)\.?\s*$/g);
  }
  scanTransfer(SCAM_FIELDS.transferMethod, methodCue);
  if (amount) scan(SCAM_FIELDS.transferCurrency, currencyCue, false, amount.candidate, amount.start);
  return transferStart;
}

function captureReply(ledger, field, value, evidence) {
  ledger.propose({ field, value, evidence, uncertain: value === 'unknown' }, () => ({
    value, affectsRouting: Boolean(binaryValues[field]),
  }));
}

export function createScamIntake(ledger, { offerDraft = true, tamilDemo = false } = {}) {
  const playbackState = new Map();
  const questionRetries = new Set();
  let bankStatus = 'not-required';
  let bankAttempt = 1;
  let bankInterruption;
  let bankEvidence = [];
  let offerSuperseded = false;
  let tamil = false;
  let clarifyTransfer = false;
  let retryUnclearTransfer = false;
  let consent;
  let consentEvidence = [];
  let draft = null;
  let draftRevision = 0;
  let review = null;
  let readyEvidence = null;
  let intentResumptions = 0;
  let scamShieldId = 'scamshield-check';

  const bankSpeechId = () => bankAttempt === 1 ? bankId : `${bankId}:attempt-${bankAttempt}`;
  const status = id => ({
    started: 'playing', completed: 'played', interrupted: 'unavailable', stalled: 'unavailable',
  })[playbackState.get(id)] ?? 'pending';

  function refresh() {
    const transferFact = confirmed(ledger, SCAM_FIELDS.transferStatus);
    const isTransfer = transferFact?.value === 'transferred';
    const timing = isTransfer ? confirmed(ledger, SCAM_FIELDS.transferTiming) : null;
    const amount = isTransfer ? confirmed(ledger, SCAM_FIELDS.transferAmount) : null;
    const method = isTransfer ? confirmed(ledger, SCAM_FIELDS.transferMethod) : null;
    const account = confirmed(ledger, SCAM_FIELDS.accountCompromised);
    const isCompromised = account?.value === 'compromised';
    const triggers = [isTransfer ? transferFact : null, timing, isCompromised ? account : null];
    const shouldContactBank = isTransfer || isCompromised;

    if (shouldContactBank) {
      bankEvidence = evidenceFrom(...triggers);
      if (bankStatus === 'not-required') bankStatus = 'pending';
    } else {
      bankEvidence = [];
      if (bankStatus === 'pending') {
        bankAttempt += 1;
        bankStatus = 'not-required';
        bankInterruption = undefined;
      }
    }

    const { fields } = ledger.snapshot();
    const reportQuestion = isTransfer ? checklistQuestion(reportChecks, fields) : null;
    if (!offerDraft || !shouldContactBank || bankStatus !== 'completed' || consent !== 'accepted' || reportQuestion) {
      draft = null;
      review = null;
      readyEvidence = null;
      return { transferFact, account, shouldContactBank, reportQuestion };
    }

    const contact = confirmed(ledger, SCAM_FIELDS.contactChannel);
    const identity = confirmed(ledger, SCAM_FIELDS.claimedIdentity);
    const records = confirmed(ledger, SCAM_FIELDS.records);
    const currency = isTransfer ? confirmed(ledger, SCAM_FIELDS.transferCurrency) : null;
    const statements = [];
    if (isTransfer) {
      const via = method ? ` via ${displayValue(method.value)}` : '';
      statements.push(`You reported a money transfer${amount ? ` of ${displayValue(amount.value)}` : ''}${timing ? ` ${timing.value}` : ''}${via} in a suspected scam.`);
    }
    if (isCompromised) statements.push('You reported that your banking access or details may have been compromised.');
    if (contact) statements.push(`The person contacted you via ${displayValue(contact.value)}.`);
    if (identity) {
      const claimed = { 'my bank': 'your bank', 'bank staff': 'a bank', 'bank officer': 'a bank' }[identity.value]
        ?? displayValue(identity.value);
      statements.push(`The claimed identity was ${claimed}.`);
    }
    if (records) statements.push('You said you have supporting records.');
    const summary = statements.join(' ');
    const evidence = evidenceFrom(...triggers, amount, currency, method, contact, identity, records);
    const facts = JSON.stringify([summary, evidence, consentEvidence]);
    if (draft?.facts !== facts) {
      draftRevision += 1;
      review = null;
      readyEvidence = null;
    }
    draft = { facts, summary, evidence };
    return { transferFact, account, shouldContactBank, reportQuestion };
  }

  function decision() {
    const { transferFact, account, shouldContactBank, reportQuestion } = refresh();
    const { fields, routingRevision: revision } = ledger.snapshot();
    if (shouldContactBank && bankStatus !== 'completed') {
      if (bankInterruption) return null;
      return {
        kind: 'guidance', id: bankSpeechId(), revision,
        text: tamil ? tamilBankIntro + ' ' + bankText : bankText,
        evidence: bankEvidence, sources: bankSources, ruleVersion,
      };
    }

    if (draft && readyEvidence) {
      return {
        kind: 'guidance', id: `scam-report-ready-${draftRevision}`, revision: draftRevision,
        text: `Your reviewed report draft is ready. ${filingText}`,
        evidence: evidenceFrom(draft, { evidence: readyEvidence }), sources: reportSources, ruleVersion,
      };
    }

    if (draft && !review) {
      return question(`scam-report-review-${draftRevision}`, `Please check this report draft. ${draft.summary} Is that correct?`, draft.evidence, draftRevision, reportSources);
    }

    if (draft && review.rejected) {
      return question(`scam-report-correction-${draftRevision}`, 'What should I correct in the report draft?', review.rejectionEvidence, draftRevision, reportSources);
    }

    if (draft) return null;

    if (shouldContactBank) {
      if (!offerDraft || consent === 'declined') return null;
      if (!consent && offerSuperseded) return null;
      if (!consent) return question(offerId, 'Would you like help preparing a police report draft?', bankEvidence, revision);
      return reportQuestion ? question(reportQuestion.route, reportQuestion.text, consentEvidence, revision) : null;
    }

    const next = checklistQuestion(statusChecks, fields);
    const evidence = evidenceFrom(transferFact ?? fields[SCAM_FIELDS.transferStatus], account ?? fields[SCAM_FIELDS.accountCompromised]);
    if (next?.route === 'scam-check-transfer' && clarifyTransfer) {
      const clarificationId = retryUnclearTransfer ? 'scam-check-transfer:clarify:unclear' : 'scam-check-transfer:clarify';
      return { ...question(next.route, 'பணம் அனுப்பினீங்களா?', evidence, revision),
        id: questionRetries.has(clarificationId) ? clarificationId + ':retry-1' : clarificationId, retry: true };
    }
    if (next?.route === 'scam-check-transfer' && retryUnclearTransfer) {
      return { ...question(next.route, 'Just to confirm, did you send any money?', evidence, revision),
        id: 'scam-check-transfer:repeat', retry: true };
    }
    if (next) return question(next.route, next.text, evidence, revision);
    return {
      kind: 'guidance', id: scamShieldId, revision,
      text: 'You can call the ScamShield Helpline on 1799 for advice or to check whether this was a scam.',
      evidence, sources: [SCAM_SOURCES.helpline], ruleVersion,
    };
  }

  function question(id, text, evidence, revision, sources = []) {
    const retry = questionRetries.has(id);
    const attemptId = retry ? `${id}:fallback` : id;
    return {
      kind: 'question', id: intentResumptions ? `${attemptId}:resume-${intentResumptions}` : attemptId,
      questionId: id, retry,
      revision, text, evidence, sources, ruleVersion,
    };
  }

  function repeatBankGuidance() {
    if (bankStatus !== 'pending' || !bankInterruption) return false;
    bankAttempt += 1;
    bankInterruption = undefined;
    return true;
  }

  function playback({ id, questionId = id.replace(/:fallback$/, ''), state, offsetMs, reason, retry = false }) {
    const { shouldContactBank } = refresh();
    playbackState.set(id, state);
    if (id === bankSpeechId() && bankStatus === 'pending' && shouldContactBank) {
      if (state === 'interrupted' || state === 'stalled') {
        bankInterruption = { byCaller: reason === 'local_interruption' };
        return true;
      }
      if (state === 'completed') {
        bankStatus = 'completed';
        refresh();
      }
      return true;
    }

    const reviewId = `scam-report-review-${draftRevision}`;
    if (retry || state === 'interrupted' && reason === 'local_interruption' &&
        (questions[questionId] || questionId === offerId || questionId === reviewId)) questionRetries.add(questionId);

    if (state === 'completed' && draft && !review && questionId === reviewId) {
      review = {
        offsetMs,
        priorEventIds: new Set(ledger.snapshot().fragments.map(fragment => fragment.eventId)),
      };
      return true;
    }
    return id === scamShieldId || id === `scam-report-ready-${draftRevision}`;
  }

  function confirmDraft({ revision, evidence, speechStartMs }) {
    refresh();
    if (!draft || !review || review.rejected || readyEvidence || revision !== draftRevision) return false;
    const reply = resolveReply(ledger, evidence, review, speechStartMs);
    if (!reply) return false;
    const response = replyText(reply.text);
    if (rejectedReply.test(response)) {
      review.rejected = true;
      review.rejectionEvidence = reply.evidence;
      return true;
    }
    if (!approvedReply.test(response)) return false;
    readyEvidence = reply.evidence;
    return true;
  }

  function checkpointReply() {
    const before = decision();
    const saved = { consent, consentEvidence, offerSuperseded, tamil, clarifyTransfer, retryUnclearTransfer,
      draft, review: review && { ...review }, readyEvidence };
    return () => {
      ({ consent, consentEvidence, offerSuperseded, tamil, clarifyTransfer, retryUnclearTransfer,
        draft, readyEvidence } = saved);
      review = saved.review && { ...saved.review };
      return before;
    };
  }

  function receive(current, { before = decision(), question: delivered, canConfirmDraft, speechStartMs, answeringQuestion, classifyUnclear } = {}) {
    const questionId = delivered?.questionId;
    const text = normalise(callerAssertions(current.text));
    const evidence = current.evidence();
    const reply = binaryReply.exec(text) ?? (unknownReply.test(text) ? 'unknown' : null);
    const field = questions[questionId]?.field;
    const consentText = callerAssertions(current.text, { omitReportedClaims: true });
    const request = callerClauses(consentText).map(({ text }) => normalise(text)).findLast(clause =>
      !/\b(?:asked|wondered) (?:me )?(?:if|whether)\b/.test(clause) &&
      (negativeDraft.test(clause) || !uncertainWords.test(clause) && requestDraft.test(clause)));
    const firstRequest = request && (negativeDraft.test(request) ? 'declined' : 'accepted');
    const currentOffer = questionId === offerId && before?.id === delivered.id;
    if (answeringQuestion && !currentOffer && before?.questionId === offerId) offerSuperseded = true;
    const optedIn = firstRequest ?? (currentOffer && reply && reply !== 'unknown'
      ? reply.groups.yes ? 'accepted' : 'declined' : undefined);
    if (optedIn) {
      consent = optedIn;
      consentEvidence = ledger.resolveEvidence(evidence)?.evidence ?? [];
    }
    const answerField = field && before?.id === delivered.id ? field : undefined;
    if (/\p{Script=Tamil}{2,}|\bin Tamil\b/iu.test(consentText)) tamil = true;
    if (/\bin English\b/i.test(consentText) || !/\p{Script=Tamil}/u.test(consentText) &&
        /\b(?:I|we|my|our|please|can you|should|did|what|how)\b/i.test(consentText)) tamil = false;
    if (answerField === SCAM_FIELDS.transferStatus && (tamilFear.test(consentText) ||
        tamilDemo && /^(?:and )?(?:i(?:'m| am| feel) )(?:(?:really|very|so) )?(?:scared|afraid)[.! ]*$/i.test(consentText.trim()))) {
      clarifyTransfer = true;
      if (tamilDemo) tamil = true;
    }
    const priorRevision = ledger.snapshot().revision;
    const englishTransferStart = !reply ? captureFacts(ledger, current, answerField) : undefined;
    const facts = tamilScamFacts(consentText, answerField === SCAM_FIELDS.transferStatus,
      answerField === SCAM_FIELDS.transferTiming, englishTransferStart);
    if (facts.length) {
      for (const { field, value, start, end } of facts) {
        ledger.propose({ field, value, evidence: current.evidence(start, end) }, ({ text, hasGap }) =>
          !hasGap && text === consentText.slice(start, end) && { value, affectsRouting: field === SCAM_FIELDS.transferStatus });
      }
      if (confirmed(ledger, SCAM_FIELDS.transferStatus)?.value === 'transferred') offerSuperseded = true;
    }
    if (answerField && reply && (binaryValues[field] || reply === 'unknown')) {
      const value = reply === 'unknown' ? 'unknown' : binaryValues[field][reply.groups.yes ? 1 : 0];
      captureReply(ledger, field, value, evidence);
      return true;
    }

    const draftAtReply = draftRevision;
    if (canConfirmDraft && questionId === `scam-report-review-${draftAtReply}` &&
        confirmDraft({ revision: draftAtReply, evidence, speechStartMs })) return true;
    if (bankRepeatRequest.test(text) || bankInterruption?.byCaller &&
        correctionPhrase.test(text) && ledger.snapshot().revision !== priorRevision) repeatBankGuidance();
    const tamilQuestion = /^scam-check-transfer:clarify(?::retry-1)?$/.test(delivered?.id ?? '');
    if ((classifyUnclear && (!clarifyTransfer || tamilQuestion) || tamilDemo && tamilQuestion) &&
        answerField === SCAM_FIELDS.transferStatus && !answeringQuestion &&
        !confirmed(ledger, SCAM_FIELDS.transferStatus) && !retryUnclearTransfer) {
      if (classifyUnclear) return 'classify-transfer';
      retryUnclearTransfer = true;
      tamil = true;
      return true;
    }
    return Boolean(facts.length || currentOffer && optedIn);
  }

  function snapshot() {
    const { shouldContactBank } = refresh();
    return {
      bank: {
        id: bankSpeechId(),
        status: shouldContactBank && bankStatus === 'completed' ? 'advice-delivered'
          : shouldContactBank ? 'advice-pending' : 'not-required',
        text: bankText, evidence: bankEvidence, sources: bankSources, ruleVersion,
      },
      reportDraft: draft && {
        revision: draftRevision,
        status: readyEvidence ? 'ready' : review ? (review.rejected ? 'needs-correction' : 'awaiting-confirmation') : 'awaiting-review',
        summary: draft.summary, evidence: draft.evidence, confirmationEvidence: readyEvidence ?? [],
        sources: reportSources, filingInstruction: filingText,
      },
    };
  }

  function project(next = decision()) {
    const { bank, reportDraft } = snapshot();
    const evidenceLedger = ledger.snapshot();
    const transferFact = confirmed(ledger, SCAM_FIELDS.transferStatus);
    const details = projectChecklistFields(groups.map(({ label, entries }) => ({
      label,
      rows: entries.filter(entry => label !== 'Transfer' || transferFact?.value === 'transferred' ||
        entry.field === SCAM_FIELDS.transferStatus).map(entry => ({
        ...entry, format: displayValue,
      })),
    })), evidenceLedger);

    const officialSources = sources => sources.map(source => ({ ...source, ruleVersion }));
    const action = ({ id, evidence, text, sources }, title, tone) => ({
      title, text, sources: officialSources(sources), evidence, speechId: id,
      playbackStatus: status(id), ...(tone && { tone }),
    });
    const nextSteps = [];
    if (bank.status !== 'not-required') nextSteps.push({
      ...action(bank, 'Contact your bank first', 'amber'),
      transcriptFlag: { tone: 'amber', label: 'Contact your bank first', speechId: bank.id },
    });
    const ready = reportDraft?.status === 'ready';
    if (ready) {
      nextSteps.push(action(next ?? decision(), 'File the police report'));
    } else if (reportDraft) {
      const title = {
        'needs-correction': 'Draft needs correction', 'awaiting-confirmation': 'Draft awaiting confirmation',
        'awaiting-review': 'Draft awaiting readback',
      }[reportDraft.status];
      nextSteps.push({
        title, text: reportDraft.summary, sources: [], evidence: reportDraft.evidence, draftRevision: reportDraft.revision,
      });
    } else if (next?.id === scamShieldId) {
      nextSteps.push(action(next, 'Check with ScamShield'));
    }

    const guidancePlayed = bank.status === 'advice-delivered' || next?.id === scamShieldId && status(next.id) === 'played';
    return {
      intent: 'Suspected scam', urgency: 'Routine', details, nextSteps,
      outcome: ready ? { status: 'draft-ready', label: 'Draft ready', reportSubmitted: false }
        : guidancePlayed ? { status: 'guidance-given', label: 'Guidance given', reportSubmitted: false } : null,
    };
  }

  function deactivate(speech) {
    intentResumptions += 1;
    questionRetries.clear();
    offerSuperseded = false;
    if (speech?.id === bankSpeechId() && bankStatus === 'pending') {
      bankAttempt += 1;
      bankInterruption = undefined;
    }
    if (speech?.id === scamShieldId) scamShieldId = `scamshield-check:resume-${intentResumptions}`;
    if (!readyEvidence && review && !review.rejected) review = null;
  }

  function resolveTransferClassification(current, result) {
    const evidence = typeof result?.evidence === 'string' ? result.evidence.trim() : '';
    const assertions = callerAssertions(current.text, { omitReportedClaims: true });
    const start = evidence ? assertions.indexOf(evidence) : -1;
    const denied = /^(?:no(?:pe)?\b|இல்லை)|அனுப்பல|\b(?:didn't|did not|never|haven't|have not) (?:send|transfer|pay)\b/iu;
    const affirmative = /^(?:affirmative\b|yes\b|ஆமா|ஆம்)/iu;
    const evidenceClause = callerClauses(assertions).find(clause => clause.start <= start && start < clause.end);
    if (result?.action === 'denied' && evidenceClause && !evidenceClause.question &&
        denied.test(evidence) && !uncertainWords.test(evidenceClause.text) &&
        !/\b(?:he|she|they|you|someone|somebody) (?:didn't|did not|never|hadn't|haven't)\b/iu.test(evidenceClause.text)) {
      captureReply(ledger, SCAM_FIELDS.transferStatus, 'not_transferred', current.evidence(start, start + evidence.length));
    } else if (result?.action === 'confirmed' && evidenceClause && !evidenceClause.question &&
        affirmative.test(evidence) && affirmative.test(assertions.trim()) && !uncertainWords.test(assertions) &&
        !/\b(?:no|not|never|said|told|maybe|if)\b|அனுப்பல|இல்லை|சொன்ன/iu.test(current.text)) {
      captureReply(ledger, SCAM_FIELDS.transferStatus, 'transferred', current.evidence(start, start + evidence.length));
      offerSuperseded = true;
    } else if (!clarifyTransfer && (result?.language === 'ta' ||
        result?.language !== 'en' && (tamil || tamilDemo))) {
      clarifyTransfer = true;
      tamil = true;
    } else {
      retryUnclearTransfer = true;
      if (clarifyTransfer) tamil = true;
    }
  }

  function retryTamilQuestion(id) {
    if (!/^scam-check-transfer:clarify(?::unclear)?$/.test(id) || questionRetries.has(id)) return false;
    questionRetries.add(id);
    return true;
  }
  return { checkpointReply, decision, playback, confirmDraft, repeatBankGuidance, receive, snapshot, project, deactivate, resolveTransferClassification, retryTamilQuestion };
}

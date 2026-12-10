import { latestCallerStream } from './spf-evidence.js';
import { callerAssertionEvidence, callerClauses } from './spf-caller-text.js';

export const SCAM_FIELDS = Object.freeze({
  transferStatus: 'transferStatus',
  transferTiming: 'transferTiming',
  accountCompromised: 'accountCompromised',
  transferAmount: 'transferAmount',
});

const ruleVersion = 'spf-scam-2026-12-10';
const source = (id, label, url) => Object.freeze({ id, label, url, verifiedOn: '2026-12-10' });

export const SCAM_SOURCES = Object.freeze({
  response: source('scamshield-response', 'ScamShield · What to do if you have been scammed', 'https://www.scamshield.gov.sg/i-have-been-scammed/'),
  bank: source('scamshield-bank-hotlines', 'ScamShield · Bank anti-scam hotlines', 'https://www.scamshield.gov.sg/bank-s-anti-scam-hotline/'),
  report: source('spf-police-report', 'SPF · Lodge a police report', 'https://www.police.gov.sg/e-services/lodge-police-report/'),
  reportDetails: source('scamshield-report-details', 'ScamShield · What to include in a police report', 'https://www.scamshield.gov.sg/important-information-for-police-report/'),
  helpline: source('scamshield-helpline', 'ScamShield · 24/7 helpline', 'https://www.scamshield.gov.sg/check-for-scams/scamshield-helpline/'),
});

const bankId = 'scam-bank-first';
const bankText = 'Call your bank immediately using its official fraud hotline. Ask them to secure your account and stop any further loss.';
const filingText = 'You still need to file the report through the Singapore Police Force website or at a Neighbourhood Police Centre or Post.';
const bankSources = Object.freeze([SCAM_SOURCES.response, SCAM_SOURCES.bank]);
const reportSources = Object.freeze([SCAM_SOURCES.report, SCAM_SOURCES.reportDetails]);

const normalise = text => text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const transfer = /\b(?:transferred|i did transfer\b|paid|wired|paynowed|lost (?:my )?money|sent (?:them |the scammer )?(?:money\b|(?:s?\$|sgd ?)\s*\d|\d[\d,.]* (?:singapore )?dollars?\b|(?:the|my) (?:money|payment))|made (?:a |the )?(?:bank )?(?:transfer|payment)|money (?:went through|left (?:my |the )?account))/;
const noTransfer = /\b(?:(?:did(?: not|n't)|never|haven't|have not)\s+(?:actually\s+|yet\s+)?(?:transfer(?:red)?|send|sent|pay|paid|lose|lost|make (?:a |the )?(?:transfer|payment))|no (?:money|payment|transfer)(?: was)? (?:sent|made|lost)|(?:transfer|payment) (?:did(?: not|n't) go through|failed))\b/;
const otherTransfer = /\b(?:he|she|they|someone|somebody|you|(?:my|the) (?:friend|scammer|caller))\s+(?:(?:has|had|just|already)\s+)*(?:transferred|paid|wired|paynowed|lost|sent|made)\b/;
const compromised = /\b(?:account (?:is |was |has been )?(?:compromised|hacked)|(?:shared|gave|entered|disclosed)\b.{0,50}\b(?:bank(?:ing)? (?:details|credentials|password|login)|card (?:details|number)|pin|otp|one[ -]time (?:password|code))\b|unauthori[sz]ed (?:transaction|payment|transfer))\b/;
const noCompromise = /\b(?:(?:did(?: not|n't)|never|haven't|have not)\s+(?:share|give|enter|disclose)\b.{0,50}\b(?:bank(?:ing)? (?:details|credentials|password|login)|card (?:details|number)|pin|otp|one[ -]time (?:password|code))\b|account (?:is|was|has) not (?:been )?(?:compromised|hacked))\b/;
const timeWords = 'a few|a couple of|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|half an|an|a|\\d{1,3}';
const timeExpression = new RegExp(`^(?:just now|today|yesterday|this (?:morning|afternoon|evening)|last (?:night|week|month)|earlier today|(?:${timeWords}) (?:minutes?|hours?|days?|weeks?|months?) ago|(?:around |at )?\\d{1,2}(?::[0-5]\\d)? ?(?:a\\.?m\\.?|p\\.?m\\.?))$`);
const amountNumber = '(?:[1-9]\\d{0,5}|[1-9]\\d{0,2}(?:,\\d{3}){1,2})(?:\\.\\d{1,2})?|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a|hundred|thousand|and)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and)){0,7}';
const amountExpression = new RegExp(`^(?:(?:sgd ?|s?\\$ ?)(?:${amountNumber})|(?:${amountNumber}) (?:singapore )?dollars?|(?:${amountNumber}) sgd)$`);
const uncertainWords = /\b(?:might have|may have|could have|maybe|possibly|not sure|unsure|i think|i don't know|i do not know|what if|if i)\b/;

const splitClauses = text => callerClauses(text).filter(clause => !clause.question).map(clause => normalise(clause.text));
const sentAmount = new RegExp(`\\bi (?:have |had |just |already )*sent (?:them |the scammer )?(?:${amountNumber}) (?:singapore )?dollars?\\b`);
const correctionPhrase = /\b(?:i mean|make that)\b|(?:^|[,.;]\s*)(?:sorry|actually|correction|no(?=,))\b/i;
const negatedDetail = /\b(?:not|rather than|instead of)\s+(?=(?:sgd\b|s?\$|\d|today\b|yesterday\b|last\b))/i;

const includesPhrase = (text, phrase) => new RegExp(`(?:^|[^a-z0-9])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`).test(text);

export function validateScamFact({ field, value, text, context, contextRanges, uncertain = false }) {
  if (typeof value !== 'string' || typeof text !== 'string' || !text.trim()) return null;
  const { exact, conversation } = callerAssertionEvidence({ text, context, contextRanges }, { omitReportedClaims: true });
  const captured = normalise(exact);
  const utterance = conversation.replace(/[’‘]/g, "'");
  const candidate = normalise(value);
  const clauses = splitClauses(utterance);
  const flags = clause => ({ uncertain: uncertain || uncertainWords.test(clause) });
  const selectedClause = pattern => clauses.findLast(clause => pattern.test(clause));
  const transferAssertion = clause => !otherTransfer.test(clause) && (
    noTransfer.test(clause) ? 'not_transferred' : (transfer.test(clause) || sentAmount.test(clause)) ? 'transferred' : null
  );
  const transferClause = clauses.findLast(transferAssertion);
  const correctionParts = utterance.split(correctionPhrase);
  const corrected = correctionParts.at(-1).split(negatedDetail)[0];
  const supportedDetail = (pattern) => (
    pattern.test(candidate) && includesPhrase(captured, candidate) &&
    transferAssertion(transferClause ?? '') !== 'not_transferred' &&
    splitClauses(corrected).findLast(clause => includesPhrase(clause, candidate) &&
      (transferAssertion(clause) === 'transferred' || /\b(?:the (?:amount|transfer|payment) (?:was|went through)|it was)\b/.test(clause) ||
        correctionParts.length > 1 && transferAssertion(transferClause ?? '') === 'transferred'))
  );

  switch (field) {
    case SCAM_FIELDS.transferStatus:
      if (transferClause && transferAssertion(transferClause) === candidate && splitClauses(exact).some(clause => transferAssertion(clause) === candidate)) {
        return { value: candidate, ...flags(transferClause) };
      }
      return null;
    case SCAM_FIELDS.accountCompromised:
      if (candidate === 'compromised' && splitClauses(exact).some(clause => compromised.test(clause)) && !selectedClause(noCompromise)) {
        return { value: candidate, ...flags(selectedClause(compromised)) };
      }
      if (candidate === 'not_compromised' && splitClauses(exact).some(clause => noCompromise.test(clause))) {
        return { value: candidate, ...flags(selectedClause(noCompromise)) };
      }
      return null;
    case SCAM_FIELDS.transferTiming: {
      const clause = supportedDetail(timeExpression);
      return clause ? { value: candidate, ...flags(clause) } : null;
    }
    case SCAM_FIELDS.transferAmount: {
      const clause = supportedDetail(amountExpression);
      return clause ? { value: candidate, ...flags(clause), affectsRouting: false } : null;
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

export function createScamIntake(ledger) {
  let bankStatus = 'not-required';
  let bankAttempt = 1;
  let interruptedBankRevision;
  let bankEvidence = [];
  let draft = null;
  let draftRevision = 0;
  let review = null;
  let readyEvidence = null;

  const bankSpeechId = () => bankAttempt === 1 ? bankId : `${bankId}:attempt-${bankAttempt}`;

  function refresh() {
    const transferFact = confirmed(ledger, SCAM_FIELDS.transferStatus);
    const isTransfer = transferFact?.value === 'transferred';
    const timing = isTransfer ? confirmed(ledger, SCAM_FIELDS.transferTiming) : null;
    const amount = isTransfer ? confirmed(ledger, SCAM_FIELDS.transferAmount) : null;
    const account = confirmed(ledger, SCAM_FIELDS.accountCompromised);
    const isCompromised = account?.value === 'compromised';
    const triggers = [isTransfer ? transferFact : null, timing, isCompromised ? account : null];
    const shouldContactBank = isTransfer || isCompromised;

    if (shouldContactBank) {
      bankEvidence = evidenceFrom(...triggers);
      if (bankStatus === 'not-required') bankStatus = 'pending';
    } else if (bankStatus === 'pending') {
      bankStatus = 'not-required';
      bankEvidence = [];
    }

    if (!shouldContactBank || bankStatus !== 'completed') {
      draft = null;
      review = null;
      readyEvidence = null;
      return { transferFact, account, shouldContactBank };
    }

    const statements = [];
    if (isTransfer) {
      statements.push(`You reported a money transfer${amount ? ` of ${amount.value}` : ''}${timing ? ` ${timing.value}` : ''} in a suspected scam.`);
    }
    if (isCompromised) statements.push('You reported that your banking access or details may have been compromised.');
    const summary = statements.join(' ');
    const evidence = evidenceFrom(...triggers, amount);
    if (draft?.summary !== summary) {
      draftRevision += 1;
      review = null;
      readyEvidence = null;
    }
    draft = { summary, evidence };
    return { transferFact, account, shouldContactBank };
  }

  function decision() {
    const { transferFact, account, shouldContactBank } = refresh();
    const { revision: evidenceRevision, routingRevision: revision } = ledger.snapshot();
    if (shouldContactBank && bankStatus !== 'completed') {
      if (interruptedBankRevision !== undefined) {
        if (interruptedBankRevision === evidenceRevision) return null;
        bankAttempt += 1;
        interruptedBankRevision = undefined;
      }
      return { kind: 'guidance', id: bankSpeechId(), revision, text: bankText, evidence: bankEvidence, sources: bankSources, ruleVersion };
    }

    if (draft && readyEvidence) {
      return {
        kind: 'guidance', id: `scam-report-ready-${draftRevision}`, revision: draftRevision,
        text: `Your reviewed report draft is ready. ${filingText}`,
        evidence: evidenceFrom(draft, { evidence: readyEvidence }), sources: reportSources, ruleVersion,
      };
    }

    if (draft && !review) {
      return {
        kind: 'question', id: `scam-report-review-${draftRevision}`, revision: draftRevision,
        text: `Please check this report draft. ${draft.summary} Is that correct?`,
        evidence: draft.evidence, sources: reportSources, ruleVersion,
      };
    }

    if (draft && review.rejected) {
      return {
        kind: 'question', id: `scam-report-correction-${draftRevision}`, revision: draftRevision,
        text: 'What should I correct in the report draft?', evidence: review.rejectionEvidence,
        sources: reportSources, ruleVersion,
      };
    }

    if (draft) return null;

    if (transferFact?.value === 'not_transferred' && account?.value === 'not_compromised') {
      return {
        kind: 'guidance', id: 'scamshield-check', revision,
        text: 'You can call the ScamShield Helpline on 1799 for advice or to check whether this was a scam.',
        evidence: evidenceFrom(transferFact, account), sources: [SCAM_SOURCES.helpline], ruleVersion,
      };
    }

    const checkingAccount = transferFact?.value === 'not_transferred';
    return {
      kind: 'question', id: checkingAccount ? 'scam-check-account' : 'scam-check-transfer', revision,
      text: checkingAccount
        ? 'Was any bank account or card access compromised? Please share only whether it happened.'
        : 'Did you transfer any money?',
      evidence: evidenceFrom(transferFact, account), sources: [], ruleVersion,
    };
  }

  function repeatBankGuidance() {
    if (bankStatus !== 'pending' || interruptedBankRevision === undefined) return false;
    bankAttempt += 1;
    interruptedBankRevision = undefined;
    return true;
  }

  function playback({ id, state, offsetMs, reason }) {
    refresh();
    if (id === bankSpeechId() && bankStatus === 'pending') {
      if (state === 'interrupted' && reason === 'local_interruption') {
        interruptedBankRevision = ledger.snapshot().revision;
        return true;
      }
      if (state === 'completed') {
        bankStatus = 'completed';
        refresh();
        return true;
      }
      return false;
    }

    if (state !== 'completed' || !draft || review || id !== `scam-report-review-${draftRevision}`) return false;
    review = {
      offsetMs,
      priorEventIds: new Set(ledger.snapshot().fragments.map(fragment => fragment.eventId)),
    };
    return true;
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

  function snapshot() {
    refresh();
    return {
      bank: {
        id: bankSpeechId(),
        status: bankStatus === 'completed' ? 'advice-delivered' : bankStatus === 'pending' ? 'advice-pending' : bankStatus,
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

  return { decision, playback, confirmDraft, repeatBankGuidance, snapshot };
}

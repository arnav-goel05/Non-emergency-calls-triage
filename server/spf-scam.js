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
const transfer = /\b(?:transferred|paid|wired|paynowed|lost (?:my )?money|sent (?:them |the scammer )?(?:money|(?:s?\$|sgd ?)?\d|(?:the|my) (?:money|payment))|made (?:a |the )?(?:bank )?(?:transfer|payment)|money (?:went through|left (?:my |the )?account))/;
const noTransfer = /\b(?:(?:did(?: not|n't)|never|haven't|have not)\s+(?:actually\s+|yet\s+)?(?:transfer(?:red)?|send|sent|pay|paid|lose|lost|make (?:a |the )?(?:transfer|payment))|no (?:money|payment|transfer)(?: was)? (?:sent|made|lost)|(?:transfer|payment) (?:did(?: not|n't) go through|failed))\b/;
const compromised = /\b(?:account (?:is |was |has been )?(?:compromised|hacked)|(?:shared|gave|entered|disclosed)\b.{0,50}\b(?:bank(?:ing)? (?:details|credentials|password|login)|card (?:details|number)|pin|otp|one[ -]time (?:password|code))\b|unauthori[sz]ed (?:transaction|payment|transfer))\b/;
const noCompromise = /\b(?:(?:did(?: not|n't)|never|haven't|have not)\s+(?:share|give|enter|disclose)\b.{0,50}\b(?:bank(?:ing)? (?:details|credentials|password|login)|card (?:details|number)|pin|otp|one[ -]time (?:password|code))\b|account (?:is|was|has) not (?:been )?(?:compromised|hacked))\b/;
const timeWords = 'a few|a couple of|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|half an|an|a|\\d{1,3}';
const timeExpression = new RegExp(`^(?:just now|today|yesterday|this (?:morning|afternoon|evening)|last (?:night|week|month)|earlier today|(?:${timeWords}) (?:minutes?|hours?|days?|weeks?|months?) ago|(?:around |at )?\\d{1,2}(?::[0-5]\\d)? ?(?:a\\.?m\\.?|p\\.?m\\.?))$`);
const amountNumber = '(?:[1-9]\\d{0,5}|[1-9]\\d{0,2}(?:,\\d{3}){1,2})(?:\\.\\d{1,2})?|(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|a|hundred|thousand|and)(?:[ -](?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|and)){0,7}';
const amountExpression = new RegExp(`^(?:(?:sgd ?|s?\\$ ?)(?:${amountNumber})|(?:${amountNumber}) (?:singapore )?dollars?|(?:${amountNumber}) sgd)$`);
const uncertainWords = /\b(?:might have|may have|could have|maybe|possibly|not sure|unsure|i think|i don't know|i do not know|what if|if i)\b/;

const includesPhrase = (text, phrase) => new RegExp(`(?:^|[^a-z0-9])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^a-z0-9])`).test(text);

export function validateScamFact({ field, value, text, context, uncertain = false }) {
  if (typeof value !== 'string' || typeof text !== 'string' || !text.trim()) return null;
  const captured = normalise(text);
  const utterance = typeof context === 'string' ? normalise(context) : captured;
  const candidate = normalise(value);
  const flags = { uncertain: uncertain || uncertainWords.test(utterance) };

  switch (field) {
    case SCAM_FIELDS.transferStatus:
      if (candidate === 'transferred' && transfer.test(captured) && !noTransfer.test(utterance)) return { value: candidate, ...flags };
      if (candidate === 'not_transferred' && noTransfer.test(captured)) return { value: candidate, ...flags };
      return null;
    case SCAM_FIELDS.accountCompromised:
      if (candidate === 'compromised' && compromised.test(captured) && !noCompromise.test(utterance)) return { value: candidate, ...flags };
      if (candidate === 'not_compromised' && noCompromise.test(captured)) return { value: candidate, ...flags };
      return null;
    case SCAM_FIELDS.transferTiming:
      return timeExpression.test(candidate) && includesPhrase(captured, candidate)
        ? { value: candidate, ...flags }
        : null;
    case SCAM_FIELDS.transferAmount:
      return amountExpression.test(candidate) && includesPhrase(captured, candidate)
        ? { value: candidate, ...flags, affectsRouting: false }
        : null;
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

function resolveReply(ledger, evidence, review) {
  if (!Array.isArray(evidence) || evidence.length !== 1 || !evidence[0]) return null;
  const [{ eventId, start, end }] = evidence;
  const fragment = ledger.snapshot().fragments.find(item => item.eventId === eventId);
  if (!fragment || fragment.speaker !== 'caller' || review.priorEventIds.has(eventId)) return null;
  if (Number.isFinite(review.offsetMs) && (!Number.isFinite(fragment.offsetMs) || fragment.offsetMs < review.offsetMs)) return null;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > fragment.text.length) return null;
  return {
    span: { eventId, start, end, text: fragment.text.slice(start, end), offsetMs: fragment.offsetMs, streamId: fragment.streamId },
    response: replyText(fragment.text),
  };
}

const approvedReply = /^(?:yes(?: that(?:'s| is) (?:right|correct))?|correct|right|that's (?:right|correct)|that is (?:right|correct)|i confirm)[.!]?$/;
const rejectedReply = /^(?:no(?: that(?:'s| is) (?:wrong|incorrect))?|incorrect|wrong|that's (?:wrong|incorrect)|that is (?:wrong|incorrect))[.!]?$/;
const replyText = text => normalise(text).replace(/[,\u2014]/g, '').replace(/ +/g, ' ');

export function createScamIntake(ledger) {
  let bankStatus = 'not-required';
  let bankEvidence = [];
  let draft = null;
  let draftRevision = 0;
  let review = null;
  let readyEvidence = null;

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
    const revision = ledger.snapshot().routingRevision;
    if (shouldContactBank && bankStatus !== 'completed') {
      return { kind: 'guidance', id: bankId, revision, text: bankText, evidence: bankEvidence, sources: bankSources, ruleVersion };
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

  function playback({ id, state, offsetMs }) {
    refresh();
    if (id === bankId && bankStatus === 'pending') {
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

  function confirmDraft({ revision, evidence }) {
    refresh();
    if (!draft || !review || review.rejected || readyEvidence || revision !== draftRevision) return false;
    const reply = resolveReply(ledger, evidence, review);
    if (!reply) return false;
    const { response, span } = reply;
    if (rejectedReply.test(response)) {
      review.rejected = true;
      review.rejectionEvidence = [span];
      return true;
    }
    if (!approvedReply.test(response)) return false;

    readyEvidence = [span];
    return true;
  }

  function snapshot() {
    refresh();
    return {
      bank: {
        id: bankId,
        status: bankStatus === 'completed' ? 'advice-delivered' : bankStatus === 'pending' ? 'advice-pending' : bankStatus,
        text: bankText, evidence: bankEvidence, sources: bankSources,
      },
      reportDraft: draft && {
        revision: draftRevision,
        status: readyEvidence ? 'ready' : review ? (review.rejected ? 'needs-correction' : 'awaiting-confirmation') : 'awaiting-review',
        summary: draft.summary, evidence: draft.evidence, confirmationEvidence: readyEvidence ?? [],
        sources: reportSources, filingInstruction: filingText,
      },
    };
  }

  return { decision, playback, confirmDraft, snapshot };
}

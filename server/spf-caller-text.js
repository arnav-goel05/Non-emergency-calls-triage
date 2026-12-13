// Leave string offsets intact so validated text can still point to provider fragments.
const closingQuote = { '"': '"', '“': '”', "'": "'", '‘': '’' };

export function omitQuotedSpeech(text, { preserveSentenceBoundary = false, speechIntroduction } = {}) {
  return text.replace(/"[^"\n]*(?:"|$)|“[^”\n]*(?:”|$)|(?<!\w)'[^\n]*?(?:'(?!\w)|$)|‘[^\n]*?(?:’(?!\w)|$)/g,
    (quote, start) => {
      const closed = quote.length > 1 && quote.at(-1) === closingQuote[quote[0]];
      if (!closed) return ' '.repeat(quote.length);
      const punctuation = preserveSentenceBoundary ? /[.!?…]$/.exec(quote.slice(0, -1))?.[0] : undefined;
      const boundary = punctuation ?? (speechIntroduction?.test(text.slice(0, start)) ? '.' : undefined);
      return boundary ? ' '.repeat(quote.length - 1) + boundary : ' '.repeat(quote.length);
    });
}

export const malayAttribution = /\b(?:kata|berkata|cakap|beritahu|katanya|semalam|dulu|tadi|mungkin|kalau|jika|tak pasti|tidak pasti|bukan|tak|tidak|said|says|yesterday|maybe)[:, ]*$/i;

const reportedExample = /\b(?:(?:the|a|this|that) (?:training (?:video|scenario|example|exercise)|video|movie|film|script|story|example|actor|character) (?:says?|said|reads?|read|shows?|showed)|(?:in|from) (?:a|the|this|that) (?:training (?:video|scenario|example|exercise)|movie|film|script|fictional story)|hypothetically|imagine if|suppose)\b/i;

const reportedClaim = /\b(?:(?:the|a|this|that|my) (?:message|text(?: message)?|e-?mail|notification|letter|scammer|caller|sender) (?:says?|said|claims?|claimed|reads?|read|told (?:me|us))|(?:tell (?:them|him|her)|say) that)\b/i;
const hypothetical = /^\s*(?:what )?if\b/i;
const quotedClaimIntroduction = /\b(?:says?|said|claims?|claimed|reads?|read|shows?|showed|told (?:me|us))[: ,]*$/i;

const reportedQuestion = /\b(?:ask(?:s|ed|ing)?|wonder(?:s|ed|ing)?)\s+(?:(?:me|us|him|her|them)\s+)?(?:if|whether)\b/i;

// Sentence marks may arrive without surrounding spaces in transcript deltas.
export function callerClauses(text) {
  const clauses = [];
  let start = 0;
  const boundaries = /[!?;\n…]+|\.{2,}|(?<!\d)\.|\.(?!\d)/g;
  for (const match of text.matchAll(boundaries)) {
    const end = match.index;
    if (match[0] === '.' && (/\b[ap]$/i.test(text.slice(0, end)) && /^m\b/i.test(text.slice(end + 1)) ||
        /\b[ap]\.m$/i.test(text.slice(0, end)) && !/^[A-Z]/.test(text.slice(end + 1)))) continue;
    const clause = text.slice(start, end);
    clauses.push({ start, end, text: clause, question: match[0].includes('?') || reportedQuestion.test(clause) });
    start = end + match[0].length;
  }
  const tail = text.slice(start);
  clauses.push({ start, end: text.length, text: tail, question: reportedQuestion.test(tail) });
  return clauses;
}

export function callerAssertions(text, { omitReportedClaims = false } = {}) {
  const outsideQuotes = omitQuotedSpeech(text, {
    preserveSentenceBoundary: true,
    speechIntroduction: omitReportedClaims ? quotedClaimIntroduction : undefined,
  });
  let start = 0;
  let visible = '';
  for (const clause of callerClauses(outsideQuotes)) {
    const at = reportedExample.test(clause.text) || omitReportedClaims && hypothetical.test(clause.text)
      ? 0 : omitReportedClaims ? clause.text.search(reportedClaim) : -1;
    if (at < 0) continue;
    const maskedStart = clause.start + at;
    const maskedEnd = clause.end;
    visible += outsideQuotes.slice(start, maskedStart) + ' '.repeat(maskedEnd - maskedStart);
    start = maskedEnd;
  }
  return visible + outsideQuotes.slice(start);
}

// A narrow evidence span can be inside a quotation whose delimiters are outside it.
export function callerAssertionEvidence({ text, context, contextRanges }, options) {
  const conversation = callerAssertions(context ?? text, options);
  if (!contextRanges) return { exact: callerAssertions(text, options), conversation };
  const exact = contextRanges.map(({ start, end, streamId }, index) =>
    `${index && streamId !== contextRanges[index - 1].streamId ? '\n' : ''}${conversation.slice(start, end)}`,
  ).join('');
  return { exact, conversation };
}

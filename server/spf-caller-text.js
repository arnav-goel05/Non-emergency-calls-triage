// Leave string offsets intact so validated text can still point to provider fragments.
export function omitQuotedSpeech(text, { preserveSentenceBoundary = false } = {}) {
  return text.replace(/"[^"\n]*(?:"|$)|“[^”\n]*(?:”|$)|(?<!\w)'[^\n]*?(?:'(?!\w)|$)|‘[^\n]*?(?:’(?!\w)|$)/g,
    quote => {
      const boundary = preserveSentenceBoundary && /([.!?…])["'”’]$/.exec(quote)?.[1];
      return boundary ? ' '.repeat(quote.length - 1) + boundary : ' '.repeat(quote.length);
    });
}

const reportedExample = /\b(?:(?:the|a|this|that) (?:training (?:video|scenario|example|exercise)|video|movie|film|script|story|example|actor|character) (?:says?|said|reads?|read|shows?|showed)|(?:in|from) (?:a|the|this|that) (?:training (?:video|scenario|example|exercise)|movie|film|script|fictional story)|hypothetically|imagine if|suppose)\b/i;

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

export function callerAssertions(text) {
  const outsideQuotes = omitQuotedSpeech(text, { preserveSentenceBoundary: true });
  let start = 0;
  let visible = '';
  for (const clause of callerClauses(outsideQuotes)) {
    if (!reportedExample.test(clause.text)) continue;
    visible += outsideQuotes.slice(start, clause.start) + ' '.repeat(clause.end - clause.start);
    start = clause.end;
  }
  return visible + outsideQuotes.slice(start);
}

// A narrow evidence span can be inside a quotation whose delimiters are outside it.
export function callerAssertionEvidence({ text, context, contextRanges }) {
  const conversation = callerAssertions(context ?? text);
  if (!contextRanges) return { exact: callerAssertions(text), conversation };
  const exact = contextRanges.map(({ start, end, streamId }, index) =>
    `${index && streamId !== contextRanges[index - 1].streamId ? '\n' : ''}${conversation.slice(start, end)}`,
  ).join('');
  return { exact, conversation };
}

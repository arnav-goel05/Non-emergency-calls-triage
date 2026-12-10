// Leave string offsets intact so validated text can still point to provider fragments.
export function omitQuotedSpeech(text) {
  return text.replace(/"[^"\n]*(?:"|$)|“[^”\n]*(?:”|$)|(?<!\w)'[^\n]*?(?:'(?!\w)|$)|‘[^\n]*?(?:’(?!\w)|$)/g,
    quote => ' '.repeat(quote.length));
}

const reportedExample = /\b(?:(?:the|a|this|that) (?:training (?:video|scenario|example|exercise)|video|movie|film|script|story|example|actor|character) (?:says?|said|reads?|read|shows?|showed)|(?:in|from) (?:a|the|this|that) (?:training (?:video|scenario|example|exercise)|movie|film|script|fictional story)|hypothetically|imagine if|suppose)\b/i;

export function callerAssertions(text) {
  return omitQuotedSpeech(text).replace(/[^.!?;\n]+/g,
    clause => reportedExample.test(clause) ? ' '.repeat(clause.length) : clause);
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

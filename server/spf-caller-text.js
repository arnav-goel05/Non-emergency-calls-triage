// Leave string offsets intact so validated text can still point to provider fragments.
export function omitQuotedSpeech(text) {
  return text.replace(/"[^"\n]*(?:"|$)|“[^”\n]*(?:”|$)|(?<!\w)'[^\n]*?(?:'(?!\w)|$)|‘[^\n]*?(?:’(?!\w)|$)/g,
    quote => ' '.repeat(quote.length));
}

import { transcriptGroups, wordEdges } from '../public/spf-turns.js';

// These hints select display work only. Live hears the caller directly and
// follows language switches independently of caption and translation latency.
const malay = new Set(`saya awak anda aku kami kita dia mereka minta tolong ugut mengugut cederakan tendang menendang
pintu sekarang masih dalam luar dekat ada sudah dah belum sedang tengah mahu nak boleh tidak tak bukan jangan yang untuk
dari dengan atau dan apa mana siapa bila berapa kenapa macam bagaimana kerana ini itu betul terima kasih bahasa bercakap
panggil telefon beritahu rumah jiran selamat takut bising kunci berkunci duit wang hantar hilang beg laporan polis
kecemasan kembali tunggu cepat lama tadi minit lepas sebentar disini sini berhenti perlukan bantuan ambil alih`.split(/\s+/));

function displayLanguage(text) {
  if (/\p{Script=Tamil}/u.test(text)) return 'ta';
  if (/\p{Script=Han}/u.test(text)) return 'zh';
  // Some mixed captions arrive in a third script. Surface the uncertainty
  // instead of guessing their language or silently treating them as English.
  if (/(?=\p{L})\P{Script=Latin}/u.test(text)) return 'und';
  if (/^(?:Dan|Ada|Mana|Dia|Kami|Wang)[.!?]?$/i.test(text.trim())) return;
  if (text.toLowerCase().split(/[^a-z]+/).some(word => malay.has(word))) return 'ms';
}

const numericCredential = /\b(?:o[. -]?t[. -]?p|one[ -]time (?:password|passcode|code|pin)|pin|passcode|(?:verification|authentication|security) code|cvv|(?:account|card) number|kod rahsia)\b|验证码|ரகசிய எண்/iu;
const credential = new RegExp(String.raw`${numericCredential.source}|\b(?:password|kata laluan)\b|密码|கடவுச்சொல்`, 'iu');
// Share the same label and separators between complete and partial captions.
// Keep grouped digits together without masking unrelated numbers in the turn.
const separator = String.raw`[\s.,:=：，;；–—-]*`;
const numericGap = String.raw`[\s\p{P}\p{Cf}−]`;
const numericSeparator = numericGap + '*';
const prefixFor = label => String.raw`(?:${label.source})(?:${separator}(?:is\b|was\b|code\b|number\b|ialah\b|是)){0,3}`;
const credentialPrefix = prefixFor(credential);
const digits = String.raw`\p{Nd}(?:${numericSeparator}\p{Nd})*`;
const numberGroups = new RegExp(digits, 'gu');
const numericValue = new RegExp(`^${numericSeparator}${digits}${numericSeparator}$`, 'u');
const currencyUnit = /(?:sgd|usd|aud|dolar|ringgit|(?:(?:singapore|us|american|australian)\s+)?dollars?)\b|新?元|块|வெள்ளி(?![\p{L}\p{M}])/iu;
const currencySuffix = new RegExp(String.raw`^\s*(?:${currencyUnit.source})`, 'iu');
// Only skip opening quotes for digit groups. A password may itself start
// with punctuation, or have punctuation between its digits and letters.
const groupedDigits = String.raw`${digits}(?=[\p{P}\p{Cf}]*(?:$|\s|\p{P}\p{Script=Han}|${currencyUnit.source}))`;
// Consume grouped numeric credentials greedily, even when the next
// delta starts with an unfamiliar unit. A trailing lookahead on the entire
// sequence can backtrack into the code. Keep single alphanumeric tokens
// on the password path so that their letters are also hidden.
const groupedStart = String.raw`(?=\p{Nd}+${numericGap}+\p{Nd})`;
const joinedNumber = String.raw`(${prefixFor(numericCredential)}${numericSeparator})(${groupedStart}${digits}|\p{Nd}+(?=\p{Cf}*\p{P}))`;
// A postfix label can precede a fresh disclosure ("987654 is my OTP. PIN: 5678").
const nextDisclosure = String.raw`${separator}${credentialPrefix}${numericSeparator}\p{Nd}`;
const ordinaryValue = String.raw`(${credentialPrefix}(?!${nextDisclosure})(?:${numericSeparator}(?=${groupedDigits})|${separator}))(${groupedDigits}|\S+)`;
const secretValue = new RegExp(`${joinedNumber}|${ordinaryValue}`, 'giu');
const beforeCredential = new RegExp(String.raw`(?<!\S)(?:["'“‘「『«]?${groupedDigits}[\p{P}\p{Cf}]*|(?:(?<=\b(?:my|our|the|your|their|his|her)\s)|(?=\S*\p{Nd}))\S+)(?=(\s+(?:(?:is|was|as)\s+)?(?:(?:my|our|the)\s+)?(?:bank(?:ing)?\s+)?)(?:${credential.source}))`, 'giu');
const standaloneNumericLabel = new RegExp(String.raw`^(?:${numericCredential.source})[.!?,;]*$`, 'iu');
const partialPassword = /(?:\b(?:password|kata laluan)\b|密码|கடவுச்சொல்)[\s:=：]*(?:(?:is|was|ialah|是)\s*)?\S+$/iu;
const endsLabel = new RegExp(`${credentialPrefix}$`, 'iu');
const startsLabel = new RegExp(String.raw`^(?:(?:is|was|as)\s+)?(?:(?:my|our|the)\s+)?(?:${credential.source})`, 'iu');

function digitKey(text) {
  return text.normalize('NFKC').replace(/[^\p{Nd}]/gu, '');
}

// A summary may list an amount and a code side by side. Match whole
// digit runs, longest first, so a partial caption cannot mask part of a sum.
function maskNumbers(text, numbers) {
  if (!numbers.size) return text;
  // A single mask may contain multiple codes. Search normalized spans
  // directly to cover every substring without storing quadratic indexes.
  const keys = [...numbers];
  // A short run counts only when it was itself a complete numeric secret.
  const eligible = key => numbers.has(key) || [...key].length >= 3;
  const contained = key => keys.some(number => number.includes(key));
  return text.replace(numberGroups, group => {
    const whole = digitKey(group);
    if (eligible(whole) && contained(whole)) return '•'.repeat(group.length);
    const runs = [...group.matchAll(/\p{Nd}+/gu)];
    let result = '', offset = 0;
    for (let i = 0; i < runs.length; i++) {
      const start = runs[i].index;
      let key = '', last = -1;
      for (let j = i; j < runs.length; j++) {
        key += digitKey(runs[j][0]);
        if (!contained(key)) break;
        if (eligible(key)) last = j;
      }
      if (last < 0) continue;
      const end = runs[last].index + runs[last][0].length;
      result += group.slice(offset, start) + '•'.repeat(end - start);
      offset = end;
      i = last;
    }
    return result + group.slice(offset);
  });
}

function sameUtterance(source, english) {
  const words = text => text.toLowerCase().replace(/\b(?:lah|lor|leh|ah|meh|sia)\b/g, '').replace(/[^\p{L}\p{N}]/gu, '');
  return words(source) === words(english);
}

// A comma can divide code groups, introduce a payment, or mark thousands.
// Prefer an explicit caption or sentence break. Without one, keep only
// the last possible amount so "987,654,800 dollars" cannot reveal 654.
const amount = String.raw`(?:\p{Nd}{1,3}(?:,\p{Nd}{3})+|\p{Nd}+)(?:\.\p{Nd}{1,2})?`;
const amountBreak = new RegExp(String.raw`(?<=\p{Nd})[^\p{Nd}]+(?=${amount}$)`, 'gu');
const payment = new RegExp(String.raw`^(?:(?:S?\$|SGD)\s*\p{Nd}|${amount}\s*(?:${currencyUnit.source}))`, 'iu');

function paymentBoundary(value, start, breaks) {
  let last = -1, caption = -1, sentence = -1;
  for (const gap of value.matchAll(amountBreak)) {
    if (!/[.,，。;；!?！？…]/u.test(gap[0])) continue;
    last = gap.index;
    if (/\s/u.test(gap[0])) sentence = last;
    if (breaks?.has(start + last + gap[0].length)) caption = last;
  }
  return sentence > 0 ? sentence : caption > 0 ? caption : last;
}

function redact(text, breaks) {
  if (!credential.test(text)) return text;
  // A label attached to an earlier value can end a sentence. Resolve its
  // position before the prefix pass, independent of caption boundaries.
  const postfix = new Set();
  for (const { 0: value, 1: gap, index } of text.matchAll(beforeCredential)) {
    if (/\p{Nd}/u.test(value)) postfix.add(index + value.length + gap.length);
  }
  // Preserve UTF-16 offsets, including when a value spans caption deltas.
  // Resolve explicit labels first so "OTP:1234. PIN:5678" cannot be
  // indexed as a single password token preceding the PIN label.
  return text
    .replace(secretValue, (match, numericPrefix, number, prefix, value, offset, input) => {
      if (number) {
        prefix = numericPrefix;
        value = number;
      }
      if (postfix.has(offset) && /[.!?。！？]\s*$/u.test(prefix) &&
          payment.test(input.slice(offset + prefix.length))) return match;
      if (breaks?.has(offset + prefix.length) && numericCredential.test(prefix) &&
          /^(?:S\$|SGD)\d[\d,.]*$/i.test(value)) return match;
      if (numericValue.test(value) && currencySuffix.test(input.slice(offset + match.length))) {
        const boundary = paymentBoundary(value, offset + prefix.length, breaks);
        if (boundary > 0) return prefix + '•'.repeat(boundary) + value.slice(boundary);
      }
      return /^(?:[.!?]+|i|we|they|and|or|to|aloud|with|was|is|code|number|for|on|in|by|out|from|over|that|of|but|details|shared|password)[.!?]?$/i.test(value)
        ? match : prefix + '•'.repeat(value.length);
    })
    .replace(beforeCredential, (value, gap, offset) =>
      value !== text.slice(offset, offset + value.length) ||
      standaloneNumericLabel.test(value) ||
      /^(?:bank|banking|one-time)$/i.test(value) || /^(?:S?\$|SGD)\d[\d,.]*$/i.test(value)
        ? value : '•'.repeat(value.length));
}

const fields = new Set(['intent', 'title', 'label', 'displayLabel', 'value', 'displayValue', 'text', 'instruction',
  'summary', 'notes', 'note', 'excerpt', 'quote', 'gaps', 'description', 'preview', 'address']);

// Caption boundaries can fall inside a word. Put the turn's English once on
// the first span and retain each source range for highlighting and seeking.
// A standalone excerpt (e.g. a station name) still gets its own rendering.
function englishEvidence(spans, translate, display, field, source) {
  const output = [];
  for (let i = 0; i < spans.length;) {
    const first = display.turns.get(spans[i]?.eventId);
    let end = i + 1;
    if (first && typeof spans[i].text === 'string') {
      while (end < spans.length) {
        const next = display.turns.get(spans[end]?.eventId);
        if (next?.result !== first.result || next.index !== first.index + end - i ||
            typeof spans[end].text !== 'string') break;
        end++;
      }
    }
    const group = spans.slice(i, end);
    const excerpt = group.length > 1 ? group.map(span =>
      display.turns.get(span.eventId).text.slice(span.start, span.end)).join('') : '';
    const result = first?.result;
    if (!displayLanguage(excerpt) && !(result?.language === 'ms' && /[a-z]/i.test(excerpt))) {
      for (const span of group) output.push(englishFields(span, translate, display, field, source));
    } else {
      const english = result.english ?? (result.status === 'pending' ? 'Translating…' : excerpt + ' · Translation unavailable');
      for (let j = i; j < end; j++) output.push({ ...spans[j], text: j === i ? english : '' });
    }
    i = end;
  }
  return output;
}

function englishFields(value, translate, display, field, source = '') {
  if (Array.isArray(value) && (field === 'evidence' || field === 'anchors')) {
    return englishEvidence(value, translate, display, field, source);
  }
  if (Array.isArray(value)) return value.map(item => englishFields(item, translate, display, field, source));
  if (value && typeof value === 'object') {
    // A narrow evidence excerpt can contain the value without the credential
    // noun. Read those offsets back from the already masked caption.
    if (display.masked.has(value.eventId) && typeof value.text === 'string') {
      value = { ...value, text: display.masked.get(value.eventId).slice(value.start, value.end) };
    }
    const anchors = value.evidence ?? value.anchors;
    const context = Array.isArray(anchors) ? JSON.stringify(anchors.map(anchor =>
      typeof anchor === 'string' ? anchor : [anchor.eventId, anchor.start, anchor.end])) : source;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, englishFields(item, translate, display, key, context)]));
  }
  if (typeof value !== 'string' || !fields.has(field)) return value;
  let text = display.captions.get(value) ?? redact(value);
  for (const secret of display.secrets) {
    if (secret.length >= 3 || text === secret) text = text.replaceAll(secret, '•'.repeat(secret.length));
  }
  text = maskNumbers(text, display.numbers);
  // A provider-confirmed Malay turn may have no local language hint.
  if (display.english.has(text)) return display.english.get(text);
  const language = displayLanguage(text);
  if (!language && (!/[a-z]/i.test(text) || !display.malay.some(turn => turn.includes(text)))) return text;
  const result = translate(['field', source], text, language);
  if (result.status === 'original' || (!language && !result.english)) return text;
  return result.english ?? (result.status === 'pending' ? 'Translating…' : text + ' · Translation unavailable');
}

// One instance per call. Results never feed back into intake, prompt checks,
// scenario decisions, or the original event ledger.
export function createOperatorTranslations(translate, publish) {
  const work = new Map();
  let running = 0;

  function pump() {
    for (const job of work.values()) {
      if (running >= 3) break;
      if (!job.queued) continue;
      job.queued = false;
      running++;
      run(job).finally(() => { running--; pump(); });
    }
  }

  async function run(job) {
    const { controller, text, key, language } = job;
    for (let retry = 0; retry < 2; retry++) {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]);
        const result = await translate(text, signal);
        if (work.get(key) !== job) return;
        if (signal.aborted) continue;
        if (!['ta', 'zh', 'und'].includes(language) && (
          ['en', 'und'].includes(result.language) && !result.english ||
          result.english && sameUtterance(text, result.english))) {
          job.result = { status: 'original' };
          break;
        }
        const english = result.english?.trim();
        if (!['ta', 'ms', 'zh'].includes(result.language) || !english || english.length > 5000 ||
            /[\p{Script=Han}\p{Script=Tamil}]/u.test(english)) continue;
        if (text.includes('•')) {
          const visible = new Set(text.match(/\p{Nd}+/gu));
          if (!english.includes('•') || english.match(/\p{Nd}+/gu)?.some(number => !visible.has(number))) continue;
        }
        job.result = { language: result.language, status: 'ready', english: redact(english) };
        break;
      } catch {
        if (work.get(key) !== job) return;
      }
    }
    job.result ??= { language, status: 'unavailable' };
    if (language || job.result.language) publish();
  }

  function discard(job) {
    clearTimeout(job.timer);
    work.delete(job.key);
    job.controller.abort();
  }

  function project({ transcript, replay, ...dashboard }, attempt) {
    const current = new Set();
    function lookup(identity, text, language) {
      const key = JSON.stringify([attempt, ...identity, text]);
      current.add(key);
      let job = work.get(key);
      if (!job) {
        job = { key, text, language, controller: new AbortController() };
        work.set(key, job);
        if (translate && text.length <= 5000 && [...work.values()].filter(other => !other.result).length <= 32) {
          job.timer = setTimeout(() => { job.queued = true; pump(); }, 650);
          job.timer.unref?.();
        } else job.result = { language, status: 'unavailable' };
      }
      return job.result ?? { language, status: 'pending' };
    }

    const translations = [];
    const timed = new Set(replay?.intervals?.map(item => item.eventId));
    const fragments = transcript.map(fragment => ({ ...fragment }));
    const display = { turns: new Map(), captions: new Map(), masked: new Map(), secrets: new Set(), numbers: new Set(), english: new Map(), malay: [] };
    const bubbles = transcriptGroups(fragments, timed, dashboard.handoff).flat();
    // Labels can follow a value several bubbles later, even with another
    // speaker in between. Scan one continuous text per speaker, then map
    // the mask back onto the unchanged caption and replay boundaries.
    const speech = timed.size ? transcriptGroups(fragments, new Set(), dashboard.handoff).flat() : bubbles;
    for (const turns of Map.groupBy(speech, group => group.speaker).values()) {
      const breaks = new Set(), offsets = [];
      let combined = '';
      for (const group of turns) {
        const original = group.fragments.map(fragment => fragment.text).join('');
        // Standalone turns may omit whitespace around labels and numbers.
        // Retain exact joins inside words, grouped digits and currency units.
        if (/\S$/.test(combined) && /^\S/.test(original) && !partialPassword.test(combined) &&
            (endsLabel.test(combined) || startsLabel.test(original) ||
             (/\p{Nd}$/u.test(combined) && /^\p{L}/u.test(original)) ||
             (/\p{L}$/u.test(combined) && /^\p{Nd}/u.test(original)))) {
          combined += ' ';
        }
        offsets.push({ group, start: combined.length, original });
        for (const fragment of group.fragments) {
          breaks.add(combined.length);
          combined += fragment.text;
        }
      }
      const masked = redact(combined, breaks);
      if (combined !== masked) {
        display.captions.set(combined, masked);
        // A dashboard field can reassemble a code across pauses or omit
        // the separators that appeared in the caption.
        for (const match of masked.matchAll(/•+/g)) {
          const secret = combined.slice(match.index, match.index + match[0].length);
          if (secret === match[0]) continue;
          if (numericValue.test(secret)) {
            display.numbers.add(digitKey(secret));
            continue;
          }
          for (const [sequence] of secret.matchAll(numberGroups)) {
            const key = digitKey(sequence);
            if ([...key].length >= 3) display.numbers.add(key);
          }
          // Fields can omit sentence punctuation and quotes around a value.
          display.secrets.add(secret);
          const token = secret.replace(/[.,;!?，。；！？…]+$/u, '');
          if (token) display.secrets.add(token);
          const quoted = /^["'“‘「『«](.+)["'”’」』»]$/u.exec(token);
          if (quoted) display.secrets.add(quoted[1]);
        }
        for (const { group, start, original } of offsets) {
          let text = masked.slice(start, start + original.length);
          // Terminal punctuation belongs to the earlier caption when a
          // spoken number resumes after a pause.
          const ending = /(?<=\p{Nd})[.!?。…，]+$/u.exec(original);
          if (ending && start + original.length < combined.length) text = text.slice(0, ending.index) + ending[0];
          if (original === text) continue;
          display.captions.set(original, text);
          let offset = 0;
          for (const fragment of group.fragments) {
            const replacement = text.slice(offset, offset + fragment.text.length);
            if (fragment.text !== replacement) {
              display.masked.set(fragment.eventId, replacement);
              if (fragment.streamId === 'assistant:provider') fragment.wordEdges = wordEdges(fragment.text);
            }
            fragment.text = replacement;
            offset += fragment.text.length;
          }
        }
      }
    }
    for (const group of bubbles) {
      const text = group.fragments.map(fragment => fragment.text).join('');
      const language = displayLanguage(text);
      // Latin-script Malay can share every token with a name or a loanword.
      // Keep unclassified speech single until the provider confirms a switch.
      if (!language && (!translate || !/[a-z]/i.test(text) || group.streamId === 'assistant:application')) continue;
      const events = group.fragments.map(fragment => [fragment.eventId, fragment.sequence, fragment.text.length]);
      const result = lookup(['turn', group.speaker, group.streamId, events], text, language);
      if (result.language === 'ms' && result.english) display.malay.push(text);
      if (!language && result.english) display.english.set(text, result.english);
      if (result.language) {
        translations.push([group.fragments[0].eventId, result]);
        group.fragments.forEach(({ eventId, text }, index) => display.turns.set(eventId, { result, index, text }));
      }
    }
    // Match complete codes before replacing any shorter caption fragments.
    display.secrets = [...display.secrets].sort((a, b) => b.length - a.length);
    const view = englishFields(dashboard, lookup, display);
    for (const job of work.values()) if (!current.has(job.key)) discard(job);
    return { ...view, transcript: fragments, replay, ...(translations.length && { translations: Object.fromEntries(translations) }) };
  }

  return { project, reset() { for (const job of work.values()) discard(job); } };
}

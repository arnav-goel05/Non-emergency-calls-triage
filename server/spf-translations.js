import { transcriptGroups } from '../public/spf-turns.js';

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

const credential = /\b(?:o[. -]?t[. -]?p|one[ -]time (?:password|passcode|code|pin)|pin|pass(?:word|code)|(?:verification|authentication|security) code|cvv|(?:account|card) number|kata laluan|kod rahsia)\b|密码|验证码|கடவுச்சொல்|ரகசிய எண்/iu;
// Share the same label and separators between complete and partial captions.
// Keep grouped digits together without masking unrelated numbers in the turn.
const separator = String.raw`[\s.,:=：，;；–—-]*`;
const credentialPrefix = String.raw`(?:${credential.source})${separator}(?:(?:is\b|was\b|code\b|number\b|ialah\b|是)${separator}){0,3}`;
const digits = String.raw`\d(?:[\s.,，–—-]*\d)*`;
// Punctuation inside a password belongs to the token. Only treat it as
// sentence punctuation at whitespace or the end of a caption.
const ending = String.raw`\p{P}*`;
const groupedDigits = String.raw`${digits}(?=${ending}(?:$|\s))`;
const secretValue = new RegExp(String.raw`(${credentialPrefix})(${groupedDigits}|\S+)`, 'giu');
const beforeCredential = new RegExp(String.raw`(?<!\S)(?:${groupedDigits}|(?:(?<=\b(?:my|our|the|your|their|his|her)\s)|(?=\S*\d))\S+)(?=\s+(?:(?:is|was|as)\s+)?(?:(?:my|our|the)\s+)?(?:bank(?:ing)?\s+)?(?:${credential.source}))`, 'giu');
const unfinishedCredential = new RegExp(String.raw`(${credentialPrefix}(?:${digits})?)${ending}\s*$`, 'iu');

function sameUtterance(source, english) {
  const words = text => text.toLowerCase().replace(/\b(?:lah|lor|leh|ah|meh|sia)\b/g, '').replace(/[^\p{L}\p{N}]/gu, '');
  return words(source) === words(english);
}

function redact(text) {
  if (!credential.test(text)) return text;
  // Preserve UTF-16 offsets, including when a value spans caption deltas.
  return text.replace(beforeCredential, value =>
    /^(?:bank|banking|one-time)$/i.test(value) || /^(?:S?\$|SGD)\d[\d,.]*$/i.test(value)
      ? value : '•'.repeat(value.length))
    .replace(secretValue, (match, prefix, value) =>
      /^(?:[.!?]+|i|we|they|and|or|to|aloud|with|was|is|code|number|for|on|in|by|out|from|over|that|of|but|details|shared|password)[.!?]?$/i.test(value)
        ? match : prefix + '•'.repeat(value.length));
}

const fields = new Set(['intent', 'title', 'label', 'displayLabel', 'value', 'displayValue', 'text', 'instruction',
  'summary', 'notes', 'note', 'excerpt', 'quote', 'gaps', 'description', 'preview', 'address']);

function englishFields(value, translate, display, field, source = '') {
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
  let text = redact(value);
  for (const secret of display.secrets) {
    if (secret.length >= 3 || text === secret) text = text.replaceAll(secret, '•'.repeat(secret.length));
  }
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
          const visible = new Set(text.match(/\d+/g));
          if (!english.includes('•') || english.match(/\d+/g)?.some(number => !visible.has(number))) continue;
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
    const display = { masked: new Map(), secrets: new Set(), english: new Map(), malay: [] };
    const pendingCredential = new Map();
    for (const group of transcriptGroups(fragments, timed, dashboard.handoff).flat()) {
      const original = group.fragments.map(fragment => fragment.text).join('');
      // Visual breaks and other speakers do not end a credential disclosure.
      const prefix = pendingCredential.get(group.speaker) ?? '';
      const combined = prefix + original;
      const masked = redact(combined);
      const text = masked.slice(prefix.length);
      const unfinished = unfinishedCredential.exec(combined);
      if (unfinished) {
        const lead = unfinished[1].trimEnd();
        pendingCredential.set(group.speaker, /\d$/.test(unfinished[0]) ? lead : lead + ' ');
      } else pendingCredential.delete(group.speaker);
      if (original !== text) {
        // A dashboard field can reassemble a code across pauses or omit
        // the separators that appeared in the caption.
        for (const match of masked.matchAll(/•+/g)) {
          const secret = combined.slice(match.index, match.index + match[0].length);
          if (secret === match[0]) continue;
          const split = prefix.length - match.index;
          if (split > 0 && split < secret.length) display.secrets.add(secret.slice(split).trim());
          // Fields can omit sentence punctuation and quotes around a value.
          display.secrets.add(secret);
          const token = secret.replace(/[.,;!?，。；！？…]+$/u, '');
          if (token) display.secrets.add(token);
          const quoted = /^["'“‘「『«](.+)["'”’」』»]$/u.exec(token);
          if (quoted) display.secrets.add(quoted[1]);
          if (/^\d[\d\s.,，–—-]+$/.test(secret)) display.secrets.add(secret.replace(/\D/g, ''));
        }
        let offset = 0;
        for (const fragment of group.fragments) {
          const replacement = text.slice(offset, offset + fragment.text.length);
          if (fragment.text !== replacement) display.masked.set(fragment.eventId, replacement);
          fragment.text = replacement;
          offset += fragment.text.length;
        }
      }
      const language = displayLanguage(text);
      // Latin-script Malay can share every token with a name or a loanword.
      // Keep unclassified speech single until the provider confirms a switch.
      if (!language && (!translate || !/[a-z]/i.test(text) || group.streamId === 'assistant:application')) continue;
      const events = group.fragments.map(fragment => [fragment.eventId, fragment.sequence, fragment.text.length]);
      const result = lookup(['turn', group.speaker, group.streamId, events], text, language);
      if (result.language === 'ms' && result.english) display.malay.push(text);
      if (!language && result.english) display.english.set(text, result.english);
      if (result.language) translations.push([group.fragments[0].eventId, result]);
    }
    // Match complete codes before replacing any shorter caption fragments.
    display.secrets = [...display.secrets].sort((a, b) => b.length - a.length);
    const view = englishFields(dashboard, lookup, display);
    for (const job of work.values()) if (!current.has(job.key)) discard(job);
    return { ...view, transcript: fragments, replay, ...(translations.length && { translations: Object.fromEntries(translations) }) };
  }

  return { project, reset() { for (const job of work.values()) discard(job); } };
}

import { transcriptGroups } from './spf-turns.js';

const languages = new Map([['en', 'English'], ['ms', 'Malay'], ['ta', 'Tamil'], ['zh', 'Mandarin']]);

// Require a direct request or a polite language name. Keep withdrawals
// separate so rejecting one language never selects or clears another.
const requestLead = /^(?:i (?:prefer|would prefer|want|would like)|i['’]d (?:prefer|like)) /;
const withdrawalLead = /^(?:i (?:do not|don['’]t|no longer) (?:want|prefer)|(?:please )?(?:do not|don['’]t)) /;
const speechLead = /^(?:(?:can|could|would) (?:we|you|i) (?:please )?)?(?:speak|continue|switch|talk|reply)(?: (?:in|to))? /;

function languageRequest(sentence) {
  const polite = sentence.replace(/^please /, '').replace(/ please$/, '');
  const withdraw = withdrawalLead.test(polite);
  const lead = withdraw ? withdrawalLead : requestLead;
  let name = polite.replace(lead, '');
  if (name !== polite) name = name.replace(/^to /, '');
  name = name.replace(speechLead, '');
  if (name === sentence) return;
  if (withdraw) name = name.replace(/ (?:anymore|any more)$/, '');
  name = name.replace(/ from now on$/, '').replace(/ with me$/, '');
  const language = [...languages.values()].find(value => value.toLowerCase() === name);
  if (language) return { language, withdraw };
}

// Mask reported words before splitting so an interior sentence cannot
// become a request. Preserve the boundary after a completed quotation.
const quoteEnd = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['«', '»'], ['"', '"'], ["'", "'"]]);

function maskQuotes(text, closing) {
  let outside = '', quoted = Boolean(closing);
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const apostrophe = /['’]/.test(char) && /\p{L}/u.test(text[i - 1] ?? '') && /\p{L}/u.test(text[i + 1] ?? '');
    if (closing) {
      if (char === closing && !apostrophe) {
        if (/[.!?]/.test(text[i - 1])) outside += '.';
        closing = undefined;
      }
    } else if (!apostrophe && quoteEnd.has(char)) {
      quoted = true;
      closing = quoteEnd.get(char);
      outside += '…';
    } else outside += char;
  }
  return { outside, closing, quoted };
}

// Inspect the whole sentence for attribution before accepting any directive.
// A direct request can come before or after ordinary caller speech.
const attribution = /\b(?:said|says?|asked|asks|told|tells|replied|replies|requested|wrote|shouted|whispered)\b/;
function languageRequests(outside) {
  const requests = [];
  for (const raw of outside.split(/[.!?;]+/)) {
    const sentence = raw.trim().toLowerCase().replace(/\s+/g, ' ')
      .replace(/, *please(?=,|$)/g, ' please')
      .replace(/\b(actually|i mean), */g, '$1 ').replace(/^please, */, 'please ');
    if (attribution.test(sentence)) continue;
    for (const clause of sentence.split(/ *, */)) {
      const request = languageRequest(clause.replace(/^(?:actually|i mean) /, '').trim());
      if (request) requests.push(request);
    }
  }
  return requests;
}

// A filler or name in another clause cannot turn a bare acknowledgment
// into a sentence. Accept noun subjects with a finite verb too.
const sentenceCue = /\b(?:i|my|we|he|she|they|it|there|someone|this|what|where|who|when|how|why|need|help|lost|threatened)\b/;
const finiteVerb = /\b(?:is|are|was|were|has|have|had|can|could|will|would|should|did|does)\b/;
const pastAction = /^(?:a|an|the|both|two|some|our|his|her|their) \p{L}+ .*\b(?:ran|went|came|took|stole|broke|drove|left|fled|fell|hit|got|saw|made|sent|[a-z]{3,}ed)\b/u;
const filler = /^(?:yes|no|okay|ok|thanks|thank|please|sure|correct|right|lah|oh|ah|uh+|um+|well|yeah|fine)$/;
const functionWord = /^(?:i|we|you|he|she|they|that|it|is|am|are|was|were|do|does|did|can|could|will|would|should|have|has|had|not|cannot|s|m|t|d|ll|ve|re)$/;
const assent = /^(?:see|know|understand|got|agree|hear|acknowledge)$/;
const modifier = /^(?:already|really|fully|completely|totally|now|clearly)$/;

function meaningfulClause(clause) {
  const words = clause.toLowerCase().replace(/\b(?:can|won|shan)['’]t\b/g, 'not')
    .replace(/n['’]t\b/g, ' not').match(/\p{L}+/gu)?.filter(word => !filler.test(word)) ?? [];
  const sentence = words.join(' ');
  if (words.length < 3) return /\b(?:help|lost|stop)\b/.test(sentence);
  if (!sentenceCue.test(sentence) && !finiteVerb.test(sentence) && !pastAction.test(sentence)) return false;
  const content = words.filter(word => !functionWord.test(word) && !modifier.test(word));
  if (/^(?:(?:think|suppose|guess|believe|hope) so|agree with)$/.test(content.join(' '))) return false;
  return content.some(word => !assent.test(word));
}

function observedLanguage(meaning, translation) {
  if (translation && translation.status !== 'ready') return;
  if (!meaning?.split(/[.!?,;]+/).some(meaningfulClause)) return;
  return translation ? languages.get(translation.language) : 'English';
}

// Rebuild from the current operator projection. No new storage, call events,
// timers or audio analysis, including after simulated takeover.
export function handoffContext({ handoff, transcript = [], translations = {}, observations = {}, replay, state }) {
  if (!handoff?.transferId || state === 'reset') return [];
  const timed = new Set(replay?.intervals?.map(interval => interval.eventId));
  let preference, previous, latest, pause;
  let sourceClosing, translationClosing;
  for (const group of transcriptGroups(transcript, timed, handoff).flat()) {
    if (group.speaker !== 'caller') continue;
    if (!handoff.simulated && group.fragments[0].sequence > handoff.connectedAfterSequence) continue;
    const anchors = group.fragments.map(fragment => fragment.eventId);
    const text = group.fragments.map(fragment => fragment.text).join('').trim();
    if (!text) continue;
    const translation = translations[anchors[0]];
    const source = maskQuotes(text, sourceClosing);
    sourceClosing = source.closing;
    // A translation can drop quotation marks. Never restore quoted source
    // words through the fallback, even when the quote began in another bubble.
    const translated = maskQuotes(translation?.status === 'ready' ? translation.english ?? '' : '', translationClosing);
    translationClosing = translated.closing;
    const fallback = source.quoted ? '' : translated.outside;
    const original = translated.quoted && !source.quoted ? '' : source.outside;
    let requests = languageRequests(original);
    if (!requests.length) requests = languageRequests(fallback);
    for (const { language, withdraw } of requests) {
      if (!withdraw) preference = { language, anchors };
      else if (preference?.language === language) preference = undefined;
    }
    const language = observedLanguage(translation ? fallback : original, translation);
    if (language) {
      if (latest?.language !== language) previous = latest;
      latest = { language, anchors };
    }
    if (observations[anchors[0]] === 'Long pause') pause = anchors;
  }
  const rows = [];
  if (preference) rows.push({
    label: 'Language', value: preference.language + ' · caller preference', anchors: preference.anchors,
  });
  else if (latest) rows.push({
    label: 'Language',
    value: previous ? latest.language + ' · switched from ' + previous.language : latest.language + ' · observed',
    anchors: latest.anchors.concat(previous?.anchors ?? []),
  });
  if (pause) rows.push({ label: 'Speech', value: 'Caller took a long pause mid-turn.', anchors: pause });
  return rows;
}

export function renderHandoffContext(rows, evidenceValue) {
  const list = document.getElementById('context');
  const focused = document.activeElement?.dataset?.contextLabel;
  let restore;
  list.hidden = !rows.length;
  list.replaceChildren(...rows.map(({ label, value, anchors }) => {
    const row = document.createElement('li');
    const heading = document.createElement('span');
    heading.className = 'spf-row-label';
    heading.textContent = label;
    const content = document.createElement('div');
    content.className = 'spf-values';
    const button = evidenceValue(value, anchors);
    button.dataset.contextLabel = label;
    if (label === focused) restore = button;
    content.append(button);
    row.append(heading, content);
    return row;
  }));
  if (focused) (restore ?? list.closest('section'))?.focus({ preventScroll: true });
}

import { transcriptGroups } from './spf-turns.js';

const languages = new Map([['en', 'English'], ['ms', 'Malay'], ['ta', 'Tamil'], ['zh', 'Mandarin']]);

// Require a direct request or a polite language name. Keep withdrawals
// separate so rejecting one language never selects or clears another.
const requestLead = /^(?:i (?:prefer|would prefer|want|would like)|i['’]d (?:prefer|like)) /;
const withdrawalLead = /^(?:i (?:do not|don['’]t|no longer) (?:want|prefer)|(?:please )?(?:do not|don['’]t)) /;
const speechLead = /^(?:(?:can|could|would) (?:we|you|i) (?:please )?)?(?:speak|continue|switch|talk|reply)(?: (?:in|to))? /;
const startsQuote = /^["'“‘「«]/;

function languageRequest(text) {
  const sentence = text.trim().toLowerCase().replace(/[?.!]+$/, '').replace(/\s+/g, ' ')
    .replace(/^actually,? /, '');
  const polite = sentence.replace(/^please,? /, '').replace(/,? please$/, '');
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

function languageRequests(text) {
  if (!text) return [];
  let outside = '', closing;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const apostrophe = /['’]/.test(char) && /\p{L}/u.test(text[i - 1] ?? '') && /\p{L}/u.test(text[i + 1] ?? '');
    if (closing) {
      if (char === closing && !apostrophe) {
        if (/[.!?]/.test(text[i - 1])) outside += '.';
        closing = undefined;
      }
    } else if (!apostrophe && quoteEnd.has(char)) {
      closing = quoteEnd.get(char);
      outside += '…';
    } else outside += char;
  }
  return outside.split(/[.!?]+/).map(languageRequest).filter(Boolean);
}

// Missing translation metadata alone does not mean English. Require
// sentence cues to avoid switching on a name, a number or a brief reply.
const sentenceCue = /\b(?:i|my|we|he|she|they|it|there|someone|this|what|where|who|when|how|why|need|help|lost|threatened)\b/i;
const shortReply = /^(?:yes|no|okay|ok|thanks|thank|you|please|sure|correct|right|lah|ah|um|yeah|that|it|is|s|i|see|understand|got|am|fine|m|do)$/i;

function observedLanguage(text, translation) {
  if (translation && translation.status !== 'ready') return;
  const meaning = translation ? translation.english : text;
  if (!meaning || !sentenceCue.test(meaning) || startsQuote.test(meaning.trim())) return;
  const words = meaning.match(/\p{L}+/gu) ?? [];
  if (words.every(word => shortReply.test(word))) return;
  if (words.length < 3 && !/\b(?:help|lost|stop)\b/i.test(meaning)) return;
  return translation ? languages.get(translation.language) : 'English';
}

// Rebuild from the current operator projection. No new storage, call events,
// timers or audio analysis, including after simulated takeover.
export function handoffContext({ handoff, transcript = [], translations = {}, observations = {}, replay, state }) {
  if (!handoff?.transferId || state === 'reset') return [];
  const timed = new Set(replay?.intervals?.map(interval => interval.eventId));
  let preference, previous, latest, pause;
  for (const group of transcriptGroups(transcript, timed, handoff).flat()) {
    if (group.speaker !== 'caller') continue;
    if (!handoff.simulated && group.fragments[0].sequence > handoff.connectedAfterSequence) continue;
    const anchors = group.fragments.map(fragment => fragment.eventId);
    const text = group.fragments.map(fragment => fragment.text).join('').trim();
    if (!text) continue;
    const translation = translations[anchors[0]];
    const quoted = startsQuote.test(text);
    let requests = languageRequests(text);
    if (!quoted && !requests.length && translation?.status === 'ready') {
      requests = languageRequests(translation.english);
    }
    for (const { language, withdraw } of requests) {
      if (!withdraw) preference = { language, anchors };
      else if (preference?.language === language) preference = undefined;
    }
    const language = !quoted && observedLanguage(text, translation);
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

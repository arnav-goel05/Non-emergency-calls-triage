import { transcriptGroups } from './spf-turns.js';

const languages = new Map([['en', 'English'], ['ms', 'Malay'], ['ta', 'Tamil'], ['zh', 'Mandarin']]);

// Match direct requests only. A mention, quoted instruction or negative
// statement about a language doesn't establish a preference.
const requestLead = /^(?:i (?:prefer|would prefer|want|would like)|i['’]d (?:prefer|like)|(?:(?:can|could|would) (?:we|you|i) (?:please )?)?(?:speak|continue|switch|talk|reply)(?: (?:in|to))?) /i;

function requestedLanguage(text) {
  const sentence = text.trim().toLowerCase().replace(/[?.!]+$/, '').replace(/\s+/g, ' ');
  const polite = sentence.replace(/^please,? /, '').replace(/,? please$/, '');
  const name = polite.replace(requestLead, '');
  if (name === sentence) return;
  return [...languages.values()].find(value => value.toLowerCase() === name);
}

// Missing translation metadata alone does not mean English. Require
// sentence cues to avoid switching on a name, a number or a brief reply.
const sentenceCue = /\b(?:i|my|we|he|she|they|it|there|someone|this|what|where|who|when|how|why|need|help|lost|threatened)\b/i;
const shortReply = /^(?:yes|no|okay|ok|thanks|thank|you|please|sure|correct|right|lah|ah|um|yeah|that|it|is|s|i|see|understand|got|am|fine|m)$/i;

function observedLanguage(text, translation) {
  if (translation && translation.status !== 'ready') return;
  const meaning = translation ? translation.english : text;
  if (!meaning || !sentenceCue.test(meaning) || /^["“‘「«]/.test(meaning.trim())) return;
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
    const requested = requestedLanguage(text) ||
      (translation?.status === 'ready' && translation.english && requestedLanguage(translation.english));
    if (requested) preference = { value: requested + ' · caller preference', anchors };
    const language = observedLanguage(text, translation);
    if (language) {
      if (latest?.language !== language) previous = latest;
      latest = { language, anchors };
    }
    if (observations[anchors[0]] === 'Long pause') pause = anchors;
  }
  const rows = [];
  if (preference) rows.push({ label: 'Language', ...preference });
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

import { transcriptGroups } from './spf-turns.js';

const languageNames = { ta: 'Tamil', zh: 'Mandarin', ms: 'Malay', und: 'Language unclear' };

function textNode(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function flagFor(detail, fact, prior = false) {
  const status = [prior && 'Superseded', fact.uncertain && 'Uncertain'].filter(Boolean);
  return {
    text: [detail.label, fact.value, ...status].join(' · '),
    tone: status.length ? 'amber' : 'blue',
    evidence: fact.evidence ?? [],
  };
}

function* detailRows(details) {
  for (const detail of details) {
    yield detail;
    yield* detailRows(detail.rows ?? []);
  }
}

function flagsByEvent(details, nextSteps, dangerEvidence) {
  const flags = new Map(dangerEvidence.map(({ eventId }) => [
    eventId, new Set([{ text: 'Immediate danger', tone: 'red', evidence: dangerEvidence }]),
  ]));
  for (const detail of detailRows(details)) {
    const versions = [flagFor(detail, detail), ...(detail.superseded ?? []).map(prior => flagFor(detail, prior, true))];
    for (const flag of versions) {
      for (const { eventId } of flag.evidence) {
        if (!flags.has(eventId)) flags.set(eventId, new Set());
        flags.get(eventId).add(flag);
      }
    }
  }
  for (const step of nextSteps) {
    if (!step.transcriptFlag) continue;
    const { label, tone, speechId } = step.transcriptFlag;
    const flag = { text: label, tone };
    for (const id of [step.spokenEvidence?.[0]?.eventId ?? speechId, ...(step.evidence ?? []).map(item => item.eventId)]) {
      if (!flags.has(id)) flags.set(id, new Set());
      flags.get(id).add(flag);
    }
  }
  return flags;
}

function elapsedTime(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const timestamp = textNode('time', `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
  timestamp.dateTime = `PT${seconds}S`;
  return timestamp;
}

function handoffMarker(element, label, symbol, className, offsetMs) {
  const marker = textNode(element, '', className);
  const icon = textNode('span', symbol, 'spf-handoff-marker-icon');
  const caption = textNode('span', '', 'spf-handoff-marker-label');
  icon.setAttribute('aria-hidden', 'true');
  caption.append(textNode('strong', label));
  if (offsetMs !== undefined) caption.append(' · ', elapsedTime(offsetMs));
  marker.append(icon, caption);
  return marker;
}

function requestMarker(element, priority) {
  const marker = handoffMarker(element, 'Operator requested', '!', 'spf-transcript-request');
  marker.dataset.priority = priority;
  return marker;
}

export function createSpfTranscript({ container, empty, player, seek, inspect }) {
  const fragmentNodes = new Map();
  let evidenceAnchors = [];
  let renderedKey;
  let timedEvents = new Map();
  let annotations;
  let voiceTags;
  let activeRow;
  let followedFragment;

  function centerExcerpt(excerpt, viewport = container, behavior = 'instant') {
    const visible = viewport.getBoundingClientRect();
    const bounds = excerpt.getBoundingClientRect();
    const top = container.scrollTop + (bounds.top + bounds.bottom - visible.top - visible.bottom) / 2;
    container.scrollTo({ top, behavior });
  }

  function setPlayback(eventId, follow, recenter = false) {
    const fragment = fragmentNodes.get(eventId);
    const row = fragment?.closest('li');
    if (activeRow !== row) {
      activeRow?.classList.remove('spf-turn-playing');
      activeRow = row;
      row?.classList.add('spf-turn-playing');
    }
    const next = follow ? fragment : undefined;
    if (followedFragment === next && !recenter) return;
    followedFragment = next;
    if (next) {
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      centerExcerpt(next, container, reducedMotion ? 'instant' : 'smooth');
    }
  }

  function applyHighlights() {
    const byEvent = new Map();
    for (const anchor of evidenceAnchors) {
      if (!byEvent.has(anchor.eventId)) byEvent.set(anchor.eventId, []);
      byEvent.get(anchor.eventId).push(anchor);
    }
    for (const [id, node] of fragmentNodes) {
      const ranges = byEvent.get(id);
      const original = node.dataset.text;
      if (!ranges) {
        if (node.firstElementChild) node.textContent = original;
        continue;
      }
      const contents = [];
      let end = 0;
      for (const range of ranges.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))) {
        const start = Math.max(end, Math.min(original.length, range.start ?? 0));
        const nextEnd = Math.max(start, Math.min(original.length, range.end ?? original.length));
        if (nextEnd === start) continue;
        contents.push(original.slice(end, start), textNode('mark', original.slice(start, nextEnd)));
        end = nextEnd;
      }
      contents.push(original.slice(end));
      node.replaceChildren(...contents);
    }
  }

  function highlight(anchors) {
    evidenceAnchors = Array.isArray(anchors)
      ? anchors.map(anchor => typeof anchor === 'string' ? { eventId: anchor } : anchor)
      : [];
    applyHighlights();
    const first = evidenceAnchors.map(anchor => fragmentNodes.get(anchor.eventId)).find(Boolean);
    if (!first) return;
    inspect?.();
    first.closest('li')?.focus({ preventScroll: true });
    centerExcerpt(first.firstElementChild ?? first, player.hidden ? container.parentElement : container);
  }

  function renderTurn(group, flags, unrecorded, hasReplay, requestPriority) {
    const row = textNode('li', '', 'turn');
    row.dataset.speaker = group.speaker;
    row.tabIndex = -1;
    if (requestPriority) row.append(requestMarker('div', requestPriority));
    const bubble = textNode('p', '', 'spf-turn-bubble');
    const translation = annotations[group.fragments[0].eventId];
    const observation = voiceTags.get(group.fragments[0].eventId);
    const language = translation && languageNames[translation.language];
    const evidence = new Map();
    for (const fragment of group.fragments) {
      const part = textNode('span', fragment.text, 'spf-fragment');
      if (language) part.lang = translation.language;
      part.dataset.eventId = fragment.eventId;
      part.dataset.text = fragment.text;
      fragmentNodes.set(fragment.eventId, part);
      bubble.append(part);
      for (const flag of flags.get(fragment.eventId) ?? []) evidence.set(flag.text, flag);
    }
    if (language) {
      const english = textNode('span', translation.english ??
        (translation.status === 'pending' ? 'Translating…' : 'Translation unavailable'), 'translation');
      english.lang = 'en';
      bubble.append(english);
    }
    const playable = group.fragments.map(fragment => timedEvents.get(fragment.eventId)).filter(time => time !== undefined);
    const start = playable.length ? Math.min(...playable) : undefined;
    if (start !== undefined) {
      row.dataset.playable = '';
      bubble.setAttribute('role', 'button');
      bubble.tabIndex = 0;
      bubble.addEventListener('keydown', event => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        seek?.(start);
      });
      bubble.addEventListener('click', event => {
        const part = event.target.closest('.spf-fragment');
        const time = part ? timedEvents.get(part.dataset.eventId) : start;
        if (time !== undefined) seek?.(time);
      });
    }
    row.append(bubble);
    if (evidence.size || language || observation) {
      const flagList = textNode('div', '', 'spf-evidence-flags');
      for (const { text, tone, evidence: anchors } of evidence.values()) {
        const flag = textNode(tone === 'red' ? 'button' : 'span', text, 'spf-evidence-flag');
        if (tone === 'red') {
          flag.type = 'button';
          flag.addEventListener('click', () => highlight(anchors));
        }
        flag.dataset.tone = tone;
        flagList.append(flag);
      }
      if (language) flagList.append(textNode('span', language, 'spf-evidence-flag voice'));
      if (observation) flagList.append(textNode('span', observation, 'spf-evidence-flag voice'));
      row.append(flagList);
    }
    const meta = textNode('div', '', 'spf-turn-meta');
    const speaker = { caller: 'Caller', operator: 'Simulated Operator', assistant: 'Atlas AI' }[group.speaker];
    meta.append(speaker + ' · ', elapsedTime(start ?? group.start));
    if (group.speaker !== 'assistant') {
      const cutShort = group.fragments.some(fragment => fragment.playbackState === 'interrupted' || fragment.playbackState === 'stalled');
      if (cutShort) meta.append(' · Playback cut short · Caption may include unspoken words');
      if (group.fragments.some(fragment => fragment.unrecorded || unrecorded.has(fragment.eventId))) meta.append(' · Audio not recorded');
      if (group.matched === false && (hasReplay || !cutShort)) meta.append(hasReplay ? ' · No matched audio' : ' · Audio unverified');
    }
    row.append(meta);
    return row;
  }

  function render({ observations = {}, translations = {}, transcript: fragments = [], details = [], nextSteps = [], handoff, replay, reason }) {
    const notices = nextSteps.filter(step => step.transcriptFlag);
    const requestBoundary = handoff?.requestedAfterSequence;
    const { failure, noticePlayback, connectedAfterSequence } = handoff ?? {};
    const dangerEvidence = handoff?.priority === 'urgent'
      ? (handoff.evidence?.length ? handoff.evidence : (handoff.evidenceIds ?? []).map(eventId => ({ eventId })))
      : [];
    const connectedAt = handoff?.simulated
      ? replay?.handoffOffsetMs ?? handoff.connectedOffsetMs
      : handoff?.connectedOffsetMs === undefined ? undefined : (replay?.durationMs ?? handoff.connectedOffsetMs);
    const hasReplay = Boolean(replay);
    const key = JSON.stringify([observations, translations, fragments, details, notices, requestBoundary, handoff?.priority, dangerEvidence, noticePlayback, failure, connectedAt, connectedAfterSequence, hasReplay, replay?.intervals, replay?.unrecordedApplicationIds, reason]);
    if (renderedKey === key) return;
    timedEvents = new Map();
    for (const { eventId, startMs } of replay?.intervals ?? []) {
      if (!timedEvents.has(eventId)) timedEvents.set(eventId, startMs);
    }
    renderedKey = key;
    annotations = translations;
    voiceTags = new Map(Object.entries(observations));
    const stickToBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 60;
    const active = document.activeElement;
    const focused = [...fragmentNodes].find(([, node]) =>
      node.closest('li') === active || node.parentElement === active || node.closest('li')?.contains?.(active))?.[0];
    const visible = fragmentNodes.size && container.getBoundingClientRect();
    const anchor = !stickToBottom && [...fragmentNodes].find(([, node]) => node.getBoundingClientRect().bottom > visible.top);
    const top = anchor && anchor[1].getBoundingClientRect().top;
    const flags = flagsByEvent(details, notices, dangerEvidence);
    const unrecorded = new Set(replay?.unrecordedApplicationIds);
    fragmentNodes.clear();
    const [before, groups, transferred, failed] = transcriptGroups(fragments, timedEvents, handoff);
    const rows = before.map(group => renderTurn(group, flags, unrecorded, hasReplay));
    if (requestBoundary !== undefined) {
      const noticeFollows = groups[0]?.fragments[0].eventId === 'handoff-notice';
      if (!noticeFollows) rows.push(requestMarker('li', handoff.priority));
      rows.push(...groups.map((group, index) => renderTurn(group, flags, unrecorded, hasReplay, noticeFollows && index === 0 ? handoff.priority : undefined)));
      if (noticePlayback === 'unavailable') {
        rows.push(handoffMarker('li', 'Takeover notice did not finish', '!', 'spf-transcript-transfer-issue'));
      }
      if (connectedAfterSequence !== undefined) {
        rows.push(handoffMarker('li', 'Handed off to simulated operator', '', 'spf-transcript-handoff', connectedAt));
        rows.push(...transferred
          .map(group => renderTurn(group, flags, unrecorded, hasReplay)));
      }
      if (failure) {
        rows.push(handoffMarker('li', failure.label, '!', 'spf-transcript-transfer-issue'));
        rows.push(...failed
          .map(group => renderTurn(group, flags, unrecorded, hasReplay)));
      }
    }
    if (connectedAt !== undefined && connectedAfterSequence === undefined) {
      rows.push(handoffMarker('li', 'Handed off to operator', '', 'spf-transcript-handoff', connectedAt));
    }
    if (reason === 'no_response') {
      const row = textNode('li', '', 'spf-evidence-flags');
      const flag = textNode('span', 'No response · unresolved', 'spf-evidence-flag');
      flag.dataset.tone = 'amber';
      row.append(flag);
      rows.push(row);
    }
    container.replaceChildren(...rows);
    empty.hidden = rows.length > 0;
    container.hidden = rows.length === 0;
    applyHighlights();
    if (focused) {
      const fragment = fragmentNodes.get(focused);
      const row = fragment?.closest('li');
      const target = active?.className === 'spf-turn-bubble' ? fragment?.parentElement
        : active?.type === 'button' ? row?.querySelector?.('button') : row;
      (target ?? row)?.focus({ preventScroll: true });
    }
    const retained = anchor && fragmentNodes.get(anchor[0]);
    if (retained) container.scrollTop += retained.getBoundingClientRect().top - top;
    if (stickToBottom && evidenceAnchors.length === 0) container.scrollTop = container.scrollHeight;
  }

  function reset() {
    renderedKey = undefined;
    annotations = undefined;
    voiceTags = undefined;
    evidenceAnchors = [];
    fragmentNodes.clear();
    container.replaceChildren();
    container.hidden = true;
    empty.hidden = false;
    timedEvents.clear();
    activeRow = undefined;
    followedFragment = undefined;
  }

  return { render, highlight, reset, setPlayback };
}

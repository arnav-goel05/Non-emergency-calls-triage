function textNode(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function groupFragments(fragments) {
  const groups = [];
  const previousBySpeaker = new Map();
  for (const fragment of fragments) {
    if (fragment.streamId === 'assistant:application') previousBySpeaker.clear();
    const start = fragment.displayOffsetMs ?? fragment.offsetMs;
    const end = fragment.displayEndMs ?? fragment.endMs ?? start;
    const previous = previousBySpeaker.get(fragment.speaker);
    if (previous && previous.streamId === fragment.streamId && start - previous.end <= 1550) {
      previous.fragments.push(fragment);
      previous.end = Math.max(previous.end, end);
    } else {
      const group = { speaker: fragment.speaker, streamId: fragment.streamId, start, end, fragments: [fragment] };
      previousBySpeaker.set(fragment.speaker, group);
      groups.push(group);
    }
  }
  return groups;
}

function flagFor(detail, fact, prior = false) {
  const status = [prior && 'Superseded', fact.uncertain && 'Uncertain'].filter(Boolean);
  return {
    text: [detail.label, fact.value, ...status].join(' · '),
    tone: status.length ? 'amber' : 'blue',
    evidence: fact.evidence ?? [],
  };
}

function flagsByEvent(details) {
  const flags = new Map();
  for (const detail of details) {
    const versions = [flagFor(detail, detail), ...(detail.superseded ?? []).map(prior => flagFor(detail, prior, true))];
    for (const flag of versions) {
      for (const { eventId } of flag.evidence) {
        if (!flags.has(eventId)) flags.set(eventId, new Set());
        flags.get(eventId).add(flag);
      }
    }
  }
  return flags;
}

export function createSpfTranscript({ container, empty, note }) {
  const fragmentNodes = new Map();
  let evidenceAnchors = [];
  let renderedKey;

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
    first?.closest('li')?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: 'nearest' });
  }

  function renderTurn(group, flags) {
    const row = textNode('li', '', 'turn');
    row.dataset.speaker = group.speaker;
    row.tabIndex = -1;
    const bubble = textNode('p', '', 'spf-turn-bubble');
    const evidence = new Map();
    for (const fragment of group.fragments) {
      const part = textNode('span', fragment.text, 'spf-fragment');
      part.dataset.eventId = fragment.eventId;
      part.dataset.text = fragment.text;
      fragmentNodes.set(fragment.eventId, part);
      bubble.append(part);
      for (const flag of flags.get(fragment.eventId) ?? []) evidence.set(flag.text, flag.tone);
    }
    row.append(bubble);
    if (evidence.size) {
      const flagList = textNode('div', '', 'spf-evidence-flags');
      for (const [text, tone] of evidence) {
        const flag = textNode('span', text, 'spf-evidence-flag');
        flag.dataset.tone = tone;
        flagList.append(flag);
      }
      row.append(flagList);
    }
    const seconds = Math.max(0, Math.floor(group.start / 1000));
    const timestamp = textNode('time', `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
    timestamp.dateTime = `PT${seconds}S`;
    const meta = textNode('div', '', 'spf-turn-meta');
    meta.append(group.speaker === 'caller' ? 'Caller · ' : 'Atlas AI · ', timestamp);
    row.append(meta);
    return row;
  }

  function render({ transcript: fragments = [], details = [] }) {
    const key = JSON.stringify([fragments, details]);
    if (renderedKey === key) return;
    renderedKey = key;
    const stickToBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 60;
    const focused = [...fragmentNodes].find(([, node]) => node.closest('li') === document.activeElement)?.[0];
    const flags = flagsByEvent(details);
    fragmentNodes.clear();
    container.replaceChildren(...groupFragments(fragments).map(group => renderTurn(group, flags)));
    empty.hidden = fragments.length > 0;
    note.hidden = fragments.length === 0;
    container.hidden = fragments.length === 0;
    applyHighlights();
    if (focused) fragmentNodes.get(focused)?.closest('li')?.focus({ preventScroll: true });
    if (stickToBottom && evidenceAnchors.length === 0) container.scrollTop = container.scrollHeight;
  }

  function reset() {
    renderedKey = undefined;
    evidenceAnchors = [];
    fragmentNodes.clear();
    container.replaceChildren();
    container.hidden = true;
    note.hidden = true;
    empty.hidden = false;
  }

  return { render, highlight, reset };
}

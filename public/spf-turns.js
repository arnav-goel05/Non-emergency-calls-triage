export function wordEdges(text) {
  return { start: /^[\p{L}\p{M}\p{N}?!.,]/u.test(text), end: /[\p{L}\p{M}\p{N}]$/u.test(text) };
}

function groupFragments(fragments, timedEvents) {
  const groups = [];
  const previousBySpeaker = new Map();
  for (const [index, fragment] of fragments.entries()) {
    if (fragment.streamId === 'assistant:application' || fragment.streamId?.endsWith(':scenario')) previousBySpeaker.clear();
    const start = fragment.displayOffsetMs ?? fragment.offsetMs;
    const end = fragment.displayEndMs ?? fragment.endMs ?? start;
    const previous = previousBySpeaker.get(fragment.speaker);
    const matched = fragment.streamId === 'assistant:provider' ? timedEvents.has(fragment.eventId) : undefined;
    const next = fragments[index + 1];
    const briefGap = matched === false && previous?.matched === true &&
      next?.streamId === fragment.streamId && timedEvents.has(next.eventId) &&
      end - start <= 500 && start - previous.end <= 600 &&
      (next.displayOffsetMs ?? next.offsetMs) - end <= 600;
    const prior = previous?.fragments.at(-1);
    const joinsWord = prior && start - previous.end <= 600 &&
      (prior.wordEdges ?? wordEdges(prior.text)).end && (fragment.wordEdges ?? wordEdges(fragment.text)).start;
    const interruptedTail = prior?.playbackState === 'interrupted' &&
      fragment.playbackState === 'interrupted' && start - previous.end <= 600;
    if (previous && previous.streamId === fragment.streamId &&
        (previous.matched === matched || briefGap || joinsWord || interruptedTail) && start - previous.end <= 1550) {
      previous.fragments.push(fragment);
      if (matched) previous.matched = true;
      previous.end = Math.max(previous.end, end);
    } else {
      const group = { speaker: fragment.speaker, streamId: fragment.streamId, start, end, matched, fragments: [fragment] };
      previousBySpeaker.set(fragment.speaker, group);
      groups.push(group);
    }
  }
  return groups;
}

export function transcriptGroups(fragments, timedEvents, handoff) {
  const { requestedAfterSequence: request, connectedAfterSequence: connected, failure } = handoff ?? {};
  const before = [], waiting = [], transferred = [], failed = [];
  for (const fragment of fragments) {
    if (request === undefined || fragment.sequence <= request) before.push(fragment);
    else if (failure && fragment.sequence > failure.afterSequence) failed.push(fragment);
    else if (connected !== undefined && fragment.sequence > connected) transferred.push(fragment);
    else waiting.push(fragment);
  }
  if (handoff?.priority === 'urgent') {
    let continuation = 0;
    let prior = before.at(-1);
    for (const fragment of waiting) {
      if (prior?.streamId !== 'caller:provider' || fragment.streamId !== prior.streamId ||
          fragment.sequence !== prior.sequence + 1 || fragment.offsetMs - (prior.endMs ?? prior.offsetMs) > 600) break;
      continuation++;
      prior = fragment;
    }
    before.push(...waiting.splice(0, continuation));
  }
  return [before, waiting, transferred, failed].map(section => groupFragments(section, timedEvents));
}

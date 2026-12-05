const baseTurnGapMs = 750;
const callerTurnGapMs = 800;
const turnGapMs = { caller: callerTurnGapMs, assistant: baseTurnGapMs };
const assistantHistoryLimit = 64;
export const transcriptDelayMs = 1_250;
const playbackWaitMs = 2_500;
const maxTextLength = 2_000;

const compare = (a, b) => a.start - b.start || a.end - b.end || a.order - b.order;

function updateTurn(turn, fragment) {
  turn.end = Math.max(turn.end, fragment.end);
  turn.receivedAt = Math.max(turn.receivedAt, fragment.receivedAt);
  turn.length += fragment.text.length;
  turn.fragments.push(fragment);
  return turn;
}

function startTurn(role, { start, end, order, receivedAt }) {
  return { role, start, end, order, receivedAt, length: 0, fragments: [] };
}

function shortAssistantInterval({ role, start, end, fragments }) {
  if (role === 'assistant' && end - start <= callerTurnGapMs && fragments.some(({ text }) => text.trim())) {
    return { start, end };
  }
}

export function createLiveTranscript() {
  const pending = { caller: [], assistant: [] };
  const callerIntervals = [];
  const assistantIntervals = [];
  let discardedAssistantEnd = -Infinity;
  const events = new Set();
  let order = 0;

  function add(event, receivedAt) {
    const role = event.type === 'session.input_transcript.delta' ? 'caller'
      : event.type === 'session.output_transcript.delta' ? 'assistant' : undefined;
    const { event_id: id, delta: text, start_ms: start, end_ms: end } = event;
    if (!role || typeof id !== 'string' || !id || typeof text !== 'string' || !text
        || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) return 'invalid';
    const fingerprint = JSON.stringify([role, start, end, text]);
    if (events.has(id) || events.has(fingerprint)) return 'duplicate';
    events.add(id);
    events.add(fingerprint);
    // Unique late text can become a new turn without changing an ID already sent.
    pending[role].push({ start, end, text, receivedAt, order: order++ });
    if (role === 'caller') callerIntervals.push({ start, end, receivedAt });
    return 'buffered';
  }

  function take(now, sessionStart, { closing = false, cutoff, matchOutput } = {}) {
    const completed = [];
    const waitingAssistantIntervals = [];
    const assistantBetween = (intervals, before, after) =>
      intervals.some(({ start, end }) => start >= before && end <= after);
    const callerBetween = (before, after, playbackStart) => callerIntervals.some(({ start, end, receivedAt }) => {
      // Provider caption edges can straddle either reply. Most of the caller
      // caption must fall in the gap to distinguish it from incidental overlap.
      const gapOverlap = Math.min(end, after) - Math.max(start, before);
      return gapOverlap > (end - start) / 2 && (playbackStart === undefined || !(receivedAt < playbackStart))
        && (cutoff === undefined || sessionStart + end <= cutoff);
    });
    function joinAcrossCallerCaption(left, right, playbackStart) {
      if (right.start - left.end > baseTurnGapMs || left.length + right.length > maxTextLength
          || !callerBetween(left.end, right.start) || callerBetween(left.end, right.start, playbackStart)) return;
      return [...left.fragments, ...right.fragments].reduce(updateTurn, startTurn('assistant', left));
    }

    // Resolve assistant source bounds before deciding whether caller captions join.
    for (const role of ['assistant', 'caller']) {
      const turns = [];
      const waitingOnAssistant = new Set();
      for (const fragment of pending[role].sort(compare)) {
        // Assistant output is checked against drained local playback at close.
        if (role === 'caller' && cutoff !== undefined && sessionStart + fragment.end > cutoff) continue;
        let turn = turns.at(-1);
        const parts = fragment.text.length <= maxTextLength ? [fragment.text] : fragment.text.match(/[\s\S]{1,1000}/gu);
        for (const text of parts) {
          const gap = turn ? fragment.start - turn.end : Infinity;
          const extendedCallerGap = role === 'caller' && gap > baseTurnGapMs && gap <= callerTurnGapMs;
          // Late captions crossing discarded history cannot safely use the extension.
          const interveningAssistant = extendedCallerGap
            && (turn.end < discardedAssistantEnd || assistantBetween(assistantIntervals, turn.end, fragment.start));
          if (!turn || gap > turnGapMs[role] || turn.length + text.length > maxTextLength
              || interveningAssistant || (role === 'assistant' && callerBetween(turn.end, fragment.start))) {
            turn = startTurn(role, fragment);
            turns.push(turn);
          } else if (extendedCallerGap && assistantBetween(waitingAssistantIntervals, turn.end, fragment.start)) {
            // A pending prefix can still gain a suffix that overlaps a caller caption.
            waitingOnAssistant.add(turn);
          }
          updateTurn(turn, { ...fragment, text });
        }
      }
      pending[role] = [];
      const playback = role === 'assistant' ? matchOutput?.(turns, cutoff, callerBetween, joinAcrossCallerCaption) : undefined;
      let earlierTurnWaiting = false;
      for (const turn of playback?.turns ?? turns) {
        const deadline = Math.max(sessionStart + turn.end, turn.receivedAt) + transcriptDelayMs;
        const blockedByAssistant = waitingOnAssistant.has(turn);
        const waiting = now < deadline || blockedByAssistant
          || (playback?.pending(turn) && now < turn.receivedAt + playbackWaitMs);
        if (!closing && (waiting || earlierTurnWaiting)) {
          earlierTurnWaiting ||= Boolean(playback) || blockedByAssistant;
          pending[role].push(...turn.fragments);
          // Keep a caller waiting on the original bounds until playback finalizes the join.
          for (const group of playback?.splitGroups?.(turn) ?? [turn]) {
            const interval = shortAssistantInterval(group);
            if (interval) waitingAssistantIntervals.push(interval);
          }
        } else {
          // Preserve the full caption group even if playback supports only a prefix.
          const assistantInterval = shortAssistantInterval(turn);
          if (assistantInterval) {
            assistantIntervals.push(assistantInterval);
            if (assistantIntervals.length > assistantHistoryLimit) {
              discardedAssistantEnd = Math.max(discardedAssistantEnd, assistantIntervals.shift().end);
            }
          }
          const status = playback?.finish(turn);
          const supported = playback?.supportedCount?.(turn) ?? turn.fragments.length;
          if (supported === turn.fragments.length || status === 'unresolved') {
            if (playback) turn.playback = status;
            completed.push(turn);
          } else {
            const before = turn.fragments.slice(0, supported);
            const after = turn.fragments.slice(supported);
            completed.push(
              { ...before.reduce(updateTurn, startTurn(role, before[0])), playback: status },
              { ...after.reduce(updateTurn, startTurn(role, after[0])), playback: 'unresolved' },
            );
          }
        }
      }
    }
    return completed.sort(compare);
  }

  return { add, take };
}

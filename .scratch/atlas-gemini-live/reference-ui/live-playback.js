const sampleMs = 25;
const drainMs = 320;
const quietLevel = 0.007;
const alignmentMs = 220;
const captionOnsetWindowMs = 750;
const captionQuietMs = 750;
const captionTimestampStepMs = 200;
const overlaps = (a, b) => a.first <= b.last && b.first <= a.last;
const captionRanges = ({ fragments }) => fragments.map(({ start, end, receivedAt }) => ({ start, end, receivedAt }));
const drainedBy = (burst, cutoff = Infinity) => burst.drainedAt !== undefined && burst.drainedAt <= cutoff;

function orderedMatches(rows) {
  // The earliest and latest complete ordered pairings bound every possible
  // pairing. Commit only pairs shared by both, or pairs independent of a conflict.
  let after = -1;
  const earliest = rows.map(({ options }) => {
    const match = options.find(({ first }) => first > after);
    if (match) after = match.last;
    return match;
  });
  let before = Infinity;
  const latest = [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const match = rows[index].options.findLast(({ last }) => last < before);
    if (match) before = match.first;
    latest[index] = match;
  }
  if (earliest.every(Boolean)) {
    return earliest.map((match, index) => match === latest[index] ? match : undefined);
  }
  return rows.map(({ options }, index) => {
    const [only] = options;
    if (options.length === 1 && rows.every((row, other) =>
      other === index || row.options.every((candidate) =>
        other < index ? candidate.last < only.first : only.last < candidate.first))) return only;
  });
}

// WebRTC keeps playing a continuous media track, even between spoken replies.
export function createPlaybackTimeline(onActivity) {
  const windows = [];
  const bursts = [];
  const bindings = [];
  let sampledAt = -Infinity;
  let signalAt = -Infinity;
  let speaking = false;
  let audible = false;

  function sample(at, signal, canHear) {
    sampledAt = at;
    let burst = bursts.at(-1);
    if (signal && (!burst || burst.drainedAt !== undefined)) {
      burst = { start: at, end: at, muted: false };
      bursts.push(burst);
    }
    if (signal) {
      burst.end = at;
      signalAt = at;
    } else if (burst && at - burst.end >= drainMs) {
      burst.drainedAt ??= at;
    }
    if (burst && at - burst.end < drainMs && !canHear) burst.muted = true;
    const playing = at - signalAt < drainMs;
    const hearing = playing && canHear;
    if (signal && hearing) {
      const last = windows.at(-1);
      if (audible && last) last.end = at;
      else windows.push({ start: at - sampleMs, end: at });
    }
    if (speaking !== playing || audible !== hearing) {
      speaking = playing;
      audible = hearing;
      onActivity({ speaking, audible });
    }
  }

  function heard(start, end) {
    return windows.some((window) => start < window.end + alignmentMs && end > window.start - alignmentMs);
  }

  function matchingSpan(first, duration) {
    const captionEnd = bursts[first].start + duration;
    for (let last = first; last < bursts.length; last++) {
      const burst = bursts[last];
      if (burst.end + drainMs + sampleMs >= captionEnd) {
        if (burst.end <= captionEnd + captionQuietMs) return { first, last };
        return;
      }
      const next = bursts[last + 1];
      // A provider group can cover a natural pause across two local drains.
      // Allow the sampled edges to move the measured gap by one interval.
      if (!next || next.start > captionEnd || next.start - burst.end > captionQuietMs + sampleMs) return;
    }
  }

  function canContinue(binding, { ranges, providerStart, providerEnd }, callerBetween) {
    const { base } = binding;
    const runs = bursts.slice(binding.first, binding.last + 1);
    return !callerBetween(binding.providerEnd, providerStart) && bindings.every((other) => other === binding
      || other.providerEnd <= providerStart || other.providerStart >= providerEnd)
      && ranges.every((range) =>
        !binding.ranges.some(({ start, end }) => start === range.start && end === range.end)
        && runs.some(({ start, end }) => start <= base + range.start && base + range.start <= end
          && base + range.end <= end + drainMs + sampleMs));
  }

  function canBind(span) {
    return bindings.every((binding) => !overlaps(span, binding) && (binding.last < span.first
      ? binding.providerEnd <= span.providerStart : span.providerEnd <= binding.providerStart));
  }

  function supportsFragment(runs, { start, receivedAt }, base) {
    const projectedStart = base + start;
    if (Math.abs(receivedAt - projectedStart) > captionOnsetWindowMs) return false;
    // Provider timestamps are approximate. Accept one step near an observed
    // edge, but require a receipt before drain for text projected after it.
    return runs.some((run) => run.start - captionTimestampStepMs <= projectedStart
      && projectedStart <= run.end + captionTimestampStepMs
      && (projectedStart <= run.end || receivedAt <= run.end + drainMs + sampleMs));
  }

  function captionBase(span, { ranges, providerStart, providerEnd }, cutoff) {
    const runs = bursts.slice(span.first, span.last + 1);
    const base = runs[0].start - providerStart;
    const missing = ranges.findIndex((range) => !supportsFragment(runs, range, base));
    if (missing === -1) return base;
    if (runs.length !== 2 || missing === 0 || missing === ranges.length - 1) return;
    const [earlier, later] = runs;
    const [previous, range, following] = ranges.slice(missing - 1, missing + 2);
    const captionGap = range.start - previous.end;
    if (captionGap < captionTimestampStepMs) return;

    // The first caption can lag the audio onset within a provider timestamp
    // step. Recheck the whole reply at one offset when the caption pause fits
    // between the last signal and observed drain, and playback resumes in time
    // for the following fragment.
    const shift = later.start - (base + range.start) - captionTimestampStepMs;
    if (shift <= 0 || shift > captionTimestampStepMs
      || Math.abs(range.receivedAt - (base + range.start)) > captionOnsetWindowMs
      || captionGap > later.start - earlier.end + captionTimestampStepMs
      || captionGap < later.start - earlier.drainedAt - captionTimestampStepMs) return;
    const adjusted = base + shift;
    const nextStart = adjusted + following.start;
    if (adjusted + previous.start > earlier.end || adjusted + previous.end > earlier.drainedAt
      || nextStart < later.start || nextStart > later.end
      || adjusted + providerEnd > later.end + drainMs + sampleMs) return;
    // When the match relies on the first run's drain, keep the existing prefix
    // search available unless the second run was audible through its own drain.
    const extendsIntoDrain = adjusted + previous.end > earlier.end
      || captionGap < later.start - earlier.end - captionTimestampStepMs;
    if (extendsIntoDrain && (later.muted || !drainedBy(later, cutoff))) return;
    // A possible competing onset must stay ambiguous without exact alignment.
    if (bursts.some((burst) => burst !== earlier
      && Math.abs(burst.start - ranges[0].receivedAt) <= captionOnsetWindowMs)) return;
    if (ranges.every((item, index) => (index <= missing || supportsFragment(runs, item, base))
      && supportsFragment(runs, item, adjusted))) return adjusted;
  }

  function candidateOptions(ranges, callerBetween, cutoff) {
    const range = { providerStart: ranges[0].start, providerEnd: Math.max(...ranges.map(({ end }) => end)), ranges };
    const duration = range.providerEnd - range.providerStart;
    const { receivedAt } = ranges[0];
    // Receipt limits possible onsets. Approximate provider intervals constrain
    // their order and duration, while the browser samples establish playback.
    const fresh = bursts.flatMap((burst, index) => {
      if (Math.abs(burst.start - receivedAt) > captionOnsetWindowMs) return [];
      const span = matchingSpan(index, duration);
      if (!span) return [];
      const base = captionBase(span, range, cutoff);
      if (base === undefined) return [];
      const candidate = { ...span, ...range, base };
      return canBind(candidate) ? [candidate] : [];
    });
    const continuation = bindings.filter((binding) => canContinue(binding, range, callerBetween));
    return { range, fresh, continuation };
  }

  function candidates(ranges, callerBetween, cutoff) {
    const { range, fresh, continuation } = candidateOptions(ranges, callerBetween, cutoff);
    if (!continuation.length) return fresh;
    if (continuation.length === 1 && !fresh.length) return [{ ...range, binding: continuation[0] }];
    return [];
  }

  function rejoinChoices(choices, cutoff, callerBetween, joinAcrossCallerCaption) {
    function hasCandidate(turn, conflicts) {
      const ranges = captionRanges(turn);
      while (ranges.length) {
        const { fresh, continuation } = candidateOptions(ranges, callerBetween, cutoff);
        if (fresh.some(conflicts) || continuation.some(conflicts)) return true;
        ranges.pop();
      }
      return false;
    }

    const joined = [];
    for (let index = 0; index < choices.length; index++) {
      const left = choices[index];
      const right = choices[index + 1];
      const [suffix] = right?.options ?? [];
      const burst = bursts[suffix?.first];
      // The split left the prefix without an association. Require the existing
      // suffix to point to one fully drained audible run before adding words.
      if (left.options.length || !burst || right.options.length !== 1 || suffix.first !== suffix.last
          || suffix.ranges.length !== right.turn.fragments.length || burst.muted || !drainedBy(burst, cutoff)) {
        joined.push(left);
        continue;
      }

      const turn = joinAcrossCallerCaption(left.turn, right.turn, burst.start);
      const options = turn ? candidates(captionRanges(turn), callerBetween, cutoff) : [];
      const [whole] = options;
      // Check prefix matches too so existing bindings and competing
      // captions retain their playback associations.
      if (options.length === 1 && whole.first === suffix.first && whole.last === suffix.last
          && !choices.some(({ turn }, other) => hasCandidate(turn, (candidate) => {
            if (other === index) return true;
            if (other === index + 1) return candidate.first !== whole.first || candidate.last !== whole.last;
            return other < index
              ? candidate.last >= whole.first || turn.end > whole.providerStart
              : candidate.first <= whole.last || turn.start < whole.providerEnd;
          }))) {
        joined.push({ turn, options, splitGroups: [left.turn, right.turn] });
        index++;
      } else {
        joined.push(left);
      }
    }
    return joined;
  }

  function matchCaptions(turns, cutoff, callerBetween = () => false, joinAcrossCallerCaption) {
    if (!bursts.length) return { pending: () => true, finish: () => 'unresolved' };
    let choices = turns.map((turn) => {
      const ranges = captionRanges(turn);
      while (ranges.length) {
        const options = candidates(ranges, callerBetween, cutoff);
        if (options.length) return { turn, options };
        // A suffix can outlast the observed playback. Keep looking for a
        // supported prefix without giving the suffix a new playback anchor.
        ranges.pop();
      }
      return { turn, options: [] };
    });
    if (joinAcrossCallerCaption) choices = rejoinChoices(choices, cutoff, callerBetween, joinAcrossCallerCaption);
    const fresh = choices.filter(({ options }) => options.length && !options[0].binding);
    const ordered = orderedMatches(fresh);
    const matches = new Map(fresh.map(({ turn }, index) => [turn, ordered[index]]));
    for (const { turn, options } of choices) {
      if (options[0]?.binding) matches.set(turn, options[0]);
    }

    function drained(match) {
      if (!match) return false;
      const last = bursts[(match.binding ?? match).last];
      return drainedBy(last, cutoff) && (cutoff !== undefined || sampledAt - last.end >= captionQuietMs);
    }

    const splitGroups = new Map(choices.filter(({ splitGroups }) => splitGroups)
      .map(({ turn, splitGroups }) => [turn, splitGroups]));
    return {
      turns: choices.map(({ turn }) => turn),
      splitGroups: (turn) => splitGroups.get(turn),
      supportedCount: (turn) => matches.get(turn)?.ranges.length,
      pending(turn) {
        const match = matches.get(turn);
        return match?.ranges.length !== turn.fragments.length || !drained(match);
      },
      finish(turn) {
        const match = matches.get(turn);
        if (!match) return 'unresolved';
        if (!drained(match)) return 'unheard';
        if (match.binding) {
          if (!canContinue(match.binding, match, callerBetween)) return 'unresolved';
          match.binding.ranges.push(...match.ranges);
          match.binding.providerEnd = Math.max(match.binding.providerEnd, match.providerEnd);
          return match.binding.status;
        }
        if (!canBind(match)) return 'unresolved';
        match.status = bursts.slice(match.first, match.last + 1).some(({ muted }) => muted) ? 'unheard' : 'heard';
        bindings.push(match);
        return match.status;
      },
    };
  }

  return { sample, heard, matchCaptions, speaking: () => speaking };
}

export function createLivePlayback(audio, onActivity) {
  const timeline = createPlaybackTimeline(onActivity);
  const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  let context;
  let interval;
  let closed = false;
  try {
    context = new AudioContext();
    const resumed = context.resume();
    void resumed.catch(() => {});
  } catch {
    // Voice setup can report missing playback instrumentation when the track arrives.
  }

  function attach(stream) {
    if (closed || !context || interval !== undefined) return false;
    try {
      const source = context.createMediaStreamSource(stream);
      const analyser = source.connect(context.createAnalyser());
      analyser.fftSize = 512;
      const samples = new Float32Array(analyser.fftSize);
      interval = setInterval(() => {
        const canHear = audio.srcObject === stream && !audio.paused && !audio.muted && audio.volume > 0 && audio.readyState >= 2;
        analyser.getFloatTimeDomainData(samples);
        const energy = samples.reduce((sum, sample) => sum + sample * sample, 0);
        const signal = context.state === 'running' && energy > samples.length * quietLevel ** 2;
        timeline.sample(performance.now(), signal, canHear);
      }, sampleMs);
      return true;
    } catch {
      return false;
    }
  }

  function stop() {
    if (closed) return;
    closed = true;
    clearInterval(interval);
    void context?.close().catch(() => {});
  }

  return { attach, stop, heard: timeline.heard, matchCaptions: timeline.matchCaptions, speaking: timeline.speaking };
}

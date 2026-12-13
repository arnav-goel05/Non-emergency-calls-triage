const maxDurationMs = 20 * 60_000;
export const maxReplayBytes = 62 * 1024 * 1024;
const maxMetadataBytes = 2 * 1024 * 1024;

function invalid() {
  throw Object.assign(new Error('Invalid call recording.'), { status: 400, spfPublic: true });
}

function inputSpan(span, duration) {
  return Array.isArray(span) && span.length === 2 && span.every(Number.isSafeInteger) &&
    span[0] >= 0 && span[1] > span[0] && span[1] <= duration;
}

function validateSpans(spans, duration) {
  if (!Array.isArray(spans) || spans.length > 24_000) invalid();
  let end = 0;
  for (const span of spans) {
    if (!inputSpan(span, duration) || span[0] < end) invalid();
    end = span[1];
  }
}

function parseReplay(body) {
  if (body.length < 50) invalid();
  const metadataSize = body.readUInt32LE(0);
  if (metadataSize > maxMetadataBytes || 4 + metadataSize + 44 >= body.length) invalid();
  const wav = body.subarray(4 + metadataSize);
  let data;
  try {
    data = JSON.parse(body.toString('utf8', 4, 4 + metadataSize));
  } catch {
    invalid();
  }
  const rate = wav.readUInt32LE(24);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt32LE(4) !== wav.length - 8 ||
      wav.toString('ascii', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || rate < 8000 || rate > 24_000 ||
      wav.readUInt32LE(28) !== rate * 2 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 ||
      wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44 || wav.length % 2) invalid();
  const duration = Math.floor((wav.length - 44) / 2 / rate * 1000);
  if (duration < 1 || duration > maxDurationMs || data?.durationMs !== duration ||
      (data.missingApplicationAudio !== undefined && typeof data.missingApplicationAudio !== 'boolean') ||
      !Number.isSafeInteger(data.offerOffsetMs) || Math.abs(data.offerOffsetMs) > maxDurationMs ||
      !Array.isArray(data.waveform) || data.waveform.length !== 140 ||
      !data.waveform.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) invalid();
  for (const source of ['caller', 'provider', 'application', 'rawProvider']) validateSpans(data[source], duration);
  if (![data.caller, data.provider, data.application].some(spans => spans.length)) invalid();
  if (!Array.isArray(data.captions) || data.captions.length > 6000 || !data.captions.every(entry =>
    Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(entry[0]) &&
    Number.isSafeInteger(entry[1]) && entry[1] >= -200 && entry[1] <= maxDurationMs)) invalid();
  if (!Array.isArray(data.local) || data.local.length > 6000 || !data.local.every(entry =>
    Array.isArray(entry) && entry.length === 3 && typeof entry[0] === 'string' && /^[a-zA-Z0-9_:.\-]{1,100}$/.test(entry[0]) &&
    inputSpan(entry.slice(1), duration))) invalid();
  if (data.providerTurns !== undefined &&
      (!Array.isArray(data.providerTurns) || data.providerTurns.length > 600 || !data.providerTurns.every(entry =>
        Array.isArray(entry) && (entry.length === 4 || entry.length === 5 && entry[4] === 'interrupted') &&
        entry.slice(0, 2).every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) &&
        inputSpan(entry.slice(2, 4), duration)))) invalid();
  return { data, wav };
}

function speechBursts(spans, gap) {
  const bursts = [];
  for (const [start, end] of spans) {
    const current = bursts.at(-1);
    if (current && start - current.end <= gap) current.end = end;
    else bursts.push({ start, end });
  }
  return bursts;
}

function firstEndingAfter(spans, time, endOf) {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (endOf(spans[mid]) <= time) low = mid + 1;
    else high = mid;
  }
  return low;
}

const spanEnd = span => span[1];
const burstEnd = burst => burst.end;

function overlap(spans, start, end, eventId) {
  const intervals = [];
  if (end <= start) return intervals;
  for (let index = firstEndingAfter(spans, start, spanEnd); index < spans.length; index++) {
    const [from, to] = spans[index];
    if (from >= end) break;
    intervals.push({ startMs: Math.max(start, from), endMs: Math.min(end, to), eventId });
  }
  return intervals;
}

function nearbyEnd(bursts, time, latest) {
  const next = firstEndingAfter(bursts, time, burstEnd);
  const before = bursts[next - 1]?.end;
  const after = bursts[next]?.end;
  return Math.min(250, before <= latest ? time - before : Infinity, after <= latest ? after - time : Infinity);
}

function alignCallerFragment(fragment, receipt, bursts, previous) {
  const duration = fragment.endMs > fragment.offsetMs ? fragment.endMs - fragment.offsetMs : undefined;
  const earliest = receipt - 1500 - (duration ?? 0);
  const latest = receipt + 150;
  const carriedStart = previous && previous.start + fragment.offsetMs - previous.offset;
  const minimumStart = previous ? previous.start + 1 : 0;
  const candidates = [];
  for (let index = firstEndingAfter(bursts, earliest, burstEnd); index < bursts.length; index++) {
    const burst = bursts[index];
    if (burst.start > latest) break;
    function candidate(start, continued) {
      if (start < minimumStart || start > latest) return;
      const end = duration === undefined ? burst.end : start + duration;
      if (duration !== undefined && end > latest) return;
      const boundaryFit = duration === undefined ? 0 : nearbyEnd(bursts, end, latest);
      const receiptDistance = Math.abs(receipt - end);
      // Receipt times are a search constraint. The duration and decoded
      // boundaries distinguish nearby sounds even when captions arrive late.
      const score = boundaryFit + receiptDistance / 4 - (continued ? 120 : 0);
      candidates.push({ start, end, score, offset: fragment.offsetMs, eventId: fragment.eventId });
    }
    const carriesIntoBurst = carriedStart >= burst.start && carriedStart < burst.end;
    candidate(burst.start, carriesIntoBurst && carriedStart === burst.start);
    if (carriesIntoBurst && carriedStart > burst.start) candidate(carriedStart, true);
  }
  candidates.sort((first, second) => first.score - second.score);
  const [best, next] = candidates;
  // Distinct starts with similar evidence can't support a reliable seek.
  return best && (!next || next.score - best.score >= 40 || Math.abs(best.start - next.start) <= 50) ? best : undefined;
}

function captionOrder(a, b) {
  return a.offsetMs - b.offsetMs || a.sequence - b.sequence;
}

function captionReceipt(fragment, marks, data) {
  return marks.get(fragment.eventId) ?? data.offerOffsetMs + fragment.receiptMs;
}

function callerIntervals(fragments, marks, data) {
  const bursts = speechBursts(data.caller, 280);
  const aligned = [];
  // A scenario clip has a measured playback window. Delayed captions can
  // otherwise match a later syllable, skipping the opening on a turn seek.
  const clips = data.local.filter(([id]) => /^caller-clip:\d+$/.test(id));
  let index = 0;
  for (const fragment of fragments.sort(captionOrder)) {
    const receipt = captionReceipt(fragment, marks, data);
    while (index < clips.length && clips[index][2] <= receipt) index++;
    const clip = clips[index];
    if (clip && receipt >= clip[1]) {
      index++;
      const [, from, to] = clip;
      const first = data.caller[firstEndingAfter(data.caller, from, spanEnd)];
      if (first && first[0] < to && first[0] <= receipt && from > (aligned.at(-1)?.start ?? -1)) {
        const start = Math.max(first[0], from);
        const duration = fragment.endMs > fragment.offsetMs ? fragment.endMs - fragment.offsetMs : first[1] - start;
        aligned.push({ start, end: Math.min(to, start + duration), offset: fragment.offsetMs, eventId: fragment.eventId });
        continue;
      }
    }
    const match = alignCallerFragment(fragment, receipt, bursts, aligned.at(-1));
    if (match) aligned.push(match);
  }
  return aligned.flatMap(({ start, end, eventId }, index) =>
    overlap(data.caller, start, Math.min(end, aligned[index + 1]?.start ?? Infinity), eventId));
}

const assistantReceiptLag = 900;
const assistantReceiptLead = 650;
const assistantMatchScore = 460;
const alignmentMargin = 40;
const onsetTolerance = 50;
// Bound alignment work for sessions with densely overlapping caption windows.
const maxPlacementWork = 120_000;
const maxAlignmentCells = 500_000;

function providerBursts(raw, heard) {
  const bursts = [];
  let epoch = 0;
  let wasMuted = false;
  function append(start, end, muted) {
    if (end <= start) return;
    const last = bursts.at(-1);
    // A muted onset after silence can anchor a caption separately. A mute
    // within continuous decoded activity keeps its previously played prefix.
    const mutedOnset = muted && !wasMuted && start > last?.end;
    if (mutedOnset || (wasMuted && !muted)) epoch++;
    if (last?.epoch === epoch && start - last.end <= 280) {
      last.end = end;
      last.cut ||= muted;
    } else {
      bursts.push({ start, end, epoch, cut: muted });
    }
    wasMuted = muted;
  }
  // Both tracks are measured on the same recording clock with the same
  // activity threshold. Raw-only activity is evidence of a closed gate.
  let audible = 0;
  for (const [start, end] of raw) {
    let cursor = start;
    while (audible < heard.length && heard[audible][0] < end) {
      const [from, to] = heard[audible];
      if (to > cursor) {
        append(cursor, from, true);
        append(Math.max(cursor, from), Math.min(end, to), false);
        cursor = Math.min(end, to);
      }
      if (to > end) break;
      audible++;
    }
    append(cursor, end, true);
  }
  return bursts;
}

function assistantRange(caption, start, expectedEnd, boundary, cut, cutoff = boundary) {
  const end = Math.min(expectedEnd, cutoff);
  if (end <= start || (!cut && end <= caption.receipt - assistantReceiptLag)) return;
  const boundaryPenalty = Math.min(250, Math.abs(expectedEnd - boundary));
  const receiptPenalty = Math.max(start - caption.receipt, caption.receipt - end, 0) / 4;
  // Matching a plausible fragment is stronger evidence than receipt proximity
  // alone. A delay or truncated burst can make even a correct match imperfect.
  return { start, end, cut, score: assistantMatchScore - boundaryPenalty - receiptPenalty };
}

function assistantPlacements(captions, bursts) {
  const rows = captions.map(() => []);
  const gatedBursts = bursts.flatMap((burst, index) => burst.cut ? [{ ...burst, index }] : []);
  let work = 0;
  for (const [row, caption] of captions.entries()) {
    const earliest = caption.receipt - assistantReceiptLag - (caption.duration ?? 0);
    const nearby = firstEndingAfter(bursts, earliest, burstEnd);
    const oldCuts = firstEndingAfter(gatedBursts, earliest, burstEnd);
    // Scan historical cuts, then the normal receipt window. Only cut
    // origins can still matter when a delayed receipt falls outside it.
    for (let candidate = 0; candidate < oldCuts + bursts.length - nearby; candidate++) {
      const index = candidate < oldCuts ? gatedBursts[candidate].index : nearby + candidate - oldCuts;
      const { start: onset, end: onsetBurstEnd, epoch, cut } = bursts[index];
      if (onset > caption.receipt + assistantReceiptLead) break;
      const preceding = [];
      let prefixScore = 0;
      for (let lastRow = row; lastRow < captions.length; lastRow++) {
        const last = captions[lastRow];
        const start = onset + last.offset - caption.offset;
        if (start > last.receipt + assistantReceiptLead) break;
        const expectedEnd = last.duration === undefined ? onsetBurstEnd : start + last.duration;

        // The fragment can end at any compatible decoded boundary. Keeping
        // clipped alternatives allows the next fragment to claim a later burst.
        for (let endIndex = index; endIndex < bursts.length; endIndex++) {
          const burst = bursts[endIndex];
          if (burst.epoch !== epoch || burst.start >= expectedEnd || burst.start > last.receipt + assistantReceiptLead) break;
          work += preceding.length + 1;
          if (work > maxPlacementWork) return;
          const range = assistantRange(last, start, expectedEnd, burst.end, cut);
          if (range) rows[row].push({
            ranges: [...preceding, range], start: onset, end: range.end, nextRow: lastRow + 1,
            score: prefixScore + range.score,
          });
        }

        // An interior caption start needs an anchor in this same burst. Bundle
        // it with its predecessors, which must finish before that interior start.
        const next = captions[lastRow + 1];
        if (!next || last.duration === undefined) break;
        const nextStart = onset + next.offset - caption.offset;
        if (nextStart >= onsetBurstEnd || nextStart <= start || nextStart < expectedEnd - onsetTolerance) break;
        const anchored = assistantRange(last, start, expectedEnd, onsetBurstEnd, cut, nextStart);
        if (!anchored) break;
        preceding.push(anchored);
        prefixScore += anchored.score;
      }
    }
  }
  return rows;
}

function alignmentTables(rows, startRow, height, columns, placementValue) {
  const width = columns.size;
  const table = () => Array.from({ length: height }, () => new Float64Array(width));
  const before = table();
  const after = table();

  // The prefix and suffix tables score monotone, non-overlapping paths with
  // optional gaps in both the audio and the transcript.
  for (let i = 0; i < height - 1; i++) {
    for (let column = 0; column < width; column++) {
      before[i][column] = Math.max(before[i][column], before[i][column - 1] ?? 0, before[i - 1]?.[column] ?? 0);
    }
    for (const placement of rows[startRow + i]) {
      const { start, end, nextRow } = placement;
      const target = before[nextRow - startRow];
      const column = columns.get(end);
      target[column] = Math.max(target[column], before[i][columns.get(start)] + placementValue(placement));
    }
  }

  for (let i = height - 2; i >= 0; i--) {
    for (const placement of rows[startRow + i]) {
      const { start, end, nextRow } = placement;
      const column = columns.get(start);
      after[i][column] = Math.max(after[i][column], placementValue(placement) + after[nextRow - startRow][columns.get(end)]);
    }
    for (let column = width - 1; column >= 0; column--) {
      after[i][column] = Math.max(after[i][column], after[i][column + 1] ?? 0, after[i + 1][column]);
    }
  }

  return { before, after };
}

function gateAmbiguities(rows, startRow, height, columns) {
  const cutOrigins = [];
  const audibleRows = new Set();
  const { before, after } = alignmentTables(rows, startRow, height, columns, placement => placement.ranges.length);
  for (let i = 0; i < height - 1; i++) {
    for (const { start, end, nextRow, ranges } of rows[startRow + i]) {
      if (before[i][columns.get(start)] + ranges.length + after[nextRow - startRow][columns.get(end)] !== after[0][0]) continue;
      for (const [offset, range] of ranges.entries()) {
        const row = i + offset;
        if (range.cut) {
          const origin = cutOrigins[row] ??= { earliest: Infinity, latest: -Infinity };
          origin.earliest = Math.min(origin.earliest, range.start);
          origin.latest = Math.max(origin.latest, range.start);
        } else {
          audibleRows.add(row);
        }
      }
    }
  }
  return { cutOrigins, audibleRows };
}

// A Fenwick tree over audio boundaries stores the best coverage ending at
// or before a boundary. Reversing the columns gives the same lookup for suffixes.
function coverageFrontier(width) {
  const best = new Int32Array(width + 1);
  return {
    include(column, coverage) {
      for (let i = column + 1; i <= width; i += i & -i) best[i] = Math.max(best[i], coverage);
    },
    at(column) {
      let coverage = 0;
      for (let i = column + 1; i > 0; i -= i & -i) coverage = Math.max(coverage, best[i]);
      return coverage;
    },
  };
}

function keepMaxCoveragePlacements(rows, startRow, endRow, columns) {
  const endingAt = Array.from({ length: endRow - startRow + 1 }, () => []);
  const prefix = coverageFrontier(columns.size);
  const coverageThrough = new Map();
  let maximum = 0;
  // Publish a path only once it has finished on the caption axis. The
  // frontier query then checks that it has also finished on the audio axis.
  for (let row = startRow; row < endRow; row++) {
    for (const placement of endingAt[row - startRow]) {
      prefix.include(columns.get(placement.end), coverageThrough.get(placement));
    }
    for (const placement of rows[row]) {
      const covered = prefix.at(columns.get(placement.start)) + placement.ranges.length;
      coverageThrough.set(placement, covered);
      endingAt[placement.nextRow - startRow].push(placement);
      maximum = Math.max(maximum, covered);
    }
  }

  const suffix = coverageFrontier(columns.size);
  const reversed = time => columns.size - 1 - columns.get(time);
  const coverageAfter = new Map();
  for (let row = endRow; row > startRow; row--) {
    for (const placement of endingAt[row - startRow]) {
      coverageAfter.set(placement, suffix.at(reversed(placement.end)));
    }
    rows[row - 1] = rows[row - 1].filter(placement => {
      const continuation = coverageAfter.get(placement);
      suffix.include(reversed(placement.start), continuation + placement.ranges.length);
      return coverageThrough.get(placement) + continuation === maximum;
    });
  }
}

function confidentlyPlaced(rows, startRow, endRow, matches, requireCoverage) {
  const boundaries = new Set();
  for (let row = startRow; row < endRow; row++) {
    for (const placement of rows[row]) {
      boundaries.add(placement.start);
      boundaries.add(placement.end);
    }
  }
  const columns = new Map([...boundaries].sort((a, b) => a - b).map((time, column) => [time, column]));
  const height = endRow - startRow + 1;
  const width = columns.size;
  if (!width) return;
  const hasCut = rows.slice(startRow, endRow).some(placements =>
    placements.some(placement => placement.ranges.some(range => range.cut)));
  if (height * width > maxAlignmentCells) {
    // A historical cut can connect unrelated turns with placements that
    // cannot be part of a maximum-coverage path. Keep every viable origin
    // and split again before spending any time on the dense tables.
    if (hasCut && !requireCoverage) {
      keepMaxCoveragePlacements(rows, startRow, endRow, columns);
      matchAssistantRows(rows, matches, startRow, endRow, true);
    }
    return;
  }
  const gate = hasCut ? gateAmbiguities(rows, startRow, height, columns) : undefined;
  // Preserve coverage when a delayed cut has less timing evidence than
  // nearby audible placements. Timing only ranks paths of the same coverage.
  const coverageWeight = height * assistantMatchScore + alignmentMargin;
  const value = hasCut || requireCoverage
    ? placement => coverageWeight * placement.ranges.length + Math.max(0, placement.score)
    : placement => placement.score;
  const { before, after } = alignmentTables(rows, startRow, height, columns, value);
  const competitive = after[0][0] - alignmentMargin;
  const support = Array.from({ length: height - 1 }, () => ({ earliest: Infinity, start: -Infinity, end: Infinity }));
  for (let i = 0; i < height - 1; i++) {
    for (const placement of rows[startRow + i]) {
      const { start, end, nextRow, ranges } = placement;
      if (before[i][columns.get(start)] + value(placement) + after[nextRow - startRow][columns.get(end)] < competitive) continue;
      for (const [offset, range] of ranges.entries()) {
        const common = support[i + offset];
        common.earliest = Math.min(common.earliest, range.start);
        common.start = Math.max(common.start, range.start);
        common.end = Math.min(common.end, range.end);
      }
    }
  }
  for (const [i, { earliest, start, end }] of support.entries()) {
    // If a competitive path can skip this caption or place it at a distinct
    // onset, there is insufficient evidence to attach it to the recording.
    if (earliest === Infinity || start - earliest > onsetTolerance || end <= start) continue;
    const cut = gate?.cutOrigins[i];
    // Duration scores can rank positions within an origin. Across a gate,
    // require ordered caption coverage to rule out a different origin first.
    if (cut && (gate.audibleRows.has(i) || Math.max(start, cut.latest) - Math.min(earliest, cut.earliest) > onsetTolerance)) continue;
    if (!before[i].some((score, column) => score + after[i + 1][column] >= competitive)) {
      matches[startRow + i] = { start, end };
    }
  }
}

function matchAssistantRows(rows, matches, startRow, endRow, requireCoverage = false) {
  const suffixStarts = Array(endRow - startRow + 1).fill(Infinity);
  for (let row = endRow - 1; row >= startRow; row--) {
    const index = row - startRow;
    suffixStarts[index] = rows[row].reduce((start, placement) => Math.min(start, placement.start), suffixStarts[index + 1]);
  }
  // Independent windows can be solved separately. This keeps the matrix
  // local even when the call has many unrelated turns.
  let firstRow = startRow;
  let lastEnd = -Infinity;
  let nextRow = startRow;
  for (let row = startRow; row < endRow; row++) {
    for (const placement of rows[row]) {
      lastEnd = Math.max(lastEnd, placement.end);
      nextRow = Math.max(nextRow, placement.nextRow);
    }
    if (row + 1 < nextRow || lastEnd > suffixStarts[row + 1 - startRow]) continue;
    confidentlyPlaced(rows, firstRow, row + 1, matches, requireCoverage);
    firstRow = row + 1;
    lastEnd = -Infinity;
  }
}

function promptedAssistantIntervals(captions, data) {
  const byId = new Map(captions.map((caption, index) => [caption.eventId, index]));
  const anchored = new Map();
  for (const [first, last, onset, end, status] of data.providerTurns ?? []) {
    const from = byId.get(first);
    const to = byId.get(last);
    if (from === undefined || to === undefined || to < from) continue;
    const initial = data.provider[firstEndingAfter(data.provider, onset - 60, span => span[1])];
    if (!initial || initial[0] > onset + 60 || initial[1] < onset - 60) continue;
    const start = Math.max(initial[0], onset - 60);
    const origin = captions[from].offset;
    const interrupted = status === 'interrupted';
    if ((!interrupted && captions[to].offset - origin >= end - start) ||
        captions[from].receipt < start - 1000 || captions[to].receipt > end + 1100) continue;
    for (let index = from; index <= to; index++) {
      const { eventId, offset, duration } = captions[index];
      const fragmentStart = start + offset - origin;
      const next = index < to ? start + captions[index + 1].offset - origin : end;
      if (anchored.has(eventId)) continue;
      // Even when the delta was already received, an unheard suffix
      // cannot be assigned to another burst by the fallback alignment.
      if (interrupted) anchored.set(eventId, []);
      if (fragmentStart < start || fragmentStart >= end) continue;
      const fragmentEnd = Math.min(end, Math.max(next, fragmentStart + (duration ?? 0)));
      const intervals = overlap(data.provider, fragmentStart, fragmentEnd, eventId);
      if (intervals.length) anchored.set(eventId, intervals);
    }
  }
  return anchored;
}

function assistantIntervals(fragments, marks, data) {
  if (!data.provider.length) return [];
  const captions = fragments.sort(captionOrder).map(fragment => ({
    eventId: fragment.eventId,
    offset: fragment.offsetMs,
    duration: fragment.endMs > fragment.offsetMs ? fragment.endMs - fragment.offsetMs : undefined,
    receipt: captionReceipt(fragment, marks, data),
  }));
  const anchored = promptedAssistantIntervals(captions, data);
  // Raw decoded audio includes muted output, which still occupies its place
  // in the alignment. Only the heard track contributes playable samples.
  const rows = assistantPlacements(captions, providerBursts(data.rawProvider, data.provider));
  if (!rows) return [...anchored.values()].flat();
  const matches = [];
  matchAssistantRows(rows, matches, 0, rows.length);
  const inferred = matches.flatMap(({ start, end }, row) => {
    const { eventId, receipt } = captions[row];
    if (anchored.has(eventId)) return [];
    // An old cut can disprove another origin without providing a seek itself.
    return end > receipt - assistantReceiptLag ? overlap(data.provider, start, end, eventId) : [];
  });
  return [...anchored.values()].flat().concat(inferred);
}

export function createSpfReplay(body, fragments, unrecorded = new Set(), handoffOffsetMs) {
  const { data, wav } = parseReplay(body);
  const marks = new Map(data.captions);
  const local = new Map(data.local.map(([id, start, end]) => [id, [start, end]]));
  const application = fragments.filter(fragment => fragment.streamId === 'assistant:application');
  const unrecordedApplicationIds = application.filter(fragment => unrecorded.has(fragment.eventId)).map(fragment => fragment.eventId);
  const intervals = [
    ...callerIntervals(fragments.filter(fragment => fragment.streamId === 'caller:provider'), marks, data),
    ...assistantIntervals(fragments.filter(fragment => fragment.streamId === 'assistant:provider'), marks, data),
    ...application.flatMap(fragment => {
      if (unrecorded.has(fragment.eventId)) return [];
      const range = local.get(fragment.eventId);
      return range ? overlap(data.application, ...range, fragment.eventId) : [];
    }),
  ];
  for (const { eventId, streamId } of fragments) {
    const spans = streamId === 'operator:scenario' ? data.application : streamId === 'caller:scenario' ? data.caller : null;
    const range = local.get(eventId);
    if (spans && range) intervals.push(...overlap(spans, ...range, eventId));
  }
  intervals.sort((first, second) => first.startMs - second.startMs || first.endMs - second.endMs);
  const summary = { durationMs: data.durationMs, waveform: data.waveform, intervals };
  if (handoffOffsetMs !== undefined) {
    const firstHandoffTurn = intervals.find(({ eventId }) => eventId.startsWith('scenario-'));
    summary.handoffOffsetMs = Math.max(0, Math.min(data.offerOffsetMs + handoffOffsetMs,
      firstHandoffTurn?.startMs ?? data.durationMs));
  }
  if (unrecordedApplicationIds.length) summary.unrecordedApplicationIds = unrecordedApplicationIds;
  // The capture also tracks an audible fallback so a failed playback POST
  // cannot silently make the resulting recording look complete.
  if (data.missingApplicationAudio || unrecordedApplicationIds.length) summary.missingApplicationAudio = true;
  return { wav, summary };
}

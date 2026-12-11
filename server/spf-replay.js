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

function alignFragment(fragment, receipt, bursts, previous, caller) {
  const duration = fragment.endMs > fragment.offsetMs ? fragment.endMs - fragment.offsetMs : undefined;
  const earliest = receipt - (caller ? 1500 + (duration ?? 0) : 900);
  const latest = receipt + (caller ? 150 : 650);
  const carriedStart = previous && previous.start + fragment.offsetMs - previous.offset;
  const minimumStart = previous ? previous.start + 1 : 0;
  const candidates = [];
  for (let index = firstEndingAfter(bursts, earliest, burstEnd); index < bursts.length; index++) {
    const burst = bursts[index];
    if (burst.start > latest) break;
    function candidate(start, continued) {
      if (start < minimumStart || start > latest) return;
      const end = duration === undefined ? burst.end : start + duration;
      if (caller && duration !== undefined && end > latest) return;
      const boundaryFit = duration === undefined ? 0 : caller
        ? nearbyEnd(bursts, end, latest)
        : Math.min(250, Math.abs(end - burst.end));
      const receiptDistance = caller
        ? Math.abs(receipt - end)
        : Math.max(burst.start - receipt, receipt - burst.end, 0);
      // Receipt times are a search constraint. The duration and decoded
      // boundaries distinguish nearby sounds even when captions arrive late.
      const score = boundaryFit + receiptDistance / 4 - (continued ? 120 : 0);
      candidates.push({ start, end: caller && duration !== undefined ? end : Math.min(end, burst.end),
        score, offset: fragment.offsetMs, eventId: fragment.eventId });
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

function sourceIntervals(fragments, marks, data, spans, activity, caller = false) {
  const bursts = speechBursts(spans, 280);
  const aligned = [];
  for (const fragment of fragments.sort((a, b) => a.offsetMs - b.offsetMs || a.sequence - b.sequence)) {
    const receipt = marks.get(fragment.eventId) ?? data.offerOffsetMs + fragment.receiptMs;
    const match = alignFragment(fragment, receipt, bursts, aligned.at(-1), caller);
    if (match) aligned.push(match);
  }
  // Use the raw, decoded provider signal to establish timing, including
  // muted portions. Only the heard track can contribute playable intervals.
  return aligned.flatMap(({ start, end, eventId }, index) =>
    overlap(activity, start, Math.min(end, aligned[index + 1]?.start ?? Infinity), eventId));
}

export function createSpfReplay(body, fragments) {
  const { data, wav } = parseReplay(body);
  const marks = new Map(data.captions);
  const local = new Map(data.local.map(([id, start, end]) => [id, [start, end]]));
  const intervals = [
    ...sourceIntervals(fragments.filter(fragment => fragment.streamId === 'caller:provider'), marks, data,
      data.caller, data.caller, true),
    ...sourceIntervals(fragments.filter(fragment => fragment.streamId === 'assistant:provider'), marks, data,
      data.rawProvider, data.provider),
    ...fragments.filter(fragment => fragment.streamId === 'assistant:application').flatMap(fragment => {
      const range = local.get(fragment.eventId);
      return range ? overlap(data.application, ...range, fragment.eventId) : [];
    }),
  ];
  intervals.sort((first, second) => first.startMs - second.startMs || first.endMs - second.endMs);
  return { wav, summary: { durationMs: data.durationMs, waveform: data.waveform, intervals } };
}

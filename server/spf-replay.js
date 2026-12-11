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
    else bursts.push({ start, end, captions: [] });
  }
  return bursts;
}

function nearestBurst(bursts, time, lead, lag) {
  let best;
  let distance = Infinity;
  for (const burst of bursts) {
    if (burst.start > time + lead) break;
    if (burst.end < time - lag) continue;
    const gap = Math.max(burst.start - time, time - burst.end, 0);
    if (gap >= distance) continue;
    best = burst;
    distance = gap;
    if (!gap) break;
  }
  return best;
}

function overlap(spans, start, end, eventId) {
  const intervals = [];
  if (end <= start) return intervals;
  for (const [from, to] of spans) {
    if (from >= end) break;
    if (to > start) intervals.push({ startMs: Math.max(start, from), endMs: Math.min(end, to), eventId });
  }
  return intervals;
}

function sourceIntervals(fragments, marks, data, { spans, activity, lead, lag, bias }) {
  const bursts = speechBursts(spans, 420);
  for (const fragment of fragments) {
    const marked = marks.get(fragment.eventId);
    const estimated = data.offerOffsetMs + fragment.receiptMs;
    const time = (marked ?? estimated) + bias;
    const burst = nearestBurst(bursts, time, lead, lag);
    if (burst) burst.captions.push(fragment);
  }
  return bursts.flatMap(burst => {
    const captions = burst.captions.sort((first, second) => first.offsetMs - second.offsetMs || first.sequence - second.sequence);
    if (!captions.length) return [];
    // Provider timestamps establish order and spacing inside a burst. Measured
    // decoded audio defines which part of the burst can actually be replayed.
    const origin = captions[0].offsetMs;
    return captions.flatMap((fragment, index) => {
      const next = captions[index + 1];
      const start = burst.start + fragment.offsetMs - origin;
      const nextStart = next ? burst.start + next.offsetMs - origin : burst.end;
      const suppliedEnd = fragment.endMs > fragment.offsetMs
        ? burst.start + fragment.endMs - origin
        : nextStart;
      const end = Math.min(burst.end, suppliedEnd, nextStart);
      return overlap(activity, start, end, fragment.eventId);
    });
  });
}

export function createSpfReplay(body, fragments) {
  const { data, wav } = parseReplay(body);
  const marks = new Map(data.captions);
  const local = new Map(data.local.map(([id, start, end]) => [id, [start, end]]));
  const intervals = [
    ...sourceIntervals(fragments.filter(fragment => fragment.streamId === 'caller:provider'), marks, data, {
      spans: data.caller, activity: data.caller, lead: 500, lag: 1500, bias: -150,
    }),
    ...sourceIntervals(fragments.filter(fragment => fragment.streamId === 'assistant:provider'), marks, data, {
      spans: data.rawProvider, activity: data.provider, lead: 650, lag: 900, bias: 150,
    }),
    ...fragments.filter(fragment => fragment.streamId === 'assistant:application').flatMap(fragment => {
      const range = local.get(fragment.eventId);
      return range ? overlap(data.application, ...range, fragment.eventId) : [];
    }),
  ];
  intervals.sort((first, second) => first.startMs - second.startMs || first.endMs - second.endMs);
  return { wav, summary: { durationMs: data.durationMs, waveform: data.waveform, intervals } };
}

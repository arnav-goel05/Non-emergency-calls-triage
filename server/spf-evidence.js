const SPEAKERS = new Set(['caller', 'assistant', 'operator', 'session']);
const FIELD_NAME = /^[a-z][a-zA-Z0-9_-]{0,63}$/;

function compareFragments(first, second) {
  if (first.streamId === second.streamId &&
      first.sequence !== null && second.sequence !== null) {
    return first.sequence - second.sequence;
  }
  return compareTimeline(first, second);
}

function compareTimeline(first, second) {
  return first.offsetMs - second.offsetMs || first.arrival - second.arrival;
}

function compareObservation(first, second, fragments) {
  const last = (references) => references.at(-1);
  const left = last(first);
  const right = last(second);
  return compareFragments(fragments.get(left.eventId), fragments.get(right.eventId)) ||
    left.end - right.end;
}

export function latestCallerStream(fragments) {
  const caller = [...fragments].filter(fragment => fragment.speaker === 'caller');
  const latestFragment = caller.reduce((current, fragment) =>
    !current || fragment.offsetMs >= current.offsetMs ? fragment : current, null);
  if (!latestFragment) return null;
  const streamId = fragment => fragment.streamId ?? fragment.eventId;
  const latest = caller.filter(fragment => streamId(fragment) === streamId(latestFragment));
  latest.sort((first, second) => first.offsetMs - second.offsetMs);
  if (latest.some(fragment => fragment.gap || !fragment.text?.length)) return null;
  const numbered = latest.filter(fragment => Number.isInteger(fragment.sequence));
  if (!numbered.length) return latest;
  if (numbered.length !== latest.length) return null;
  latest.sort((first, second) => first.sequence - second.sequence);
  return latest.some((fragment, index) => index && fragment.sequence !== latest[index - 1].sequence + 1)
    ? null
    : latest;
}

export function createEvidenceLedger() {
  const fragments = new Map();
  let fields = new Map();
  let observations = new Map();
  const changes = [];
  let revision = 0;
  let routingRevision = 0;

  function append(input, gap) {
    const { eventId, speaker, text, offsetMs, streamId, sequence } = input ?? {};
    if (typeof eventId !== 'string' || !eventId || fragments.has(eventId) ||
        !SPEAKERS.has(speaker) || !Number.isFinite(offsetMs) || offsetMs < 0 ||
        (!gap && (typeof text !== 'string' || !text.length))) return false;
    fragments.set(eventId, Object.freeze({
      eventId, speaker, text: gap ? null : text, offsetMs, gap,
      streamId: typeof streamId === 'string' && streamId ? streamId : eventId,
      sequence: Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : null,
      arrival: fragments.size,
    }));
    return true;
  }

  function resolveEvidence(references) {
    if (!Array.isArray(references) || !references.length || references.length > fragments.size) {
      return null;
    }
    const offsets = new Map();
    for (const reference of references) {
      const fragment = fragments.get(reference?.eventId);
      if (!fragment || fragment.speaker !== 'caller' || fragment.gap ||
          offsets.has(fragment.eventId)) return null;
      const start = reference.start ?? 0;
      const end = reference.end ?? fragment.text.length;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < 0 || end > fragment.text.length || end <= start) return null;
      offsets.set(fragment.eventId, { start, end });
    }
    const streams = new Map([...offsets.keys()].map((id) => [fragments.get(id).streamId, []]));
    for (const fragment of fragments.values()) {
      if (fragment.speaker === 'caller') streams.get(fragment.streamId)?.push(fragment);
    }
    const contextFragments = [...streams.values()]
      .map((entries) => entries.sort(entries.every((entry) => entry.sequence !== null)
        ? compareFragments
        : compareTimeline))
      .sort((first, second) => compareTimeline(first[0], second[0]))
      .flat();
    const orderedEvidence = contextFragments.filter((fragment) => offsets.has(fragment.eventId));
    for (let index = 1; index < orderedEvidence.length; index += 1) {
      const before = orderedEvidence[index - 1];
      const after = orderedEvidence[index];
      if (before.streamId !== after.streamId) continue;
      const range = contextFragments.slice(contextFragments.indexOf(before), contextFragments.indexOf(after) + 1);
      if (range.some((fragment) => !offsets.has(fragment.eventId) || fragment.gap)) return null;
      if (before.sequence !== null && after.sequence !== null &&
          after.sequence !== before.sequence + 1) return null;
      if (offsets.get(before.eventId).end !== before.text.length ||
          offsets.get(after.eventId).start !== 0) return null;
    }
    const evidence = orderedEvidence.map((fragment) => {
      const { eventId, offsetMs, streamId } = fragment;
      const { start, end } = offsets.get(eventId);
      return Object.freeze({
        eventId, start, end, offsetMs, streamId, text: fragment.text.slice(start, end),
      });
    });
    const join = (entries) => entries.map((entry, index) => {
      const previous = entries[index - 1];
      return `${previous && previous.streamId !== entry.streamId ? '\n' : ''}${entry.text}`;
    }).join('');
    let context = '';
    let previousStream;
    const contextRanges = [];
    for (const fragment of contextFragments) {
      if (fragment.gap) continue;
      if (previousStream && previousStream !== fragment.streamId) context += '\n';
      const span = offsets.get(fragment.eventId);
      if (span) contextRanges.push({
        start: context.length + span.start, end: context.length + span.end, streamId: fragment.streamId,
      });
      context += fragment.text;
      previousStream = fragment.streamId;
    }
    return {
      evidence: Object.freeze(evidence),
      text: join(evidence),
      context,
      contextRanges,
      hasGap: contextFragments.some((fragment) => fragment.gap),
    };
  }

  function findEvidence(quote, { streamId = null } = {}) {
    if (typeof quote !== 'string' || !quote.trim()) return null;
    const streams = new Map();
    for (const fragment of fragments.values()) {
      if (fragment.speaker !== 'caller' || (streamId && streamId !== fragment.streamId)) continue;
      const entries = streams.get(fragment.streamId) ?? [];
      entries.push(fragment);
      streams.set(fragment.streamId, entries);
    }
    const matches = [];
    for (const entries of streams.values()) {
      let text = '';
      const positions = [];
      const compare = entries.every((entry) => entry.sequence !== null) ? compareFragments : compareTimeline;
      for (const fragment of entries.sort(compare)) {
        const previous = positions.at(-1)?.fragment;
        if (fragment.gap || (previous?.sequence != null && fragment.sequence != null &&
            fragment.sequence !== previous.sequence + 1)) text += '\u0000';
        if (fragment.gap) continue;
        positions.push({ fragment, start: text.length });
        text += fragment.text;
      }
      for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + 1)) {
        const end = start + quote.length;
        const references = positions
          .filter((entry) => entry.start < end && entry.start + entry.fragment.text.length > start)
          .map((entry) => ({
            eventId: entry.fragment.eventId,
            start: Math.max(0, start - entry.start),
            end: Math.min(entry.fragment.text.length, end - entry.start),
          }));
        if (resolveEvidence(references)) matches.push(references);
        if (matches.length > 1) return null;
      }
    }
    return matches[0] ?? null;
  }

  function propose(input, validate) {
    const { field, value, evidence, expectedRevision, uncertain, correction } = input ?? {};
    const reject = (reason) => ({ ok: false, reason, revision, routingRevision });
    if (typeof field !== 'string' || !FIELD_NAME.test(field) || typeof validate !== 'function') {
      return reject('unsupported_field');
    }
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      return reject('stale_revision');
    }
    const resolved = resolveEvidence(evidence);
    if (!resolved) return reject('unsupported_evidence');
    const validated = validate({ field, value, uncertain: uncertain === true, correction: correction === true, ...resolved });
    if (!validated || typeof validated.value !== 'string' || !validated.value.trim()) {
      return reject('unsupported_value');
    }
    const previous = fields.get(field) ?? null;
    const status = uncertain === true || validated.uncertain === true || resolved.hasGap
      ? 'uncertain'
      : 'confirmed';
    const order = previous && compareObservation(resolved.evidence, observations.get(field), fragments);
    if (previous && order <= 0) {
      if (previous.value === validated.value && previous.status === status) {
        return { ok: true, changed: false, fact: previous, revision, routingRevision };
      }
      return reject('stale_evidence');
    }
    observations.set(field, resolved.evidence);
    if (previous?.value === validated.value && previous.status === status && !validated.refreshEvidence) {
      return { ok: true, changed: false, fact: previous, revision, routingRevision };
    }
    revision += 1;
    if (validated.affectsRouting !== false) routingRevision += 1;
    const fact = Object.freeze({
      field, value: validated.value, status, evidence: resolved.evidence, revision, routingRevision,
      correction: correction === true,
    });
    fields.set(field, fact);
    changes.push(Object.freeze({
      field, revision, routingRevision, previous, fact,
      kind: previous ? (correction === true || previous.value !== fact.value ? 'correction' : 'update') : 'added',
    }));
    return { ok: true, changed: true, fact, revision, routingRevision };
  }

  // Re-evaluate only the latest, still-revisable speech turn. Keep the raw
  // caption history and never reuse a published revision number.
  function checkpointFacts() {
    const previousFields = new Map(fields);
    const previousObservations = new Map(observations);
    const length = changes.length;
    return () => {
      fields = new Map(previousFields);
      observations = new Map(previousObservations);
      if (changes.length > length) {
        changes.length = length;
        revision += 1;
        routingRevision += 1;
      }
    };
  }

  return {
    checkpointFacts,
    appendFragment: (input) => append(input, false),
    recordGap: (input) => append(input, true),
    resolveEvidence,
    findEvidence,
    propose,
    get: (field) => fields.get(field) ?? null,
    snapshot: () => ({
      revision, routingRevision, fragments: [...fragments.values()].sort(compareTimeline),
      fields: Object.fromEntries(fields), changes: [...changes],
    }),
  };
}

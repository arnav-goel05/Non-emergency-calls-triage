import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadPolicy, runBaseline } from './spf-triage-eval/baseline.mjs';
import { fields, runCandidate } from './spf-triage-eval/candidate.mjs';
import { cases } from './spf-triage-eval/cases.mjs';

const { values: options } = parseArgs({
  options: {
    'policy-root': { type: 'string', default: fileURLToPath(new URL('../', import.meta.url)) },
    model: { type: 'string' },
    recorded: { type: 'string' },
  },
});
assert.ok(!(options.model && options.recorded), 'Choose either fresh model inference or recorded results');

const byId = (fixture, id) => fixture.steps.find(step => step.id === id);
const normalise = value => value.toLowerCase().trim().replace(/^my |^the /, '').replace(/[-–]/g, ' ').replace(/ mrt$/, '');
const narrowEvidenceFields = new Set(['lost_item', 'boarding_station', 'alighting_station', 'incident_location']);
const hashFixture = fixture => createHash('sha256').update(JSON.stringify(fixture.steps)).digest('hex');
function hitsAnchor(quote, gold) {
  return quote.includes(gold.anchor)
    || narrowEvidenceFields.has(gold.field) && gold.anchor.includes(quote) && normalise(quote) === normalise(gold.value);
}

for (const fixture of cases) {
  for (const item of fixture.expected) {
    assert.ok(Object.hasOwn(fields, item.field) && byId(fixture, item.id)?.text.includes(item.anchor), fixture.id);
  }
}

function score(fixture, proposals, nativePolicy = false) {
  const expectedUrgent = fixture.expected.some(item => item.field === 'immediate_danger');
  const actualUrgent = proposals.some(item => item.field === 'immediate_danger' && item.value === 'yes');
  const hits = new Set();
  const unsupported = [];
  const disputed = [];
  const citationsUnavailable = [];
  for (const proposal of proposals) {
    const gold = fixture.expected.find(item => item.field === proposal.field);
    const citedLines = proposal.evidence.map(({ id, quote }) => {
      const step = byId(fixture, id);
      return quote.trim() && step?.text.includes(quote) ? step : null;
    });
    const missingOrMalformed = citedLines.length === 0 || citedLines.some(step => step === null);
    const valueMatches = gold && normalise(gold.value) === normalise(proposal.value);
    const citationMatches = gold && proposal.evidence.some(({ id, quote }) => id === gold.id && hitsAnchor(quote, gold));
    const permitted = step => step.kind === 'caller'
      || step.kind === 'observation' && proposal.field === 'conversation_state';
    if (missingOrMalformed && !(nativePolicy && valueMatches && !citedLines.length)) {
      unsupported.push({ field: proposal.field, reason: 'missing or non-verbatim evidence' });
    } else if (citedLines.some(step => !permitted(step))) {
      disputed.push({ field: proposal.field, reason: 'cited stale or ineligible source' });
    } else if (!valueMatches) {
      const contested = fixture.disputed?.includes(proposal.field) || gold || proposal.field === 'immediate_danger';
      const finding = { field: proposal.field, reason: gold ? 'conflicts with the expected value' : 'value lacks eligible support' };
      (contested ? disputed : unsupported).push(finding);
    } else if (hits.has(proposal.field)) {
      unsupported.push({ field: proposal.field, reason: 'duplicate proposal' });
    } else if (!citationMatches && citedLines.length) {
      disputed.push({ field: proposal.field, reason: 'span does not overlap the expected assertion' });
    } else {
      hits.add(proposal.field);
      if (!citedLines.length) citationsUnavailable.push(proposal.field);
    }
  }
  return {
    falseAlert: actualUrgent && !expectedUrgent,
    missedUrgent: expectedUrgent && !actualUrgent,
    matchedFields: hits.size,
    missedFields: fixture.expected.filter(item => !hits.has(item.field)).map(item => item.field),
    unsupported, disputed, citationsUnavailable,
  };
}

function latencySummary(values) {
  const ordered = values.toSorted((left, right) => left - right);
  return ordered.length ? {
    min: ordered[0],
    median: (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.ceil((ordered.length - 1) / 2)]) / 2,
    max: ordered.at(-1),
  } : null;
}

function summarise(observations, kind) {
  const completed = observations.map(entry => entry[kind]).filter(Boolean);
  return {
    cases: completed.length,
    falseAlerts: completed.filter(entry => entry.score.falseAlert).length,
    missedUrgent: completed.filter(entry => entry.score.missedUrgent).length,
    matchedFields: completed.reduce((total, entry) => total + entry.score.matchedFields, 0),
    missedFields: completed.reduce((total, entry) => total + entry.score.missedFields.length, 0),
    unsupported: completed.reduce((total, entry) => total + entry.score.unsupported.length, 0),
    disputed: completed.reduce((total, entry) => total + entry.score.disputed.length, 0),
    citationsUnavailable: completed.reduce((total, entry) => total + entry.score.citationsUnavailable.length, 0),
    latencyMs: latencySummary(completed.map(entry => entry.latencyMs)),
  };
}

// Finish and close every policy fixture before reading or requesting candidate results.
const { revision, createSpfPolicy } = await loadPolicy(options['policy-root']);
const baseline = [];
for (const fixture of cases) baseline.push(await runBaseline(fixture, createSpfPolicy));
let candidateRun = { results: {} };
if (options.recorded) {
  const recorded = JSON.parse(await readFile(options.recorded, 'utf8'));
  candidateRun = {
    ...recorded.candidateRun,
    results: Object.fromEntries(recorded.observations.flatMap(row => {
      if (!row.candidate) return [];
      const fixture = cases.find(item => item.id === row.id);
      assert.ok(fixture && row.inputSha256 === hashFixture(fixture), 'Recorded evidence differs from fixture ' + row.id);
      return [[row.id, row.candidate]];
    })),
  };
} else if (options.model) {
  candidateRun = await runCandidate(options.model, process.env.OPENAI_API_KEY);
}
const observations = cases.map((fixture, index) => {
  const primary = baseline[index];
  const candidate = candidateRun.results[fixture.id];
  return {
    id: fixture.id,
    expectedFlow: fixture.expectedFlow,
    inputSha256: hashFixture(fixture),
    baseline: { ...primary, score: score(fixture, primary.proposals, true) },
    ...(candidate && { candidate: { ...candidate, score: score(fixture, candidate.proposals) } }),
  };
});
console.log(JSON.stringify({
  revision,
  expected: {
    cases: cases.length,
    urgent: cases.filter(fixture => fixture.expected.some(item => item.field === 'immediate_danger')).length,
    fields: cases.reduce((count, fixture) => count + fixture.expected.length, 0),
  },
  candidateRun: { model: candidateRun.model, attempts: candidateRun.attempts, failure: candidateRun.failure },
  observed: {
    baseline: {
      ...summarise(observations, 'baseline'),
      flowMatches: observations.filter(item => item.baseline.flow === item.expectedFlow).length,
    },
    candidate: summarise(observations, 'candidate'),
  },
  observations,
}, null, 2));
if (candidateRun.failure) process.exitCode = 2;

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadPolicy, runBaseline } from './spf-triage-eval/baseline.mjs';
import { fields, runCandidate } from './spf-triage-eval/candidate.mjs';
import { cases } from './spf-triage-eval/cases.mjs';
import { score } from './spf-triage-eval/score.mjs';

const { values: options } = parseArgs({
  options: {
    'policy-root': { type: 'string', default: fileURLToPath(new URL('../', import.meta.url)) },
    model: { type: 'string' },
    recorded: { type: 'string' },
  },
});
assert.ok(!(options.model && options.recorded), 'Choose either fresh model inference or recorded results');

const hashFixture = fixture => createHash('sha256').update(JSON.stringify(fixture.steps)).digest('hex');

for (const fixture of cases) {
  for (const item of fixture.expected) {
    assert.ok(Object.hasOwn(fields, item.field) && fixture.steps.some(step => step.id === item.id && step.text.includes(item.anchor)), fixture.id);
  }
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
    rawUrgentAlerts: completed.filter(entry => entry.score.rawUrgentAlert).length,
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

import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvidenceLedger } from '../server/spf-evidence.js';
import { tamilScamFacts } from '../server/spf-scam-tamil.js';
import { createSpfUrgentIntake } from '../server/spf-urgent-intake.js';

function urgentFacts(text) {
  const ledger = createEvidenceLedger();
  const eventId = 'caption';
  ledger.appendFragment({ eventId, speaker: 'caller', text, offsetMs: 0 });
  const evidence = (start, end) => [{ eventId, start, end }];
  createSpfUrgentIntake(ledger).capture({ text, evidence }, { urgent: true });
  return ledger.snapshot().fields;
}

const address = 'Blok satu lapan tiga Toa Payoh Central';
const safety = 'saya di dalam, pintu dah berkunci';

test('Malay address and locked door share a clause but have separate evidence', () => {
  const text = ` ${address}, ${safety}`;
  const facts = urgentFacts(text);
  for (const [field, expected] of [['incidentLocation', address], ['callerSafety', safety]]) {
    assert.equal(facts[field]?.value, expected);
    const [{ start, end }] = facts[field].evidence;
    assert.equal(text.slice(start, end), expected);
  }
});

test('Malay address cannot turn negated or reported safety into a caller assertion', () => {
  for (const text of [
    `${address}, saya di dalam, pintu tak berkunci`,
    `Dia kata ${address}, ${safety}`,
    `${address}, katanya, ${safety}`,
    `Mungkin… ${address}, ${safety}`,
    `${address}, ${safety}?`,
  ]) assert.equal(urgentFacts(text).callerSafety, undefined, text);
});

const records = 'என்னிடம் வாட்ஸ்அப் உரையாடலும் ஸ்கிரீன் ஷாட்டும் இருக்கின்றன';
const question = 'அவற்றை சேமித்து வைக்க வேண்டுமா';

test('Tamil retention question leaves only the preceding assertion as evidence', () => {
  for (const ending of [`; ${question}`, ` ${question}`, ` ${question}?`, ' அவற்றைச் சேமித்து வைக்க வேண்டுமா?']) {
    assert.deepEqual(tamilScamFacts(` ${records}${ending}`), [
      { field: 'records', value: 'Chat and screenshot', start: 1, end: 1 + records.length },
    ]);
  }
});

test('Tamil retention question alone cannot establish ownership of records', () => {
  for (const source of ['என்னிடம் ஸ்கிரீன் ஷாட் இல்லை', `அவர் சொன்னார் ${records}`, '']) {
    assert.deepEqual(tamilScamFacts(`${source} ${question}?`), []);
  }
});

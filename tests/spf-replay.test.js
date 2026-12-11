import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSpfReplay } from '../server/spf-replay.js';

function replayIntervals({ rawProvider, provider }, captions) {
  const fragments = captions.map(([eventId, offsetMs, endMs, receiptMs], sequence) => ({
    eventId, offsetMs, endMs, receiptMs, sequence, streamId: 'assistant:provider',
  }));
  const durationMs = 4000;
  const metadata = Buffer.from(JSON.stringify({
    durationMs, offerOffsetMs: 0, waveform: Array(140).fill(20),
    caller: [], application: [], local: [], captions: [], rawProvider, provider,
  }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(metadata.length);
  const wav = Buffer.alloc(44 + durationMs * 16 * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return createSpfReplay(Buffer.concat([header, metadata, wav]), fragments).summary.intervals;
}

for (const { description, gatedEnd, heardEnd, audioEnd } of [
  { description: 'equal-length bursts', gatedEnd: 1200, heardEnd: 2000, audioEnd: 3000 },
  { description: 'an interrupted gated burst', gatedEnd: 1500, heardEnd: 2300, audioEnd: 3300 },
]) {
  test(`SPF assistant replay resolves delayed captions jointly across ${description}`, () => {
    assert.deepEqual(replayIntervals({
      rawProvider: [[2000, 2200], [2800, audioEnd]], provider: [[2800, audioEnd]],
    }, [['gated', 1000, gatedEnd, 2700], ['heard', 1800, heardEnd, 3180]]), [
      { eventId: 'heard', startMs: 2800, endMs: audioEnd },
    ]);
  });
}

test('SPF assistant replay preserves both bursts of a caption and leaves the pause silent', () => {
  const activity = [[1000, 1400], [2000, 2450]];
  assert.deepEqual(replayIntervals({
    rawProvider: activity, provider: activity,
  }, [['assistant', 1000, 2450, 2520]]), [
    { eventId: 'assistant', startMs: 1000, endMs: 1400 },
    { eventId: 'assistant', startMs: 2000, endMs: 2450 },
  ]);
});

test('SPF assistant replay leaves an ambiguous caption assignment text-only', () => {
  assert.deepEqual(replayIntervals({
    rawProvider: [[500, 700], [2800, 3000]], provider: [[500, 700], [2800, 3000]],
  }, [['prior', 100, 300, 650], ['gated', 1000, 1200, 2700], ['heard', 1800, 2000, 3080]]), [
    { eventId: 'prior', startMs: 500, endMs: 700 },
  ]);
});

test('SPF assistant replay leaves both raw bursts unassigned when their timing fits equally well', () => {
  assert.deepEqual(replayIntervals({
    rawProvider: [[1000, 1200], [1800, 2000]], provider: [[1000, 1200], [1800, 2000]],
  }, [['assistant', 500, 700, 1500]]), []);
});

test('SPF assistant replay anchors consecutive deltas in one decoded burst and clips to what played', () => {
  assert.deepEqual(replayIntervals({
    rawProvider: [[1000, 1750]], provider: [[1000, 1570]],
  }, [['first', 180, 530, 1100], ['second', 530, 930, 1580]]), [
    { eventId: 'first', startMs: 1000, endMs: 1350 },
    { eventId: 'second', startMs: 1350, endMs: 1570 },
  ]);
});

test('SPF assistant replay keeps a gated caption off later audio beyond its receipt window', () => {
  assert.deepEqual(replayIntervals({
    rawProvider: [[1000, 1300], [1955, 2300]], provider: [[1955, 2300]],
  }, [['gated', 0, 1100, 1300]]), []);
});

test('SPF assistant replay keeps the played prefix of an interruption before the next caption', () => {
  const activity = [[1000, 1300], [1700, 2300]];
  assert.deepEqual(replayIntervals({
    rawProvider: activity, provider: activity,
  }, [['interrupted', 0, 1000, 1300], ['next', 1600, 2200, 2310]]), [
    { eventId: 'interrupted', startMs: 1000, endMs: 1300 },
    { eventId: 'next', startMs: 1700, endMs: 2300 },
  ]);
});

test('SPF assistant replay keeps only the common prefix when a later burst could be a different reply', () => {
  const activity = [[1000, 1300], [1700, 2300]];
  assert.deepEqual(replayIntervals({
    rawProvider: activity, provider: activity,
  }, [['assistant', 0, 1000, 1300]]), [
    { eventId: 'assistant', startMs: 1000, endMs: 1300 },
  ]);
});

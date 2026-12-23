import { strict as assert } from 'node:assert';
import { resolveObjectURL } from 'node:buffer';
import { test } from 'node:test';
import { createSpfReplayPlayer } from '../public/spf-replay-player.js';
import { createSpfReplay } from '../server/spf-replay.js';

function replayIntervals({ rawProvider = [], provider = [], providerTurns, durationMs = 4000,
  caller = [], local = [] }, captions, streamId = 'assistant:provider') {
  const fragments = captions.map(([eventId, offsetMs, endMs, receiptMs], sequence) => ({
    eventId, offsetMs, endMs, receiptMs, sequence, streamId,
  }));
  const sampleRate = 8000;
  const metadata = Buffer.from(JSON.stringify({
    durationMs, offerOffsetMs: 0, waveform: Array(140).fill(20),
    caller, application: [], local, captions: [], rawProvider, provider, providerTurns,
  }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(metadata.length);
  const wav = Buffer.alloc(44 + durationMs * sampleRate / 1000 * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return createSpfReplay(Buffer.concat([header, metadata, wav]), fragments).summary.intervals;
}

test('scenario clip starts anchor delayed caller captions to recorded speech, leaving mic timing alone', () => {
  const caller = [[300, 450], [1100, 1300], [1700, 1900], [2410, 2610]];
  const captions = [['wait', 800, 1000, 2630], ['again', 1400, 1600, 2850]];
  const local = [['caller-clip:1', 900, 3100]];
  const intervals = replayIntervals({ caller, local }, captions, 'caller:provider');
  assert.deepEqual(intervals[0], { eventId: 'wait', startMs: 1100, endMs: 1300 });
  const microphone = replayIntervals({ caller }, captions, 'caller:provider');
  assert.equal(microphone[0].startMs, 2410);
  for (const range of [['demo-disclosure', 900, 3100], ['caller-clip:1', 0, 500], ['caller-clip:1', 2700, 3000]]) {
    assert.deepEqual(replayIntervals({ caller, local: [range] }, captions, 'caller:provider'), microphone);
  }
});

test('SPF uses the measured start of a requested reply when its captions lead the recording', () => {
  const activity = { rawProvider: [[3300, 3950]], provider: [[3300, 3950]] };
  const captions = [['opening', 1000, 1250, 2550], ['question', 1300, 1500, 2850]];
  const inferred = replayIntervals(activity, captions);
  assert.deepEqual(inferred, [{ eventId: 'question', startMs: 3300, endMs: 3500 }]);
  assert.deepEqual(replayIntervals({
    ...activity, providerTurns: [['opening', 'question', 3330, 3980]],
  }, captions), [
    { eventId: 'opening', startMs: 3300, endMs: 3600 },
    { eventId: 'question', startMs: 3600, endMs: 3950 },
  ]);
  assert.deepEqual(replayIntervals({
    ...activity, providerTurns: [['opening', 'question', 3000, 3980]],
  }, captions), inferred);
});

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

test('SPF assistant replay does not move a plausible muted caption to an audible onset', () => {
  for (const restart of [1600, 1450, 1300]) {
    const activity = {
      rawProvider: restart === 1300 ? [[1000, 2600]] : [[1000, 1300], [restart, 2600]],
      provider: [[restart, 2600]],
    };
    for (const [end, receipt] of [[1000, 1300], [1250, 1300], [1000, 1740], [200, 2190], [undefined, 1700]]) {
      const gated = ['gated', 0, end, receipt];
      assert.deepEqual(replayIntervals(activity, [gated]), [], `restart ${restart}, caption ${end}/${receipt}`);
      assert.deepEqual(replayIntervals(activity, [gated, ['heard', 1500, 4100 - restart, 2980]]), [
        { eventId: 'heard', startMs: restart, endMs: 2600 },
      ]);
    }
    assert.deepEqual(replayIntervals(activity, [['unanchored', 1500, 4100 - restart, 2200]]), []);
  }
});

test('SPF assistant replay does not let an exact duration override an unresolved muted origin', () => {
  const activity = { rawProvider: [[1000, 1300], [1600, 2600]], provider: [[1600, 2600]] };
  for (const receipt of [2200, 2300, 3600]) {
    assert.deepEqual(replayIntervals(activity, [['gated', 0, 1000, receipt]]), [], `receipt ${receipt}`);
  }
  for (const receipt of [2200, 2300, 3600]) {
    assert.deepEqual(replayIntervals(activity, [['gated', 0, 1000, receipt], ['heard', 1500, 2250, 2980]]), [
      { eventId: 'heard', startMs: 1600, endMs: 2350 },
    ]);
  }
});

test('SPF assistant replay does not send a gated caption to audio that played before the gate', () => {
  const activity = {
    rawProvider: [[500, 1500], [1800, 2100], [2350, 3350]],
    provider: [[500, 1500], [2350, 3350]],
  };
  for (const receipt of [2100, 2700, 3500]) {
    assert.deepEqual(replayIntervals(activity, [['gated', 1000, 2000, receipt]]), [], `receipt ${receipt}`);
  }
  const heard = ['heard', 2500, 3150, 3500];
  assert.deepEqual(replayIntervals(activity, [['gated', 1000, 2000, 2100], heard]), []);
  for (const receipt of [2100, 2700, 3500]) {
    assert.deepEqual(replayIntervals(activity, [['prior', 0, 1000, 1400], ['gated', 1000, 2000, receipt], heard]), [
      { eventId: 'prior', startMs: 500, endMs: 1500 },
      { eventId: 'heard', startMs: 2350, endMs: 3000 },
    ]);
  }
});

test('SPF assistant replay keeps a very late caption off a much newer audible burst', () => {
  assert.deepEqual(replayIntervals({
    rawProvider: [[500, 800], [2700, 3700]], provider: [[2700, 3700]],
  }, [['gated', 0, 1000, 3500]]), []);
});

for (const { description, earlyRaw, earlyHeard, earlyCaption } of [
  {
    description: 'a captioned gate cut',
    earlyRaw: [[500, 800]], earlyHeard: [], earlyCaption: ['gated', 500, 800, 800],
  },
  {
    description: 'an ambiguous played prefix and restart',
    earlyRaw: [[1000, 2500]], earlyHeard: [[1000, 1250], [1550, 2500]],
    earlyCaption: ['interrupted', 0, 1200, 1450],
  },
]) {
  test(`SPF assistant replay preserves isolated seeks late in a long call after ${description}`, () => {
    const provider = Array.from({ length: 499 }, (_, index) => [4000 + index * 2200, 4300 + index * 2200]);
    const heard = provider.map(([startMs, endMs], index) => [`heard-${index}`, startMs, endMs, endMs + 80]);
    assert.deepEqual(replayIntervals({
      rawProvider: [...earlyRaw, ...provider], provider: [...earlyHeard, ...provider],
      durationMs: provider.at(-1)[1] + 2200,
    }, [earlyCaption, ...heard]), heard.map(([eventId, startMs, endMs]) => ({ eventId, startMs, endMs })));
  });
}

test('SPF assistant replay keeps only the captioned part of a successor after muted activity', () => {
  const activity = { rawProvider: [[1000, 1300], [1600, 2600]], provider: [[1600, 2600]] };
  assert.deepEqual(replayIntervals(activity, [['gated', 0, 1000, 1300], ['heard', 1500, 2250, 2980]]), [
    { eventId: 'heard', startMs: 1600, endMs: 2350 },
  ]);
});

test('SPF assistant replay preserves a played prefix through a cut and leaves the restart unassigned', () => {
  const activity = { rawProvider: [[1000, 2500]], provider: [[1000, 1250], [1550, 2500]] };
  const interrupted = ['interrupted', 0, 1200, 1450];
  const prefix = { eventId: 'interrupted', startMs: 1000, endMs: 1250 };
  assert.deepEqual(replayIntervals(activity, [['interrupted', 0, 1200, 850]]), [prefix]);
  assert.deepEqual(replayIntervals(activity, [interrupted]), []);
  assert.deepEqual(replayIntervals(activity, [interrupted, ['heard', 1550, 2500, 2480]]), [
    prefix, { eventId: 'heard', startMs: 1550, endMs: 2500 },
  ]);
});

test('SPF assistant replay does not use receipt during one cut to exclude the next muted origin', () => {
  assert.deepEqual(replayIntervals({
    rawProvider: [[1000, 1550], [1620, 1700], [1850, 2200], [2500, 3000]],
    provider: [[1000, 1250], [1620, 1700], [2500, 3000]],
  }, [['gated', 0, 1200, 1450]]), []);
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


function replayPlayer(t, load = async () => new Blob(['fixture recording'])) {
  const elements = new Map();
  class Element extends EventTarget {
    dataset = {};
    duration = NaN;
    currentTime = 0;
    paused = true;
    setAttribute() {}
    getBoundingClientRect() { return { width: 0, height: 0 }; }
    getContext() { return null; }
    removeAttribute(name) { delete this[name]; }
    pause() { this.paused = true; }
    load() {}
  }
  for (const [name, value] of [['ResizeObserver', class { observe() {} }], ['window', { devicePixelRatio: 1 }]]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  }
  const playback = [];
  const view = createSpfReplayPlayer({
    element, transcript: { setPlayback: (...state) => playback.push(state) }, load,
  });
  return { element, playback, view };
}

test('seeking to 32.440 seconds highlights the new speaker despite floating point rounding', async t => {
  const { element, playback, view } = replayPlayer(t);
  view.render({ id: 'call', state: 'review', replay: {
    durationMs: 40000, waveform: [20], intervals: [
      { eventId: 'caller', startMs: 26710, endMs: 28000 },
      { eventId: 'assistant', startMs: 32440, endMs: 33000 },
    ],
  } });
  await Promise.resolve();
  element('replay-audio').dispatchEvent(new Event('loadedmetadata'));
  view.seek(32440);
  assert.equal(playback.at(-1)[0], 'assistant');
  view.reset();
});

test('local replay stays playable through review updates and adopts server timing without restarting', async t => {
  const loads = [];
  const { element, playback, view } = replayPlayer(t, async signal => {
    loads.push(signal);
    return new Blob(['remote']);
  });
  const audio = element('replay-audio');
  const play = element('replay-play');
  const review = { id: 'first', state: 'review' };
  const summary = { durationMs: 1000, waveform: [20], intervals: [] };
  const local = { id: review.id, wav: new Blob(['local']), summary };
  view.reset();
  view.render(review, { id: review.id });
  assert.equal(element('replay-status').textContent, 'Preparing call recording…');
  assert.equal(play.disabled, true);
  view.render(review, local);
  await Promise.resolve();
  const source = audio.src;
  assert.equal(await resolveObjectURL(source).text(), 'local');
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(play.disabled, false);
  assert.equal(element('replay-player').hidden, false);
  audio.play = async () => { audio.paused = false; };
  play.dispatchEvent(new Event('click'));
  await Promise.resolve();
  view.seek(550);
  view.render(review, local);
  assert.equal(element('replay-status').hidden, true);
  const replay = { ...summary, intervals: [{ eventId: 'aligned', startMs: 500, endMs: 600 }] };
  view.render({ ...review, replay }, local);
  assert.deepEqual(playback.at(-1), ['aligned', true, false]);
  assert.equal(audio.src, source);
  assert.equal(audio.currentTime, 0.55);
  assert.equal(audio.paused, false);
  assert.equal(loads.length, 0);

  view.render({ ...review, id: 'second', replay }, local);
  await Promise.resolve();
  assert.equal(audio.paused, true);
  assert.equal(resolveObjectURL(source), undefined);
  assert.equal(loads.length, 1);
  assert.equal(await resolveObjectURL(audio.src).text(), 'remote');
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(play.disabled, false);
  view.reset();
});

test('the Operator replay restores its partial audio warning after a failed start and clears it on reset', async t => {
  const { element, playback, view } = replayPlayer(t);
  const status = element('replay-status');
  const audio = element('replay-audio');
  const play = element('replay-play');
  const replay = { durationMs: 1000, waveform: [20], intervals: [
    { eventId: 'first-turn', startMs: 100, endMs: 300 },
    { eventId: 'next-turn', startMs: 700, endMs: 900 },
  ] };
  view.render({ id: 'first', state: 'review', replay: { ...replay, missingApplicationAudio: true } });
  await Promise.resolve();
  audio.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(status.textContent, 'Some Atlas guidance was not recorded.');
  assert.equal(status.hidden, false);
  assert.equal(play.disabled, false);
  view.seek(500);
  assert.equal(audio.currentTime, 0.5);
  assert.deepEqual(playback.at(-1), ['first-turn', false, false]);

  const scrubber = element('replay-seek');
  audio.seeking = true;
  view.seek(650);
  view.seek(800);
  assert.equal(audio.currentTime, 0.5);
  assert.equal(scrubber.value, 0.8);
  assert.deepEqual(playback.at(-1), ['next-turn', false, false]);
  audio.seeking = false;
  audio.dispatchEvent(new Event('seeked'));
  assert.equal(audio.currentTime, 0.8);

  element('messages').dispatchEvent(new Event('wheel'));
  scrubber.value = '0.75';
  scrubber.dispatchEvent(new Event('input'));
  assert.equal(audio.currentTime, 0.75);
  assert.deepEqual(playback.at(-1), ['next-turn', true, true]);
  assert.equal(element('replay-follow').hidden, false);
  scrubber.dispatchEvent(new Event('click'));
  assert.deepEqual(playback.at(-1), ['next-turn', true, true]);
  element('replay-back').dispatchEvent(new Event('click'));
  assert.equal(audio.currentTime, 0);
  assert.deepEqual(playback.at(-1), ['first-turn', true, true]);

  audio.play = async () => { throw new DOMException('Playback interrupted', 'AbortError'); };
  play.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(status.textContent, 'Call recording could not be played.');
  assert.equal(status.hidden, false);

  audio.play = async () => { audio.paused = false; };
  element('messages').dispatchEvent(new Event('wheel'));
  assert.equal(element('replay-follow').hidden, false);
  play.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(element('replay-follow').hidden, true);
  view.seek(500);
  assert.deepEqual(playback.at(-1), ['first-turn', true, false]);
  view.seek(750);
  assert.deepEqual(playback.at(-1), ['next-turn', true, false]);
  element('messages').dispatchEvent(new Event('wheel'));
  view.seek(850);
  assert.deepEqual(playback.at(-1), ['next-turn', false, false]);
  assert.equal(status.textContent, 'Some Atlas guidance was not recorded.');
  assert.equal(status.hidden, false);

  play.dispatchEvent(new Event('click'));
  let cancelPlay;
  audio.play = () => {
    audio.paused = false;
    return new Promise((resolve, reject) => { cancelPlay = reject; });
  };
  play.dispatchEvent(new Event('click'));
  play.dispatchEvent(new Event('click'));
  cancelPlay(new DOMException('Playback paused', 'AbortError'));
  await Promise.resolve();
  assert.equal(status.textContent, 'Some Atlas guidance was not recorded.');

  play.dispatchEvent(new Event('click'));
  audio.seeking = true;
  view.seek(150);
  view.reset();
  audio.seeking = false;
  cancelPlay(new DOMException('Recording closed', 'AbortError'));
  await Promise.resolve();
  assert.equal(status.hidden, true);
  assert.equal(status.textContent, '');
  assert.equal(element('replay-player').hidden, true);
  view.render({ id: 'next', state: 'review', replay });
  assert.equal(status.hidden, true);
  await Promise.resolve();
  audio.currentTime = 0;
  audio.dispatchEvent(new Event('loadedmetadata'));
  audio.dispatchEvent(new Event('seeked'));
  assert.equal(audio.currentTime, 0);
  view.reset();
});

test('interrupted question deltas leading playback receive seeks only for recorded prefix samples', () => {
  const provider = [[1000, 1330], [1410, 1560], [1800, 2000]];
  const activity = { provider, rawProvider: [[1000, 2000]], providerTurns: [['f0', 'f4', 1020, 1560, 'interrupted']] };
  const captions = Array.from({ length: 5 }, (_, i) => ['f' + i, 21200 + i * 200, 21400 + i * 200, 750 + i * 200]);
  assert.deepEqual(replayIntervals(activity, captions), [
    { eventId: 'f0', startMs: 1000, endMs: 1200 },
    { eventId: 'f1', startMs: 1200, endMs: 1330 },
    { eventId: 'f2', startMs: 1410, endMs: 1560 },
  ]);
});

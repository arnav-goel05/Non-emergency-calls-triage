const sampleEveryMs = 40;
const lookBehindMs = 250;
const noiseWindowMs = 450;
const longestTurnMs = 15_000;
const comparisonWindowMs = 45_000;

function quantile(values, fraction) {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

function frameLevel(samples) {
  let squares = 0;
  let clipped = false;
  for (const sample of samples) {
    squares += sample * sample;
    clipped ||= Math.abs(sample) >= 0.97;
  }
  return { dB: 10 * Math.log10(Math.max(squares / samples.length, 1e-10)), clipped };
}

export function measureSpeech(frames, start, end) {
  const window = frames.filter(({ at }) => at >= start && at <= end);
  const noise = frames.filter(({ at }) => at < start && at >= start - noiseWindowMs);
  if (noise.length < 5 || window.length < 12 || window.some(({ clipped }) => clipped)) return;
  if (window[0].at - start > 120 || end - window.at(-1).at > 120) return;
  if (window.some(({ at }, i) => i > 0 && at - window[i - 1].at > 150)) return;

  const noiseFloor = quantile(noise.map(({ dB }) => dB), 0.65);
  const levels = window.map(({ dB }) => dB);
  const foreground = levels.filter((dB) => dB >= Math.max(-58, noiseFloor + 12));
  if (foreground.length < 8 || foreground.length < window.length * 0.22) return;

  // A steady tone or steady background does not provide speech-level evidence.
  if (quantile(foreground, 0.85) - quantile(foreground, 0.2) < 4) return;
  return { dB: quantile(foreground, 0.5), noiseFloor, at: end };
}

export function compareVoiceLevels(previous, current) {
  if (!previous || !current || current.at <= previous.at || current.at - previous.at > comparisonWindowMs) return;
  if (Math.abs(current.noiseFloor - previous.noiseFloor) > 6) return;
  const drop = previous.dB - current.dB;
  if (drop >= 8 && drop <= 60) return Math.round(drop);
}

function hasSpokenWords(transcript) {
  const content = transcript.replace(/\[[^\]]*\]|\([^)]*\)/g, '');
  return (content.match(/\b[A-Za-z]{2,}\b/g)?.length ?? 0) >= 3;
}

export function createVoiceLevelMeter(operatorAudio) {
  const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!AudioContext) return;

  let context;
  try {
    context = new AudioContext();
    void context.resume().catch(() => {});
  } catch {
    return;
  }

  let interval;
  let previous;
  let turn;
  let closed = false;
  const frames = [];
  const candidates = new Map();
  operatorAudio?.addEventListener('playing', maskOutput);

  function attach(stream) {
    if (closed || interval !== undefined) return;
    try {
      const source = context.createMediaStreamSource(stream);
      const highpass = context.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 100;
      const lowpass = context.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 4_000;
      const analyser = context.createAnalyser();
      const samples = new Float32Array(analyser.fftSize);
      source.connect(highpass).connect(lowpass).connect(analyser);
      interval = setInterval(() => {
        if (context.state !== 'running') return;
        const at = performance.now();
        analyser.getFloatTimeDomainData(samples);
        const masked = operatorAudio && !operatorAudio.paused && !operatorAudio.ended && !operatorAudio.muted;
        frames.push({ at, masked, ...frameLevel(samples) });
        while (frames.length && frames[0].at < at - longestTurnMs - 1_000) frames.shift();
      }, sampleEveryMs);
    } catch {
      close();
    }
  }

  function speechStarted(itemId, audioStartMs, outputPlaying) {
    if (!itemId || !Number.isFinite(audioStartMs)) return;
    const operatorPlaying = operatorAudio && !operatorAudio.paused && !operatorAudio.ended && !operatorAudio.muted;
    turn = { itemId, audioStartMs, at: performance.now() - lookBehindMs, outputPlaying: outputPlaying || operatorPlaying };
  }

  function maskOutput() {
    if (turn) turn.outputPlaying = true;
  }

  function speechStopped(itemId, audioEndMs) {
    if (turn?.itemId !== itemId) return;
    const active = turn;
    turn = undefined;
    const end = performance.now();
    const duration = audioEndMs - active.audioStartMs;
    if (!Number.isFinite(duration) || duration < 500 || duration > longestTurnMs || active.outputPlaying
      || Math.abs(end - active.at - duration) > 650) return;
    const level = measureSpeech(frames, active.at, end);
    if (level) candidates.set(itemId, level);
    for (const [id, candidate] of candidates) {
      if (end - candidate.at > longestTurnMs) candidates.delete(id);
    }
  }

  function complete(itemId, transcript) {
    const level = candidates.get(itemId);
    candidates.delete(itemId);
    if (!level || !hasSpokenWords(transcript)) {
      previous = undefined;
      return;
    }
    if (previous && level.at <= previous.at) return;
    const cue = compareVoiceLevels(previous, level);
    previous = level;
    return cue;
  }

  function completeInterval(start, end, transcript, assistantOverlapped) {
    const overlapped = frames.some(({ at, masked }) => at >= start && at <= end && masked);
    const level = !assistantOverlapped && !overlapped && end - start <= longestTurnMs && measureSpeech(frames, start, end);
    if (!level || !hasSpokenWords(transcript)) {
      previous = undefined;
      return;
    }
    if (previous && level.at <= previous.at) return;
    const cue = compareVoiceLevels(previous, level);
    previous = level;
    return cue;
  }

  function close() {
    if (closed) return;
    closed = true;
    operatorAudio?.removeEventListener('playing', maskOutput);
    clearInterval(interval);
    frames.length = 0;
    candidates.clear();
    turn = previous = undefined;
    void context.close().catch(() => {});
  }

  return { attach, speechStarted, speechStopped, maskOutput, complete, completeInterval, close };
}

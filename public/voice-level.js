const SAMPLE_EVERY_MS = 40;
const LOOK_BEHIND_MS = 250;
const NOISE_WINDOW_MS = 450;
const LONGEST_TURN_MS = 15_000;
const COMPARISON_WINDOW_MS = 45_000;
const SPEECH_END_SILENCE_MS = 380;
const MIN_SPEECH_DURATION_MS = 500;

function quantile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

function frameLevel(samples) {
  let squares = 0;
  let clipped = false;
  for (const sample of samples) {
    squares += sample * sample;
    clipped ||= Math.abs(sample) >= 0.97;
  }
  return {
    dB: 10 * Math.log10(Math.max(squares / samples.length, 1e-10)),
    clipped,
  };
}

export function rmsToDb(rms) {
  if (typeof rms !== 'number' || !Number.isFinite(rms) || rms <= 0) return -100;
  return 20 * Math.log10(Math.max(rms, 1e-5));
}

export function measureSpeech(frames, start, end) {
  const window = frames.filter(({ at }) => at >= start && at <= end);
  const noise = frames.filter(({ at, masked }) => !masked && at < start && at >= start - NOISE_WINDOW_MS);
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
  if (!previous || !current || current.at <= previous.at || current.at - previous.at > COMPARISON_WINDOW_MS) return;
  if (Math.abs(current.noiseFloor - previous.noiseFloor) > 6) return;
  const drop = previous.dB - current.dB;
  if (drop >= 8 && drop <= 60) return Math.round(drop);
}

export function hasSpokenWords(transcript) {
  if (typeof transcript !== 'string') return false;
  const content = transcript.replace(/\[[^\]]*\]|\([^)]*\)/g, '');
  return (content.match(/\b[A-Za-z]{2,}\b/g)?.length ?? 0) >= 3;
}

export function createVoiceLevelMeter(operatorAudioOrOptions = null) {
  const isOptions =
    operatorAudioOrOptions &&
    typeof operatorAudioOrOptions === 'object' &&
    typeof operatorAudioOrOptions.addEventListener !== 'function';
  const operatorAudio = isOptions ? (operatorAudioOrOptions.operatorAudio ?? null) : operatorAudioOrOptions;
  const onCue = isOptions && typeof operatorAudioOrOptions.onCue === 'function'
    ? operatorAudioOrOptions.onCue
    : null;

  let context = null;
  let sourceNode = null;
  let highpassNode = null;
  let lowpassNode = null;
  let analyserNode = null;
  let interval;
  let previous;
  let turn;
  let assistantSpeaking = false;
  let muted = false;
  let closed = false;
  const frames = [];
  const candidates = new Map();

  // Lightweight live speech-interval tracking for continuous worklet RMS feeds.
  let speechBurstStart = null;
  let speechLastActiveAt = null;
  let activeStreak = 0;
  let burstMasked = false;
  const completedIntervals = [];

  function isOperatorOutputPlaying() {
    if (assistantSpeaking) return true;
    return Boolean(operatorAudio && !operatorAudio.paused && !operatorAudio.ended && !operatorAudio.muted);
  }

  function maskOutput() {
    if (turn) turn.outputPlaying = true;
    if (speechBurstStart !== null) burstMasked = true;
  }

  operatorAudio?.addEventListener('playing', maskOutput);

  function pushFrame({ at, dB, clipped = false, masked = false }) {
    if (closed) return;
    frames.push({ at, dB, clipped, masked });
    const cutoff = at - LONGEST_TURN_MS - 1_500;
    while (frames.length && frames[0].at < cutoff) frames.shift();
    while (completedIntervals.length && completedIntervals[0].end < cutoff) completedIntervals.shift();

    // Estimate ambient noise floor from recent frames prior to any active speech burst.
    const recentQuiet = frames
      .filter((f) => f.at >= at - NOISE_WINDOW_MS && f.at < (speechBurstStart ?? at) && !f.masked)
      .map((f) => f.dB);
    const ambientFloor = recentQuiet.length >= 5 ? quantile(recentQuiet, 0.65) : -68;
    const activeThreshold = Math.max(-58, ambientFloor + 10);

    if (masked) {
      if (speechBurstStart !== null) burstMasked = true;
      activeStreak = 0;
      return;
    }

    if (dB >= activeThreshold) {
      activeStreak += 1;
      speechLastActiveAt = at;
      if (speechBurstStart === null && activeStreak >= 3) {
        speechBurstStart = Math.max(0, at - LOOK_BEHIND_MS);
        burstMasked = false;
      }
    } else {
      activeStreak = 0;
      if (speechBurstStart !== null && speechLastActiveAt !== null && at - speechLastActiveAt >= SPEECH_END_SILENCE_MS) {
        const start = speechBurstStart;
        const end = speechLastActiveAt;
        const overlapped = burstMasked;
        speechBurstStart = null;
        speechLastActiveAt = null;
        burstMasked = false;
        if (end - start >= MIN_SPEECH_DURATION_MS && end - start <= LONGEST_TURN_MS) {
          completedIntervals.push({ start, end, overlapped });
        }
      }
    }
  }

  function emitCue(dropDb, messageId = null) {
    if (typeof dropDb !== 'number' || !Number.isFinite(dropDb)) return null;
    const cue = {
      voiceCue: 'quieter',
      voiceLevelDropDb: dropDb,
      ...(messageId ? { messageId } : {}),
    };
    if (onCue) {
      try {
        onCue(cue);
      } catch {
        // Ignore subscriber errors so audio metering stays resilient.
      }
    }
    return cue;
  }

  function attach(stream) {
    if (closed || interval !== undefined || !stream) return false;
    const AudioContextCtor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioContextCtor) return false;
    try {
      context = new AudioContextCtor();
      void context.resume().catch(() => {});
      sourceNode = context.createMediaStreamSource(stream);
      highpassNode = context.createBiquadFilter();
      highpassNode.type = 'highpass';
      highpassNode.frequency.value = 100;
      lowpassNode = context.createBiquadFilter();
      lowpassNode.type = 'lowpass';
      lowpassNode.frequency.value = 4_000;
      analyserNode = context.createAnalyser();
      const samples = new Float32Array(analyserNode.fftSize);
      sourceNode.connect(highpassNode).connect(lowpassNode).connect(analyserNode);
      interval = setInterval(() => {
        if (!context || context.state !== 'running' || muted) return;
        const at = performance.now();
        analyserNode.getFloatTimeDomainData(samples);
        const masked = isOperatorOutputPlaying();
        const level = frameLevel(samples);
        pushFrame({ at, masked, ...level });
      }, SAMPLE_EVERY_MS);
      return true;
    } catch {
      close();
      return false;
    }
  }

  function observeRms(rms, { clipped = false, masked, at = performance.now() } = {}) {
    if (closed || muted || typeof rms !== 'number' || !Number.isFinite(rms)) return;
    const isMasked = masked !== undefined ? Boolean(masked) : isOperatorOutputPlaying();
    pushFrame({
      at,
      dB: rmsToDb(rms),
      clipped: Boolean(clipped || rms >= 0.97),
      masked: isMasked,
    });
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    reset();
  }

  function setAssistantSpeaking(speaking) {
    assistantSpeaking = Boolean(speaking);
    if (assistantSpeaking) maskOutput();
  }

  function speechStarted(itemId, audioStartMs, outputPlaying = false) {
    if (!itemId || !Number.isFinite(audioStartMs)) return;
    turn = {
      itemId,
      audioStartMs,
      at: performance.now() - LOOK_BEHIND_MS,
      outputPlaying: Boolean(outputPlaying) || isOperatorOutputPlaying(),
    };
  }

  function speechStopped(itemId, audioEndMs) {
    if (turn?.itemId !== itemId) return;
    const active = turn;
    turn = undefined;
    const end = performance.now();
    const duration = audioEndMs - active.audioStartMs;
    if (
      !Number.isFinite(duration) ||
      duration < MIN_SPEECH_DURATION_MS ||
      duration > LONGEST_TURN_MS ||
      active.outputPlaying ||
      Math.abs(end - active.at - duration) > 650
    ) {
      return;
    }
    const level = measureSpeech(frames, active.at, end);
    if (level) candidates.set(itemId, level);
    for (const [id, candidate] of candidates) {
      if (end - candidate.at > LONGEST_TURN_MS) candidates.delete(id);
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
    const dropDb = compareVoiceLevels(previous, level);
    previous = level;
    if (dropDb !== undefined) emitCue(dropDb, itemId);
    return dropDb;
  }

  function completeInterval(start, end, transcript, assistantOverlapped = false, messageId = null) {
    const overlapped = frames.some(({ at, masked }) => at >= start && at <= end && masked);
    const level =
      !assistantOverlapped &&
      !overlapped &&
      end - start <= LONGEST_TURN_MS &&
      measureSpeech(frames, start, end);
    if (!level || !hasSpokenWords(transcript)) {
      previous = undefined;
      return;
    }
    if (previous && level.at <= previous.at) return;
    const dropDb = compareVoiceLevels(previous, level);
    previous = level;
    if (dropDb !== undefined) emitCue(dropDb, messageId);
    return dropDb;
  }

  function completeTurn({ transcript, messageId = null, start = null, end = null, assistantOverlapped = false } = {}) {
    if (Number.isFinite(start) && Number.isFinite(end)) {
      completedIntervals.length = 0;
      speechBurstStart = null;
      speechLastActiveAt = null;
      burstMasked = false;
      activeStreak = 0;
      const dropDb = completeInterval(start, end, transcript, assistantOverlapped, messageId);
      return dropDb !== undefined ? { voiceCue: 'quieter', voiceLevelDropDb: dropDb, messageId } : null;
    }

    let intervalToUse = null;
    if (speechBurstStart !== null && speechLastActiveAt !== null) {
      const s = speechBurstStart;
      const e = speechLastActiveAt;
      const overlapped = burstMasked;
      if (e - s >= MIN_SPEECH_DURATION_MS && e - s <= LONGEST_TURN_MS) {
        intervalToUse = { start: s, end: e, overlapped };
      }
    }
    if (!intervalToUse && completedIntervals.length > 0) {
      intervalToUse = completedIntervals.at(-1);
    }

    // Clear all accumulated bursts for this turn so earlier pauses never leak into the next turn.
    completedIntervals.length = 0;
    speechBurstStart = null;
    speechLastActiveAt = null;
    burstMasked = false;
    activeStreak = 0;

    if (!intervalToUse) {
      previous = undefined;
      return null;
    }

    const dropDb = completeInterval(
      intervalToUse.start,
      intervalToUse.end,
      transcript,
      assistantOverlapped || intervalToUse.overlapped,
      messageId,
    );
    return dropDb !== undefined ? { voiceCue: 'quieter', voiceLevelDropDb: dropDb, messageId } : null;
  }

  function reset() {
    frames.length = 0;
    candidates.clear();
    completedIntervals.length = 0;
    turn = undefined;
    previous = undefined;
    speechBurstStart = null;
    speechLastActiveAt = null;
    activeStreak = 0;
    burstMasked = false;
    assistantSpeaking = false;
  }

  function close() {
    if (closed) return;
    closed = true;
    operatorAudio?.removeEventListener('playing', maskOutput);
    if (interval !== undefined) {
      clearInterval(interval);
      interval = undefined;
    }
    for (const node of [sourceNode, highpassNode, lowpassNode, analyserNode]) {
      if (!node) continue;
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors on already-torn-down audio nodes.
      }
    }
    sourceNode = null;
    highpassNode = null;
    lowpassNode = null;
    analyserNode = null;
    reset();
    if (context) {
      const ctx = context;
      context = null;
      void ctx.close().catch(() => {});
    }
  }

  return {
    attach,
    observeRms,
    setMuted,
    setAssistantSpeaking,
    speechStarted,
    speechStopped,
    maskOutput,
    complete,
    completeInterval,
    completeTurn,
    reset,
    close,
  };
}

const NOVELTY_VOICES = new Set([
  'albert',
  'bad news',
  'bahh',
  'bells',
  'boing',
  'bubbles',
  'cellos',
  'eddy',
  'flo',
  'fred',
  'good news',
  'grandma',
  'grandpa',
  'jester',
  'junior',
  'kathy',
  'organ',
  'ralph',
  'reed',
  'rocko',
  'sandy',
  'shelley',
  'superstar',
  'trinoids',
  'whisper',
  'wobble',
  'zarvox',
]);

// Curated clear English voices distinct from Gemini's Kore voice, consistent per scenario.
const SCENARIO_VOICE_PREFERENCES = Object.freeze({
  'active-threat-toa-payoh': [
    'Daniel',
    'Google UK English Male',
    'Alex',
    'Oliver',
    'Arthur',
    'Moira',
    'Tessa',
    'Samantha',
    'Google US English',
  ],
  'witness-breakin-bugis': [
    'Moira',
    'Tessa',
    'Daniel',
    'Google UK English Male',
    'Alex',
    'Karen',
    'Samantha',
    'Google UK English Female',
    'Google US English',
  ],
  'scam-fraud-guidance': [
    'Tessa',
    'Samantha',
    'Daniel',
    'Google US English',
    'Alex',
    'Moira',
    'Karen',
    'Google UK English Male',
  ],
});

const DEFAULT_VOICE_PREFERENCES = [
  'Daniel',
  'Moira',
  'Tessa',
  'Samantha',
  'Alex',
  'Google UK English Male',
  'Google US English',
  'Karen',
  'Oliver',
  'Arthur',
];

const PREFERRED_LOCALES = ['en-sg', 'en-gb', 'en-au', 'en-ie', 'en-za', 'en-us'];

const VOICES_WAIT_TIMEOUT_MS = 300;
const CANCEL_SETTLE_DELAY_MS = 30;
const CHROME_RESUME_INTERVAL_MS = 4000;

function normalizeLocale(lang) {
  return typeof lang === 'string' ? lang.trim().replace(/_/g, '-').toLowerCase() : '';
}

function isEnglishVoice(voice) {
  const lang = normalizeLocale(voice?.lang);
  return lang === 'en' || lang.startsWith('en-');
}

function baseVoiceName(name) {
  if (typeof name !== 'string') return '';
  return name
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .trim()
    .toLowerCase();
}

function isNoveltyVoice(voice) {
  const base = baseVoiceName(voice?.name);
  return NOVELTY_VOICES.has(base);
}

function voiceQualityScore(voice) {
  let score = 0;
  const name = typeof voice?.name === 'string' ? voice.name.toLowerCase() : '';
  if (name.includes('premium') || name.includes('enhanced') || name.includes('natural')) {
    score += 4;
  }
  if (voice?.localService) {
    score += 2;
  }
  const lang = normalizeLocale(voice?.lang);
  const localeIdx = PREFERRED_LOCALES.indexOf(lang);
  if (localeIdx !== -1) {
    score += PREFERRED_LOCALES.length - localeIdx;
  }
  return score;
}

function matchesPreferredName(voice, preferredName) {
  const rawName = typeof voice?.name === 'string' ? voice.name.trim().toLowerCase() : '';
  const target = preferredName.toLowerCase();
  if (!rawName || !target) return false;
  if (rawName === target) return true;
  if (rawName.startsWith(`${target} `)) return true;
  return baseVoiceName(rawName) === target;
}

export function pickCallerVoice(voices, scenarioId = null) {
  if (!Array.isArray(voices) || voices.length === 0) return null;

  const englishVoices = voices.filter(isEnglishVoice);
  if (englishVoices.length === 0) return null;

  const naturalEnglish = englishVoices.filter((voice) => !isNoveltyVoice(voice));
  const pool = naturalEnglish.length > 0 ? naturalEnglish : englishVoices;

  const preferences =
    (typeof scenarioId === 'string' && SCENARIO_VOICE_PREFERENCES[scenarioId]) ||
    DEFAULT_VOICE_PREFERENCES;

  for (const preferred of preferences) {
    const matches = pool.filter((voice) => matchesPreferredName(voice, preferred));
    if (matches.length > 0) {
      matches.sort((a, b) => voiceQualityScore(b) - voiceQualityScore(a));
      return matches[0];
    }
  }

  const ranked = [...pool].sort((a, b) => voiceQualityScore(b) - voiceQualityScore(a));
  return ranked[0] ?? null;
}

export function computeSpeechTimeoutMs(text) {
  const cleaned = typeof text === 'string' ? text.trim() : '';
  const words = cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
  return Math.min(18000, Math.max(2500, words * 450 + 2500));
}

export function createCallerSpeech({
  speechSynthesis: injectedSynth,
  SpeechSynthesisUtterance: injectedUtteranceCtor,
} = {}) {
  const synth =
    injectedSynth !== undefined
      ? injectedSynth
      : typeof window !== 'undefined'
        ? window.speechSynthesis
        : null;
  const UtteranceCtor =
    injectedUtteranceCtor !== undefined
      ? injectedUtteranceCtor
      : typeof window !== 'undefined'
        ? window.SpeechSynthesisUtterance
        : null;

  let cachedVoices = [];
  let epoch = 0;
  let activeUtterance = null;
  let activeCancelFn = null;
  let speaking = false;

  function isSupported() {
    return Boolean(
      synth &&
        typeof synth.speak === 'function' &&
        typeof synth.cancel === 'function' &&
        typeof UtteranceCtor === 'function',
    );
  }

  function refreshVoices() {
    if (!synth || typeof synth.getVoices !== 'function') return cachedVoices;
    try {
      const next = synth.getVoices();
      if (Array.isArray(next) && next.length > 0) {
        cachedVoices = next;
      }
    } catch {
      // Ignore browser voice enumeration errors.
    }
    return cachedVoices;
  }

  const onVoicesChanged = () => {
    refreshVoices();
  };

  if (synth && typeof synth.addEventListener === 'function') {
    try {
      synth.addEventListener('voiceschanged', onVoicesChanged);
    } catch {
      // Ignore if environment does not support EventTarget on speechSynthesis.
    }
  }
  refreshVoices();

  function waitForVoices(timeoutMs = VOICES_WAIT_TIMEOUT_MS, signal = null) {
    const existing = refreshVoices();
    if (existing.length > 0 || !synth || typeof synth.addEventListener !== 'function') {
      return Promise.resolve(existing);
    }
    if (signal?.aborted) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;

      function done() {
        if (settled) return;
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          synth.removeEventListener('voiceschanged', onReady);
        } catch {
          // Ignore listener cleanup errors.
        }
        signal?.removeEventListener('abort', done);
        resolve(refreshVoices());
      }

      function onReady() {
        if (refreshVoices().length > 0) {
          done();
        }
      }

      try {
        synth.addEventListener('voiceschanged', onReady);
      } catch {
        done();
        return;
      }
      signal?.addEventListener('abort', done, { once: true });
      timer = setTimeout(done, timeoutMs);
    });
  }

  function cancel() {
    epoch += 1;
    speaking = false;
    activeUtterance = null;
    if (activeCancelFn) {
      const fn = activeCancelFn;
      activeCancelFn = null;
      fn();
    }
    if (synth && typeof synth.cancel === 'function') {
      try {
        synth.cancel();
      } catch {
        // Ignore cancel errors.
      }
    }
  }

  async function speak(text, { scenarioId = null, signal = null } = {}) {
    const cleaned = typeof text === 'string' ? text.trim() : '';
    if (!isSupported()) {
      return { completed: false, cancelled: false, reason: 'unsupported' };
    }
    if (!cleaned) {
      return { completed: false, cancelled: false, reason: 'empty' };
    }
    if (signal?.aborted) {
      return { completed: false, cancelled: true, reason: 'cancelled' };
    }

    // Cancel any in-flight utterance cleanly before starting the new one.
    const wasBusy = Boolean(speaking || synth.speaking || synth.pending);
    cancel();
    const myEpoch = ++epoch;

    const voices = await waitForVoices(VOICES_WAIT_TIMEOUT_MS, signal);
    if (myEpoch !== epoch || signal?.aborted) {
      return { completed: false, cancelled: true, reason: 'cancelled' };
    }

    // Always invoke speechSynthesis.cancel() immediately before queuing a new utterance.
    try {
      synth.cancel();
    } catch {
      // Ignore cancel errors.
    }

    if (wasBusy) {
      await new Promise((resolve) => {
        let timer = null;
        function done() {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          signal?.removeEventListener('abort', done);
          resolve();
        }
        signal?.addEventListener('abort', done, { once: true });
        timer = setTimeout(done, CANCEL_SETTLE_DELAY_MS);
      });
      if (myEpoch !== epoch || signal?.aborted) {
        return { completed: false, cancelled: true, reason: 'cancelled' };
      }
    }

    const selectedVoice = pickCallerVoice(voices, scenarioId);
    const ceilingMs = computeSpeechTimeoutMs(cleaned);

    return new Promise((resolve) => {
      let settled = false;
      let ceilingTimer = null;
      let resumeInterval = null;

      function finish(result) {
        if (settled) return;
        settled = true;
        speaking = false;
        if (ceilingTimer !== null) {
          clearTimeout(ceilingTimer);
          ceilingTimer = null;
        }
        if (resumeInterval !== null) {
          clearInterval(resumeInterval);
          resumeInterval = null;
        }
        signal?.removeEventListener('abort', onAbort);
        if (activeCancelFn === onExternalCancel) {
          activeCancelFn = null;
        }
        if (activeUtterance === utterance) {
          activeUtterance = null;
        }
        resolve(result);
      }

      function onExternalCancel() {
        finish({ completed: false, cancelled: true, reason: 'cancelled' });
      }

      function onAbort() {
        try {
          synth.cancel();
        } catch {
          // Ignore cancel errors.
        }
        finish({ completed: false, cancelled: true, reason: 'cancelled' });
      }

      let utterance;
      try {
        utterance = new UtteranceCtor(cleaned);
      } catch {
        finish({ completed: false, cancelled: false, reason: 'error' });
        return;
      }

      if (selectedVoice) {
        try {
          utterance.voice = selectedVoice;
        } catch {
          // Some browsers throw if a voice object becomes stale.
        }
      }
      utterance.lang = selectedVoice?.lang || 'en-GB';
      utterance.rate = 1.02;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      // Retain a strong reference until settled to prevent Chrome GC from dropping onend.
      activeUtterance = utterance;
      activeCancelFn = onExternalCancel;
      speaking = true;

      utterance.onend = () => {
        finish({ completed: true, cancelled: false, reason: 'ended' });
      };

      utterance.onerror = (event) => {
        const errCode = typeof event?.error === 'string' ? event.error.toLowerCase() : '';
        const cancelled = errCode === 'canceled' || errCode === 'interrupted' || Boolean(signal?.aborted);
        finish({
          completed: false,
          cancelled,
          reason: cancelled ? 'cancelled' : 'error',
        });
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      // Safe timeout ceiling guards against Chrome's known missing-onend bug so Promise never hangs.
      ceilingTimer = setTimeout(() => {
        try {
          synth.cancel();
        } catch {
          // Ignore cancel errors.
        }
        finish({ completed: true, cancelled: false, reason: 'timeout' });
      }, ceilingMs);

      // Guard against Chrome auto-pausing longer utterances after ~15s.
      if (typeof synth.resume === 'function') {
        resumeInterval = setInterval(() => {
          try {
            if (synth.paused) {
              synth.resume();
            }
          } catch {
            // Ignore resume errors.
          }
        }, CHROME_RESUME_INTERVAL_MS);
      }

      try {
        synth.speak(utterance);
      } catch {
        finish({ completed: false, cancelled: false, reason: 'error' });
      }
    });
  }

  function destroy() {
    cancel();
    if (synth && typeof synth.removeEventListener === 'function') {
      try {
        synth.removeEventListener('voiceschanged', onVoicesChanged);
      } catch {
        // Ignore cleanup errors.
      }
    }
  }

  return {
    isSupported,
    isSpeaking: () => speaking,
    getVoices: () => [...refreshVoices()],
    selectVoice: (scenarioId = null) => pickCallerVoice(refreshVoices(), scenarioId),
    speak,
    cancel,
    destroy,
  };
}

const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 640; // 40ms @ 16kHz = 1280 bytes Int16 PCM

class AtlasPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_SAMPLE_RATE;
    this.phase = 0;
    this.prevSample = 0;
    this.hasPrev = false;
    this.muted = false;
    this.outBuffer = new Int16Array(CHUNK_SAMPLES);
    this.outIndex = 0;
    this.rmsSumSq = 0;
    this.rmsCount = 0;

    this.port.onmessage = (event) => {
      const data = event.data;
      if (data && data.type === 'mute') {
        this.muted = Boolean(data.muted);
        if (this.muted) {
          this.outIndex = 0;
          this.rmsSumSq = 0;
          this.rmsCount = 0;
        }
      }
    };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }

    const channel = input[0];
    if (this.muted) {
      this.prevSample = channel[channel.length - 1];
      this.hasPrev = true;
      return true;
    }

    for (let i = 0; i < channel.length; i += 1) {
      const s = channel[i];
      this.rmsSumSq += s * s;
      this.rmsCount += 1;
    }

    const len = channel.length;
    let phase = this.phase;

    // Stop before len - 1 so any fractional position between channel[len - 1] and the next
    // block's channel[0] carries over into [-1, 0) on the next quantum for true cross-block
    // linear interpolation (critical for non-integer ratios such as 44.1 kHz -> 16 kHz).
    while (phase < len - 1) {
      const idx = Math.floor(phase);
      const frac = phase - idx;
      let sample;

      if (idx < 0) {
        const s0 = this.hasPrev ? this.prevSample : channel[0];
        const s1 = channel[0];
        sample = s0 + (s1 - s0) * frac;
      } else {
        const s0 = channel[idx];
        const s1 = channel[idx + 1];
        sample = s0 + (s1 - s0) * frac;
      }

      const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
      this.outBuffer[this.outIndex] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
      this.outIndex += 1;

      if (this.outIndex >= CHUNK_SAMPLES) {
        const rms = this.rmsCount > 0 ? Math.sqrt(this.rmsSumSq / this.rmsCount) : 0;
        const payload = this.outBuffer;
        this.outBuffer = new Int16Array(CHUNK_SAMPLES);
        this.outIndex = 0;
        this.rmsSumSq = 0;
        this.rmsCount = 0;
        this.port.postMessage({ pcm: payload.buffer, rms }, [payload.buffer]);
      }

      phase += this.ratio;
    }

    this.phase = phase - len;
    this.prevSample = channel[len - 1];
    this.hasPrev = true;
    return true;
  }
}

registerProcessor('atlas-pcm-capture', AtlasPcmCaptureProcessor);

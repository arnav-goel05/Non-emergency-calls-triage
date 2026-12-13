class SpfReplayCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.stride = Math.max(1, Math.round(sampleRate / 16000));
    this.rate = Math.round(sampleRate / this.stride);
    this.windowSize = Math.round(this.rate / 100);
    this.pcm = new Int16Array(this.windowSize * 100);
    this.activity = new Uint8Array(100);
    this.energy = new Float64Array(4);
    this.origin = undefined;
    this.position = 0;
    this.windows = 0;
    this.sum = 0;
    this.steps = 0;
    this.count = 0;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.end();
    };
  }

  flush() {
    if (!this.position) return;
    const pcm = this.pcm.slice(0, this.position);
    const activity = this.activity.slice(0, this.windows);
    this.port.postMessage({ pcm, activity }, [pcm.buffer, activity.buffer]);
    this.position = 0;
    this.windows = 0;
  }

  end() {
    if (this.stopped) return;
    this.stopped = true;
    this.flush();
    this.port.postMessage({ ended: true });
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    if (this.origin === undefined) {
      this.origin = currentFrame;
      this.port.postMessage({ origin: currentFrame / sampleRate * 1000, rate: this.rate, windowSize: this.windowSize });
    }
    const [microphone, provider, application, rawProvider] = inputs.map(input => input[0]);
    for (let index = 0; index < outputs[0][0].length; index += 1) {
      const mic = microphone?.[index] ?? 0;
      const ai = provider?.[index] ?? 0;
      const app = application?.[index] ?? 0;
      const raw = rawProvider?.[index] ?? 0;
      if (Math.abs(mic) >= 0.999 || Math.abs(ai) >= 0.999) this.clipped = true;
      this.energy[0] += mic * mic;
      this.energy[1] += ai * ai;
      this.energy[2] += app * app;
      this.energy[3] += raw * raw;
      this.sum += mic + ai + app;
      this.steps += 1;
      if (this.steps < this.stride) continue;

      this.pcm[this.position++] = Math.round(Math.max(-1, Math.min(1, this.sum / this.steps)) * 32767);
      this.sum = 0;
      this.steps = 0;
      this.count += 1;
      if (this.position % this.windowSize === 0) {
        let mask = 0;
        const samples = this.windowSize * this.stride;
        // Measure the actual source branches. The raw provider branch is timing
        // evidence only and never enters the recording mix.
        if (this.energy[0] > samples * 0.007 ** 2) mask |= 1;
        if (this.energy[1] > samples * 0.002 ** 2) mask |= 2;
        if (this.energy[2] > samples * 0.002 ** 2) mask |= 4;
        if (this.energy[3] > samples * 0.002 ** 2) mask |= 8;
        if (this.clipped) mask |= 16;
        if (this.energy[0] > samples * 0.04 ** 2 || this.energy[1] > samples * 0.025 ** 2) mask |= 32;
        this.clipped = false;
        this.activity[this.windows++] = mask;
        this.energy.fill(0);
      }
      if (this.position === this.pcm.length) this.flush();
      if (this.count >= this.rate * 20 * 60) {
        this.end();
        return false;
      }
    }
    return true;
  }
}

registerProcessor('spf-replay-capture', SpfReplayCapture);

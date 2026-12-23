const batchCount = 140;

function timeline(activity, bit, windowMs) {
  const spans = [];
  let frame = 0;
  let start;
  for (const batch of activity) {
    for (const mask of batch) {
      if ((mask & bit) && start === undefined) start = frame;
      if (!(mask & bit) && start !== undefined) {
        spans.push([Math.round(start * windowMs), Math.round(frame * windowMs)]);
        start = undefined;
      }
      frame += 1;
    }
  }
  if (start !== undefined) spans.push([Math.round(start * windowMs), Math.round(frame * windowMs)]);
  return spans;
}

function wavHeader(rate, length) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const bytes = new Uint8Array(header);
  const label = (offset, text) => bytes.set(new TextEncoder().encode(text), offset);
  label(0, 'RIFF');
  view.setUint32(4, length * 2 + 36, true);
  label(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, length * 2, true);
  return header;
}

export async function createSpfReplayCapture(context, signal, observer) {
  await context.audioWorklet.addModule('/spf-replay-worklet.js');
  if (signal.aborted) return;
  const node = new AudioWorkletNode(context, 'spf-replay-capture', {
    numberOfInputs: 4, numberOfOutputs: 1, outputChannelCount: [1],
    channelCount: 1, channelCountMode: 'explicit',
  });
  const chunks = [];
  const activity = [];
  const captions = new Map();
  const local = new Map();
  const localEnded = new Map();
  const providerTurns = [];
  let origin;
  let rate;
  let windowSize;
  let offerAt;
  let cutoff = Infinity;
  let stopped = false;
  let missingApplicationAudio = false;
  let close;
  const ended = new Promise(resolve => { close = resolve; });
  node.port.onmessage = ({ data }) => {
    if (data.origin !== undefined) ({ origin, rate, windowSize } = data);
    if (data.pcm && data.pcm.length) {
      chunks.push(data.pcm);
      activity.push(data.activity);
      if (!stopped && observer) {
        try { observer.batch(data.activity, windowSize / rate * 1000); }
        catch { observer = undefined; }
      }
      for (let i = 0; i < data.activity.length; i++) data.activity[i] &= 15;
    }
    if (data.ended) close();
  };
  signal.addEventListener('abort', () => {
    node.disconnect();
    close();
  }, { once: true });
  node.connect(context.destination);
  const now = () => context.currentTime * 1000;
  const elapsed = time => Math.round(time - origin);
  return {
    node,
    interruptObservation() {
      if (!stopped && origin !== undefined) observer?.interrupt(elapsed(now()));
    },
    noteUnrecordedApplicationAudio() { if (!stopped) missingApplicationAudio = true; },
    offered: () => { offerAt = now(); },
    caption(id, caller) {
      if (!stopped && typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && captions.size < 6000 && !captions.has(id)) {
        captions.set(id, now());
        if (caller && origin !== undefined) observer?.caller(id, elapsed(captions.get(id)));
      }
    },
    startLocal: (id, start = now()) => { if (!stopped) local.set(id, start); },
    endLocal: id => { if (!stopped && local.has(id)) localEnded.set(id, now()); },
    providerTurn(first, last, start, end, ids, interrupted = false) {
      if (!stopped && captions.has(first) && captions.has(last) && providerTurns.length < 600) {
        providerTurns.push([first, last, start, end, ...(interrupted ? ['interrupted'] : [])]);
        if (ids && origin !== undefined && observer) return () => {
          if (!stopped && !signal.aborted) observer?.reply(ids, elapsed(start), elapsed(end));
        };
      }
    },
    async finish() {
      if (stopped || signal.aborted) return;
      stopped = true;
      observer?.clear();
      cutoff = now();
      node.port.postMessage('stop');
      let timer;
      await Promise.race([ended, new Promise(resolve => { timer = setTimeout(resolve, 350); })]);
      clearTimeout(timer);
      node.disconnect();
      if (signal.aborted || origin === undefined) return;
      const available = chunks.reduce((total, chunk) => total + chunk.length, 0);
      const limit = Math.min(available, Math.floor((cutoff - origin) / 1000 * rate));
      if (limit <= 0) return;
      const durationMs = Math.floor(limit / rate * 1000);
      const peaks = new Float32Array(batchCount);
      const pcm = [];
      let position = 0;
      for (const stored of chunks) {
        const chunk = stored.subarray(0, Math.min(stored.length, limit - position));
        if (!chunk.length) break;
        for (const value of chunk) {
          const bar = Math.floor(position * batchCount / limit);
          peaks[bar] = Math.max(peaks[bar], Math.abs(value) / 32768);
          position += 1;
        }
        pcm.push(chunk);
      }
      const windowMs = windowSize / rate * 1000;
      const clip = spans => spans.map(([start, end]) => [start, Math.min(end, durationMs)]).filter(([start, end]) => end > start);
      const output = {
        offerOffsetMs: elapsed(offerAt ?? origin),
        durationMs,
        ...(missingApplicationAudio && { missingApplicationAudio }),
        waveform: Array.from(peaks, peak => Math.round(255 * Math.sqrt(peak))),
        caller: clip(timeline(activity, 1, windowMs)),
        provider: clip(timeline(activity, 2, windowMs)),
        application: clip(timeline(activity, 4, windowMs)),
        rawProvider: clip(timeline(activity, 8, windowMs)),
        captions: [...captions].map(([id, time]) => [id, elapsed(time)]),
        ...(providerTurns.length && { providerTurns: providerTurns.map(([first, last, start, end, ...status]) => [
          first, last, Math.max(0, elapsed(start)), Math.min(durationMs, elapsed(end)), ...status,
        ]).filter(([, , start, end]) => end > start) }),
        local: [...local].map(([id, start]) => [
          id, Math.max(0, elapsed(start)), Math.min(durationMs, elapsed(localEnded.get(id) ?? cutoff)),
        ]).filter(([, start, end]) => end > start),
      };
      if (!output.caller.length && !output.provider.length && !output.application.length) return;
      const metadata = new TextEncoder().encode(JSON.stringify(output));
      const size = new ArrayBuffer(4);
      new DataView(size).setUint32(0, metadata.length, true);
      const wav = new Blob([wavHeader(rate, limit), ...pcm], { type: 'audio/wav' });
      return {
        wav,
        body: new Blob([size, metadata, wav], { type: 'application/octet-stream' }),
        summary: { durationMs, waveform: output.waveform, missingApplicationAudio, intervals: [] },
      };
    },
  };
}

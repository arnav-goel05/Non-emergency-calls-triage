// Replay worklet masks, one entry per ~10 ms. The high bits are local
// quality checks. Neither PCM nor the masks leave this observer.
const mic = 1, heard = 2, application = 4, raw = 8, clipped = 16, strong = 32;
const maxWindowMs = 20_000;

function measure(frames, bit, step) {
  let voiced = 0, before = 0, gap = 0, longest = 0, loud = 0, loudBefore = 0;
  for (const mask of frames) {
    if (mask & (clipped | application | (bit === mic ? heard : mic))) return;
    if (bit === heard && (mask & raw) && !(mask & heard)) return;
    if (!(mask & bit)) {
      gap++;
      continue;
    }
    if (gap > longest) {
      before = voiced;
      loudBefore = loud;
      longest = gap;
    }
    gap = 0;
    if (mask & strong) loud++;
    voiced++;
  }
  // Require a sustained, varying signal on both sides of the gap.
  const supported = (count, strongCount) => count * step >= 600 && strongCount >= count * 0.1 && strongCount < count * 0.99;
  if (longest * step < 900 || !supported(before, loudBefore) || !supported(voiced - before, loud - loudBefore)) return;
  return { pauseMs: Math.round(longest * step), durationMs: Math.round(frames.length * step) };
}

export function createPauseObserver(send, signal) {
  const masks = [];
  const callers = [];
  const replies = [];
  const reported = new Set();
  let firstFrame = 0;
  let interruptedAt = -Infinity;
  let busy = false;
  function clear() {
    callers.length = replies.length = masks.length = 0;
  }
  signal.addEventListener('abort', clear, { once: true });

  function report(speaker, ids, timing) {
    if (busy || !ids.length || ids.length > 256) return;
    busy = true;
    reported.add(speaker);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
    // Separate from the ordered call/media queue. Failure drops the tag.
    void Promise.resolve().then(() => {
      deadline.throwIfAborted();
      return send({ speaker, ids, ...timing }, deadline);
    }).catch(() => {}).finally(() => { busy = false; });
  }

  return {
    interrupt(time) { interruptedAt = time; },
    caller(id, receipt) {
      if (signal.aborted || reported.has('caller')) return;
      callers.push({ id, receipt });
      if (callers.length > 512) callers.shift();
    },
    reply(ids, start, end) {
      if (signal.aborted || reported.has('assistant')) return;
      replies.push({ ids, start, end });
      if (replies.length > 4) replies.shift();
    },
    batch(activity, step) {
      if (signal.aborted || reported.size === 2) return;
      masks.push(...activity);
      const trim = Math.max(0, masks.length - Math.ceil((maxWindowMs + 4000) / step));
      masks.splice(0, trim);
      firstFrame += trim;
      const at = index => (firstFrame + index) * step;
      while (callers[0]?.receipt < at(0)) callers.shift();
      while (replies[0]?.end < at(0)) replies.shift();
      for (const bit of [mic, heard]) {
        const speaker = bit === mic ? 'caller' : 'assistant';
        if (reported.has(speaker)) continue;
        // Wait for the complete turn. Longer gaps separate bubbles.
        const end = masks.findLastIndex(mask => mask & bit);
        if (end < 0 || at(masks.length) - at(end + 1) < 1550) continue;
        let start = end;
        for (let index = end - 1; index >= 0 && (start - index - 1) * step <= 1550; index--) {
          if (masks[index] & bit) start = index;
        }
        if (start === 0 || at(start) <= interruptedAt || at(end + 1) - at(start) > maxWindowMs) continue;
        const timing = measure(masks.slice(start, end + 1), bit, step);
        if (!timing) continue;
        if (bit === heard) {
          const reply = replies.find(item => Math.abs(item.start - at(start)) <= 150 &&
            Math.abs(item.end - at(end + 1)) <= 150);
          if (reply) report(speaker, reply.ids, timing);
        } else {
          const parts = callers.filter(({ receipt }) => receipt >= at(start) - 150 && receipt <= at(end + 1) + 1500);
          if (parts.at(-1)?.receipt >= at(end + 1) - 250) report(speaker, parts.map(part => part.id), timing);
        }
      }
    },
    clear,
  };
}

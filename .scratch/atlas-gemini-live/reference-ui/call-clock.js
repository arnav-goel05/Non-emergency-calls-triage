export function createCallClock() {
  let offset;

  return {
    observe(serverTime) {
      if (!Number.isSafeInteger(serverTime) || serverTime < 0) return;
      // Network latency makes a server timestamp received now a lower bound. A late
      // response must not replace a better bound established by another response.
      const sample = serverTime - performance.now();
      offset = Math.max(sample, offset ?? sample);
    },
    now() {
      if (offset !== undefined) return Math.round(performance.now() + offset);
    },
    reset() {
      offset = undefined;
    },
  };
}

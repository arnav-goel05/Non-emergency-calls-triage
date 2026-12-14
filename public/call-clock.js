export function createCallClock() {
  let offset;

  return {
    observe(serverTime) {
      if (!Number.isSafeInteger(serverTime) || serverTime < 0) return;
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

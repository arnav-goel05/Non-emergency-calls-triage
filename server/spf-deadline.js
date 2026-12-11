export function createSpfDeadline(clock) {
  const now = () => clock.now?.() ?? performance.now();
  let paused = false;
  let pending;

  function disarm() {
    if (!pending?.scheduled) return;
    const { handle } = pending.scheduled;
    pending.scheduled = undefined;
    clock.clearTimeout(handle);
  }

  function arm() {
    if (paused || !pending) return;
    const scheduled = { at: now() + pending.remaining };
    pending.scheduled = scheduled;
    scheduled.handle = clock.setTimeout(() => {
      if (pending?.scheduled !== scheduled) return;
      const { callback } = pending;
      pending = undefined;
      callback();
    }, pending.remaining);
    scheduled.handle?.unref?.();
  }

  function cancel() {
    disarm();
    pending = undefined;
  }

  return {
    start(duration, callback) {
      cancel();
      pending = { remaining: duration, callback };
      arm();
    },
    cancel,
    setPaused(value) {
      if (paused === value) return;
      paused = value;
      if (paused && pending?.scheduled) {
        pending.remaining = Math.max(0, pending.scheduled.at - now());
        disarm();
      } else if (!paused) {
        arm();
      }
    },
    get paused() {
      return paused;
    },
  };
}

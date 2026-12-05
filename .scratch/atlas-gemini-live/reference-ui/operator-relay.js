export function createOperatorRelay({ speak, cancel, unavailable }) {
  let active;

  function stop() {
    if (!active) return;
    active = undefined;
    cancel();
  }

  function allow(leaseId) {
    if (active?.id === leaseId) return;
    stop();
    if (leaseId) active = { id: leaseId, heard: new Set(), queue: Promise.resolve() };
  }

  function deliver(messages) {
    if (!active) return;
    const lease = active;
    for (const message of messages) {
      if (message.role !== 'operator' || message.relayLeaseId !== lease.id || lease.heard.has(message.id)) continue;
      lease.heard.add(message.id);
      lease.queue = lease.queue.then(async () => {
        if (active === lease) await speak(message);
      }).catch(() => {
        if (active === lease) unavailable();
      });
    }
  }

  return { allow, deliver, stop };
}

export function createOperatorPlayer(audio) {
  let playing;
  let voicePriority = false;

  function startPlayback(output) {
    if (voicePriority || playing !== output) return;
    const attempt = ++output.attempt;
    void audio.play().catch((error) => {
      if (playing === output && attempt === output.attempt) output.fail(error);
    });
  }

  function setVoicePriority(speaking) {
    if (voicePriority === speaking) return;
    voicePriority = speaking;
    if (!playing?.url) return;
    if (speaking) {
      playing.attempt += 1;
      audio.pause();
    } else {
      startPlayback(playing);
    }
  }

  function cancel() {
    const output = playing;
    if (!output) return;
    playing = undefined;
    output.controller.abort();
    audio.pause();
    audio.removeAttribute('src');
    if (output.url) URL.revokeObjectURL(output.url);
  }

  async function play(access, voiceToken, id, acquireOutput) {
    cancel();
    const output = { controller: new AbortController(), attempt: 0 };
    playing = output;
    const signal = output.controller.signal;
    let releaseOutput;
    try {
      const response = await fetch('/api/sessions/' + access.id + '/operator-audio', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + access.token, 'X-Voice-Token': voiceToken, 'X-Message-Id': id },
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) throw new Error('Operator audio was unavailable.');
      const blob = await response.blob();
      if (signal.aborted) return;
      releaseOutput = await acquireOutput(AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
      if (signal.aborted) return;
      output.url = URL.createObjectURL(blob);
      audio.src = output.url;
      const completion = new Promise((resolve, reject) => {
        output.fail = reject;
        audio.addEventListener('ended', resolve, { once: true, signal });
        audio.addEventListener('error', () => reject(new Error('Operator audio could not play.')), { once: true, signal });
        signal.addEventListener('abort', resolve, { once: true });
      });
      startPlayback(output);
      await completion;
    } finally {
      if (playing === output) cancel();
      releaseOutput?.();
    }
  }

  return { play, cancel, setVoicePriority };
}

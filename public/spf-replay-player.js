const timeLabel = value => {
  const seconds = Math.floor(value || 0);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

export function createSpfReplayPlayer({ element, transcript, load }) {
  const player = element('replay-player');
  const audio = element('replay-audio');
  const waveform = element('replay-waveform');
  const control = element('replay-seek');
  const play = element('replay-play');
  const follow = element('replay-follow');
  const status = element('replay-status');
  const messages = element('messages');
  let summary;
  let awaitingTiming = false;
  let opening;
  let url;
  let animation;
  let following = true;
  let sessionId;
  let ready = false;
  let startingPlayback;
  let pendingSeek;
  const position = () => pendingSeek ?? audio.currentTime;

  const duration = () => Number.isFinite(audio.duration) ? audio.duration : (summary?.durationMs ?? 0) / 1000;

  function currentExcerpt(seconds, reveal = false) {
    if (!ready || (audio.ended && !reveal)) return;
    // Match the integer millisecond timestamps even when a seek lands a fraction below them.
    const timeMs = Math.round(seconds * 1000);
    const intervals = summary?.intervals ?? [];
    const active = intervals.findLast(interval => interval.startMs <= timeMs && timeMs < interval.endMs);
    return active ?? intervals.findLast(interval => interval.startMs <= timeMs) ?? (reveal ? intervals[0] : undefined);
  }

  function draw() {
    if (!summary) return;
    const { width, height } = waveform.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    const widthPx = Math.round(width * scale);
    const heightPx = Math.round(height * scale);
    if (waveform.width !== widthPx || waveform.height !== heightPx) {
      waveform.width = widthPx;
      waveform.height = heightPx;
    }
    const ctx = waveform.getContext('2d');
    if (!ctx || !width || !height) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const style = getComputedStyle(waveform);
    const accent = style.getPropertyValue('--replay-accent').trim();
    const inset = Number.parseFloat(style.getPropertyValue('--replay-seek-inset'));
    const seconds = duration();
    const progress = seconds > 0 ? Math.min(1, position() / seconds) : 0;
    const x = inset + progress * (width - 2 * inset);
    const spacing = width / summary.waveform.length;
    const midline = height * 0.54;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.min(2.4, Math.max(1, spacing * 0.28));
    for (const [index, sample] of summary.waveform.entries()) {
      const position = spacing * (index + 0.5);
      const bar = Math.max(0.5, sample / 255 * height * 0.18);
      ctx.strokeStyle = position <= x ? accent : '#b7c8eb';
      ctx.beginPath();
      ctx.moveTo(position, midline - bar);
      ctx.lineTo(position, midline + bar);
      ctx.stroke();
    }
    const markerTop = height * 0.15;
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.min(2.5, height * 0.07);
    ctx.beginPath();
    ctx.moveTo(x, markerTop);
    ctx.lineTo(x, height * 0.74);
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x, markerTop, Math.min(inset, height * 0.13), 0, Math.PI * 2);
    ctx.fill();
  }

  function sync(reveal = false) {
    const time = position();
    const seconds = duration();
    const playing = !audio.paused && !audio.ended;
    play.dataset.playing = String(playing);
    play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    control.max = seconds;
    control.value = time;
    control.setAttribute('aria-valuetext', timeLabel(time) + ' of ' + timeLabel(seconds));
    element('replay-elapsed').textContent = timeLabel(time);
    element('replay-duration').textContent = timeLabel(seconds);
    transcript.setPlayback(currentExcerpt(time, reveal)?.eventId, reveal || following && playing, reveal);
    draw();
  }

  function tick() {
    sync();
    animation = !audio.paused && !audio.ended ? requestAnimationFrame(tick) : undefined;
  }

  function seek(seconds, reveal = false) {
    if (!ready || !Number.isFinite(seconds)) return;
    const target = Math.max(0, Math.min(seconds, duration()));
    pendingSeek = audio.seeking && target !== audio.currentTime ? target : undefined;
    if (!audio.seeking && target !== audio.currentTime) audio.currentTime = target;
    sync(reveal);
  }

  function inspect() {
    if (!ready || !following) return;
    following = false;
    follow.hidden = false;
  }

  function setReady(value) {
    ready = value;
    if (!ready) {
      startingPlayback = undefined;
      pendingSeek = undefined;
    }
    for (const input of [control, play, element('replay-back'), element('replay-next')]) input.disabled = !ready;
  }

  function showRecordingStatus() {
    const partial = summary?.missingApplicationAudio === true;
    status.textContent = partial ? 'Some Atlas guidance was not recorded.' : '';
    status.hidden = !partial;
  }

  function reset() {
    opening?.abort();
    opening = undefined;
    if (url) {
      audio.pause();
      audio.removeAttribute('src');
      URL.revokeObjectURL(url);
      url = undefined;
      audio.load();
    }
    summary = undefined;
    awaitingTiming = false;
    sessionId = undefined;
    following = true;
    follow.hidden = true;
    status.textContent = '';
    status.hidden = true;
    player.hidden = true;
    setReady(false);
    sync();
  }

  function render(data, local) {
    if (sessionId && sessionId !== data.id) reset();
    sessionId = data.id;
    const recording = local?.id === sessionId ? local : undefined;
    if (summary) {
      // Server timing can arrive mid-playback. Keep the current audio source and playhead.
      if (awaitingTiming && data.replay) {
        awaitingTiming = false;
        summary = data.replay;
        if (!player.hidden) showRecordingStatus();
      }
      sync();
      return;
    }
    if (!data.replay && !recording?.wav) {
      setReady(false);
      status.textContent = recording ? 'Preparing call recording…' : 'Call recording unavailable.';
      status.hidden = data.state !== 'review';
      return;
    }
    summary = data.replay ?? recording.summary;
    awaitingTiming = !data.replay;
    showRecordingStatus();
    player.hidden = false;
    setReady(false);
    sync();
    const controller = opening = new AbortController();
    const source = recording?.wav ? Promise.resolve(recording.wav) : load(controller.signal);
    void source.then(blob => {
      if (opening !== controller) return;
      url = URL.createObjectURL(blob);
      audio.src = url;
    }).catch(() => {
      if (opening !== controller) return;
      player.hidden = true;
      status.textContent = 'Call recording could not be loaded.';
      status.hidden = false;
    });
  }

  for (const event of ['input', 'click']) control.addEventListener(event, () => seek(Number(control.value), true));
  element('replay-back').addEventListener('click', () => seek(position() - 5, true));
  element('replay-next').addEventListener('click', () => seek(position() + 5, true));
  play.addEventListener('click', () => {
    if (!ready) return;
    if (!audio.paused) {
      startingPlayback = undefined;
      audio.pause();
      return;
    }
    following = true;
    follow.hidden = true;
    const attempt = startingPlayback = audio.play();
    void attempt.then(() => {
      if (startingPlayback !== attempt) return;
      startingPlayback = undefined;
      showRecordingStatus();
    }, () => {
      if (startingPlayback !== attempt) return;
      startingPlayback = undefined;
      status.textContent = 'Call recording could not be played.';
      status.hidden = false;
    });
  });
  audio.addEventListener('loadedmetadata', () => {
    setReady(Boolean(url));
    sync();
  });
  audio.addEventListener('error', () => {
    if (!url) return;
    setReady(false);
    player.hidden = true;
    follow.hidden = true;
    status.textContent = 'Call recording could not be played.';
    status.hidden = false;
  });
  for (const name of ['play', 'pause', 'seeking', 'seeked', 'timeupdate', 'ended']) {
    audio.addEventListener(name, () => {
      if (name === 'seeked' && pendingSeek !== undefined && !audio.seeking) seek(pendingSeek);
      if (animation !== undefined) cancelAnimationFrame(animation);
      tick();
    });
  }
  const resize = new ResizeObserver(draw);
  resize.observe(waveform);
  for (const name of ['wheel', 'touchmove']) messages.addEventListener(name, inspect, { passive: true });
  messages.addEventListener('pointerdown', event => { if (event.target === messages) inspect(); });
  messages.addEventListener('keydown', event => {
    if (['ArrowDown', 'ArrowUp', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)) inspect();
  });
  follow.addEventListener('click', () => {
    following = true;
    follow.hidden = true;
    transcript.setPlayback(currentExcerpt(position())?.eventId, true);
  });

  function inspectEvidence() {
    if (!audio.paused || startingPlayback) {
      startingPlayback = undefined;
      audio.pause();
    }
    inspect();
  }

  return { render, reset, inspectEvidence, seek: timeMs => seek(timeMs / 1000) };
}

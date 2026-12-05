import { createVoiceLevelMeter } from './voice-level.js';

const OUTPUT_SAMPLE_RATE = 24000;
const JITTER_LEAD_SEC = 0.025;
const MAX_WS_BUFFERED_BYTES = 256 * 1024;
const LOCAL_BARGE_IN_RMS_THRESHOLD = 0.06;
const LOCAL_BARGE_IN_CONSECUTIVE_FRAMES = 3;
const ECHO_BLANKING_MS = 300;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64) {
  const binary = atob(base64);
  const byteLength = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer, bytes.byteOffset, byteLength / 2);
}

export function createVoiceClient({
  onStatusChange = () => {},
  onError = () => {},
  onTranscript = () => {},
  onEnded = () => {},
  onMicRms = () => {},
  onVoiceCue = null,
} = {}) {
  let ws = null;
  let captureCtx = null;
  let playbackCtx = null;
  let mediaStream = null;
  let sourceNode = null;
  let workletNode = null;
  let silentGain = null;
  let voiceLevelMeter = null;

  let status = 'idle';
  let isReady = false;
  let muted = false;
  let micAvailable = false;
  let ending = false;

  const activeSources = new Set();
  let nextPlayTime = 0;
  let playbackEpoch = 0;
  let playbackStartedAt = 0;
  let highRmsStreak = 0;

  function setStatus(next) {
    if (status === next) return;
    status = next;
    onStatusChange(next);
  }

  function flushPlayback() {
    playbackEpoch += 1;
    for (const src of activeSources) {
      try {
        src.onended = null;
        src.stop(0);
      } catch {
        // Ignore already-stopped audio nodes.
      }
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
    activeSources.clear();
    nextPlayTime = 0;
    highRmsStreak = 0;
    voiceLevelMeter?.setAssistantSpeaking(false);
    if (status === 'speaking' && isReady) {
      setStatus('listening');
    }
  }

  function schedulePcm24k(base64Data) {
    if (!playbackCtx || playbackCtx.state === 'closed') return;
    if (playbackCtx.state === 'suspended') {
      void playbackCtx.resume().catch(() => {});
    }

    const int16 = base64ToInt16Array(base64Data);
    if (int16.length === 0) return;

    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i += 1) {
      float32[i] = int16[i] / 32768;
    }

    const audioBuffer = playbackCtx.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE);
    audioBuffer.copyToChannel(float32, 0);

    const epoch = playbackEpoch;
    const now = playbackCtx.currentTime;
    if (nextPlayTime < now) {
      nextPlayTime = now + JITTER_LEAD_SEC;
    }

    const src = playbackCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(playbackCtx.destination);
    if (activeSources.size === 0) {
      playbackStartedAt = performance.now();
    }
    activeSources.add(src);
    voiceLevelMeter?.setAssistantSpeaking(true);
    setStatus('speaking');

    src.onended = () => {
      activeSources.delete(src);
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      if (activeSources.size === 0) {
        voiceLevelMeter?.setAssistantSpeaking(false);
      }
      if (epoch === playbackEpoch && activeSources.size === 0 && isReady && status === 'speaking') {
        setStatus('listening');
      }
    };

    try {
      src.start(nextPlayTime);
      nextPlayTime += audioBuffer.duration;
    } catch {
      activeSources.delete(src);
      try {
        src.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
  }

  function stopCaptureHardware() {
    if (voiceLevelMeter) {
      try {
        voiceLevelMeter.close();
      } catch {
        // Ignore meter close errors.
      }
      voiceLevelMeter = null;
    }

    if (workletNode) {
      try {
        workletNode.port.onmessage = null;
        workletNode.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
      workletNode = null;
    }

    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
      sourceNode = null;
    }

    if (silentGain) {
      try {
        silentGain.disconnect();
      } catch {
        // Ignore cleanup errors.
      }
      silentGain = null;
    }

    if (mediaStream) {
      for (const track of mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore stop errors.
        }
      }
      mediaStream = null;
    }

    if (captureCtx) {
      const ctx = captureCtx;
      captureCtx = null;
      void ctx.close().catch(() => {});
    }

    micAvailable = false;
  }

  function stopAudioHardware() {
    flushPlayback();
    stopCaptureHardware();

    if (playbackCtx) {
      const ctx = playbackCtx;
      playbackCtx = null;
      void ctx.close().catch(() => {});
    }
  }

  async function initMicrophone(currentWs) {
    if (!navigator.mediaDevices?.getUserMedia) {
      micAvailable = false;
      onError('Microphone capture is unavailable in this browser. Listen-only and text-turn mode is active.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (ws !== currentWs) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      mediaStream = stream;
      voiceLevelMeter = createVoiceLevelMeter({
        onCue(cue) {
          if (muted || ws !== currentWs) return;
          if (typeof onVoiceCue === 'function') {
            onVoiceCue(cue);
          } else if (currentWs.readyState === WebSocket.OPEN) {
            currentWs.send(
              JSON.stringify({
                type: 'voice_cue',
                voiceCue: cue.voiceCue,
                voiceLevelDropDb: cue.voiceLevelDropDb,
                messageId: cue.messageId ?? null,
              }),
            );
          }
        },
      });
      voiceLevelMeter.attach(mediaStream);
      if (muted) {
        voiceLevelMeter.setMuted(true);
      }

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      captureCtx = new AudioCtx();
      if (captureCtx.state === 'suspended') {
        await captureCtx.resume();
      }

      if (!captureCtx.audioWorklet) {
        throw new Error('AudioWorklet is not supported in this browser.');
      }

      await captureCtx.audioWorklet.addModule('/audio-capture-worklet.js');
      if (ws !== currentWs) {
        stopCaptureHardware();
        return;
      }

      sourceNode = captureCtx.createMediaStreamSource(mediaStream);
      workletNode = new AudioWorkletNode(captureCtx, 'atlas-pcm-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });
      silentGain = captureCtx.createGain();
      silentGain.gain.value = 0;

      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      silentGain.connect(captureCtx.destination);

      if (muted) {
        workletNode.port.postMessage({ type: 'mute', muted: true });
        for (const track of mediaStream.getAudioTracks()) track.enabled = false;
      }

      workletNode.port.onmessage = (event) => {
        if (ws !== currentWs || !isReady || muted) return;
        const { pcm, rms } = event.data || {};
        if (typeof rms === 'number') {
          onMicRms(rms);
          // Optional local speech onset barge-in detector with 300ms echo blanking window.
          if (activeSources.size > 0 && performance.now() - playbackStartedAt > ECHO_BLANKING_MS) {
            if (rms >= LOCAL_BARGE_IN_RMS_THRESHOLD) {
              highRmsStreak += 1;
              if (highRmsStreak >= LOCAL_BARGE_IN_CONSECUTIVE_FRAMES) {
                flushPlayback();
                if (currentWs.readyState === WebSocket.OPEN) {
                  currentWs.send(JSON.stringify({ type: 'barge_in' }));
                }
              }
            } else {
              highRmsStreak = 0;
            }
          } else {
            highRmsStreak = 0;
          }
        }

        if (!(pcm instanceof ArrayBuffer) || currentWs.readyState !== WebSocket.OPEN) return;
        if (currentWs.bufferedAmount > MAX_WS_BUFFERED_BYTES) return;
        currentWs.send(
          JSON.stringify({
            type: 'audio',
            mimeType: 'audio/pcm;rate=16000',
            data: arrayBufferToBase64(pcm),
            rms,
          }),
        );
      };

      micAvailable = true;
    } catch {
      stopCaptureHardware();
      onError('Microphone unavailable — connected in listen-only mode (text injection still works).');
    }
  }

  async function start({ sessionId, callerToken }) {
    disconnect();
    ending = false;
    isReady = false;
    muted = false;
    onError('');
    setStatus('connecting');

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      playbackCtx = new AudioCtx();
      if (playbackCtx.state === 'suspended') {
        void playbackCtx.resume().catch(() => {});
      }
    }

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${location.host}/api/sessions/${sessionId}/voice-ws?token=${encodeURIComponent(callerToken)}`;
    const socket = new WebSocket(wsUrl);
    ws = socket;

    socket.addEventListener('open', () => {
      if (ws !== socket) return;
      void initMicrophone(socket);
    });

    socket.addEventListener('message', async (event) => {
      if (ws !== socket) return;
      let raw = event.data;
      if (raw instanceof Blob) {
        raw = await raw.text();
      } else if (raw instanceof ArrayBuffer) {
        raw = new TextDecoder().decode(raw);
      }
      if (typeof raw !== 'string') return;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        isReady = true;
        setStatus('listening');
        return;
      }

      if (msg.type === 'audio' && typeof msg.data === 'string') {
        schedulePcm24k(msg.data);
        return;
      }

      if (msg.type === 'interrupted') {
        flushPlayback();
        return;
      }

      if (msg.type === 'transcript') {
        if (msg.role === 'caller' && msg.final && !muted && voiceLevelMeter) {
          voiceLevelMeter.completeTurn({
            transcript: msg.text,
            messageId: msg.messageId ?? null,
          });
        }
        onTranscript(msg);
        return;
      }

      if (msg.type === 'ended') {
        ending = true;
        stopAudioHardware();
        isReady = false;
        setStatus('idle');
        onEnded(msg);
        return;
      }

      if (msg.type === 'error') {
        onError(msg.message || 'Voice call error.');
      }
    });

    socket.addEventListener('error', () => {
      if (ws !== socket || ending) return;
      onError('Could not connect to the voice service.');
    });

    socket.addEventListener('close', (event) => {
      if (ws !== socket) return;
      ws = null;
      isReady = false;
      stopAudioHardware();
      if (!ending && event.code !== 1000 && event.code !== 1001) {
        onError(event.reason || 'Voice connection closed unexpectedly.');
      }
      setStatus('idle');
    });
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    voiceLevelMeter?.setMuted(muted);
    if (workletNode) {
      try {
        workletNode.port.postMessage({ type: 'mute', muted });
      } catch {
        // Ignore postMessage failure if closing.
      }
    }
    if (mediaStream) {
      for (const track of mediaStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'mute', muted }));
    }
  }

  function sendTextTurn(text) {
    if (!ws || ws.readyState !== WebSocket.OPEN || !text) return false;
    ws.send(JSON.stringify({ type: 'text', text }));
    return true;
  }

  function end() {
    ending = true;
    const socket = ws;
    ws = null;
    isReady = false;
    stopAudioHardware();
    if (socket) {
      try {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'end' }));
        }
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(1000, 'caller_hangup');
        }
      } catch {
        // Ignore close errors.
      }
    }
    setStatus('idle');
  }

  function disconnect() {
    ending = true;
    const socket = ws;
    ws = null;
    isReady = false;
    stopAudioHardware();
    if (socket) {
      try {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(1000, 'client_disconnect');
        }
      } catch {
        // Ignore close errors.
      }
    }
    setStatus('idle');
  }

  function sendVoiceCue(cue) {
    if (!ws || ws.readyState !== WebSocket.OPEN || !cue) return false;
    ws.send(
      JSON.stringify({
        type: 'voice_cue',
        voiceCue: cue.voiceCue,
        voiceLevelDropDb: cue.voiceLevelDropDb,
        messageId: cue.messageId ?? null,
      }),
    );
    return true;
  }

  return {
    start,
    setMuted,
    sendTextTurn,
    sendVoiceCue,
    end,
    disconnect,
    flushPlayback,
    getStatus: () => status,
    isMuted: () => muted,
    isMicAvailable: () => micAvailable,
  };
}

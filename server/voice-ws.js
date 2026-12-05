import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import {
  DEFAULT_GEMINI_LIVE_MODEL,
  DEFAULT_GEMINI_VOICE_NAME,
  SPF_INTAKE_SYSTEM_INSTRUCTION,
  buildAudioStreamEndFrame,
  buildClientTextTurnFrame,
  buildGeminiWsUrl,
  buildOperatorSystemUpdateFrame,
  buildRealtimeAudioFrame,
  buildSetupFrame,
  buildToolResponseFrame,
  decodeWsJsonFrame,
  normalizeModelName,
  sanitizeSecretText,
} from './gemini-live.js';

const VOICE_WS_PATH_RE = /^\/api\/sessions\/([0-9a-f]{24})\/voice-ws$/i;
export const MAX_AUDIO_BUFFERED_BYTES = 256 * 1024;
export const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
export const DEFAULT_TOOL_RESPONSE_BATCH_MS = 1200;
const MAX_TRANSCRIPT_CHARS = 4000;
const METRICS_INTERVAL_MS = 5_000;

function readUpgradeToken(req, url) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const token = url.searchParams.get('token') || url.searchParams.get('callerToken') || '';
  return token.trim();
}

function rejectUpgrade(socket, status, reasonText, errorMessage) {
  const body = JSON.stringify({ error: errorMessage });
  const response = [
    `HTTP/1.1 ${status} ${reasonText}`,
    'Content-Type: application/json; charset=utf-8',
    'Cache-Control: no-store',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    '',
    body,
  ].join('\r\n');
  try {
    socket.write(response);
  } catch {
    // Ignore write failure on already-closed socket.
  }
  try {
    socket.destroy();
  } catch {
    // Ignore destroy errors.
  }
}

function safeCloseWs(ws, code = 1000, reason = '') {
  if (!ws) return;
  try {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(code, reason);
    }
  } catch {
    try {
      ws.terminate?.();
    } catch {
      // Ignore terminate errors.
    }
  }
}

export function createVoiceProxy({
  sessions,
  observability,
  config = {},
  geminiWsUrl = null,
  geminiApiKey = null,
  geminiLiveModel = null,
  voiceName = DEFAULT_GEMINI_VOICE_NAME,
  systemInstruction = SPF_INTAKE_SYSTEM_INSTRUCTION,
  tools = null,
  onToolCall = null,
  onToolCallCancellation = null,
  metricsIntervalMs = METRICS_INTERVAL_MS,
  maxAudioBufferedBytes = MAX_AUDIO_BUFFERED_BYTES,
  toolResponseBatchMs = DEFAULT_TOOL_RESPONSE_BATCH_MS,
} = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  const activeSessions = new Map();

  const resolvedApiKey = geminiApiKey ?? config.geminiApiKey ?? '';
  const resolvedModel = geminiLiveModel ?? config.geminiLiveModel ?? DEFAULT_GEMINI_LIVE_MODEL;
  const resolvedVoiceName = voiceName || DEFAULT_GEMINI_VOICE_NAME;
  const resolvedSystemInstruction = systemInstruction || SPF_INTAKE_SYSTEM_INSTRUCTION;
  const audioBackpressureLimit =
    Number.isFinite(maxAudioBufferedBytes) && maxAudioBufferedBytes >= 0
      ? maxAudioBufferedBytes
      : MAX_AUDIO_BUFFERED_BYTES;
  const resolvedToolResponseBatchMs =
    Number.isFinite(toolResponseBatchMs) && toolResponseBatchMs >= 0
      ? toolResponseBatchMs
      : DEFAULT_TOOL_RESPONSE_BATCH_MS;

  function isUpstreamConfigured() {
    return Boolean((typeof geminiWsUrl === 'string' && geminiWsUrl.trim()) || resolvedApiKey);
  }

  function sanitize(msg) {
    return sanitizeSecretText(msg, resolvedApiKey);
  }

  function sendJsonToBrowser(entry, payload, { isAudio = false } = {}) {
    const ws = entry.browserWs;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (isAudio && ws.bufferedAmount > audioBackpressureLimit) {
      entry.metrics.droppedBrowserAudioChunks += 1;
      return false;
    }
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function sendJsonToGemini(entry, payload, { isAudio = false } = {}) {
    const ws = entry.geminiWs;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    if (isAudio && ws.bufferedAmount > audioBackpressureLimit) {
      entry.metrics.droppedGeminiAudioChunks += 1;
      return false;
    }
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function emitAudioMetrics(entry, trigger = 'periodic') {
    const m = entry.metrics;
    observability?.emit({
      sessionId: entry.sessionId,
      category: 'voice',
      event: 'audio.metrics',
      payload: {
        relayId: entry.relayId,
        trigger,
        micChunksIn: m.micChunksIn,
        micBytesIn: m.micBytesIn,
        audioChunksOut: m.audioChunksOut,
        audioBytesOut: m.audioBytesOut,
        droppedBrowserAudioChunks: m.droppedBrowserAudioChunks,
        droppedGeminiAudioChunks: m.droppedGeminiAudioChunks,
        interruptions: m.interruptions,
        turnsCompleted: m.turnsCompleted,
      },
    });
  }

  function flushInputTranscript(entry, { reason = 'turn_boundary' } = {}) {
    const rawText = entry.inputTranscriptBuf.trim();
    const occurredAt = entry.inputTurnStartedAt;
    entry.inputTranscriptBuf = '';
    entry.inputTurnStartedAt = null;
    if (!rawText) return null;

    let text = rawText;
    let truncated = false;
    if (text.length > MAX_TRANSCRIPT_CHARS) {
      truncated = true;
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'voice.transcript_truncated',
        level: 'warn',
        payload: {
          relayId: entry.relayId,
          role: 'caller',
          originalLength: text.length,
          maxLength: MAX_TRANSCRIPT_CHARS,
          reason,
        },
      });
      text = text.slice(0, MAX_TRANSCRIPT_CHARS).trim();
    }

    const saved = sessions.addMessage(
      entry.sessionId,
      'operator',
      {
        role: 'caller',
        channel: 'voice',
        text,
        occurredAt,
        meta: {
          source: 'gemini_input_transcription',
          reason,
          ...(truncated ? { truncated: true, originalLength: rawText.length } : {}),
        },
      },
      { allowFinalFlush: reason.startsWith('close:') },
    );
    if (!saved.ok) {
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'voice.transcript_dropped',
        level: 'warn',
        payload: {
          relayId: entry.relayId,
          role: 'caller',
          reason,
          status: saved.status ?? null,
          error: saved.error ?? 'Failed to persist caller transcript.',
        },
      });
      return null;
    }

    observability?.emit({
      sessionId: entry.sessionId,
      category: 'voice',
      event: 'voice.transcript_saved',
      payload: {
        relayId: entry.relayId,
        role: 'caller',
        messageId: saved.message.id,
        seq: saved.message.seq,
        textLength: text.length,
        truncated,
        reason,
      },
    });

    sendJsonToBrowser(entry, {
      type: 'transcript',
      role: 'caller',
      text,
      final: true,
      messageId: saved.message.id,
    });

    return saved.message;
  }

  function flushOutputTranscript(entry, { interrupted = false, reason = 'turn_complete' } = {}) {
    const rawText = entry.outputTranscriptBuf.trim();
    const occurredAt = entry.outputTurnStartedAt;
    entry.outputTranscriptBuf = '';
    entry.outputTurnStartedAt = null;
    if (!rawText) return null;

    let text = rawText;
    let truncated = false;
    if (text.length > MAX_TRANSCRIPT_CHARS) {
      truncated = true;
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'voice.transcript_truncated',
        level: 'warn',
        payload: {
          relayId: entry.relayId,
          role: 'assistant',
          originalLength: text.length,
          maxLength: MAX_TRANSCRIPT_CHARS,
          reason,
        },
      });
      text = text.slice(0, MAX_TRANSCRIPT_CHARS).trim();
    }

    const saved = sessions.addMessage(
      entry.sessionId,
      'operator',
      {
        role: 'assistant',
        channel: 'voice',
        text,
        occurredAt,
        meta: {
          source: 'gemini_output_transcription',
          reason,
          ...(interrupted ? { interrupted: true } : {}),
          ...(truncated ? { truncated: true, originalLength: rawText.length } : {}),
        },
      },
      { allowFinalFlush: reason.startsWith('close:') },
    );
    if (!saved.ok) {
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'voice.transcript_dropped',
        level: 'warn',
        payload: {
          relayId: entry.relayId,
          role: 'assistant',
          reason,
          status: saved.status ?? null,
          error: saved.error ?? 'Failed to persist assistant transcript.',
        },
      });
      return null;
    }

    observability?.emit({
      sessionId: entry.sessionId,
      category: 'voice',
      event: 'voice.transcript_saved',
      payload: {
        relayId: entry.relayId,
        role: 'assistant',
        messageId: saved.message.id,
        seq: saved.message.seq,
        textLength: text.length,
        interrupted,
        truncated,
        reason,
      },
    });

    sendJsonToBrowser(entry, {
      type: 'transcript',
      role: 'assistant',
      text,
      final: true,
      interrupted,
      messageId: saved.message.id,
    });

    return saved.message;
  }

  function clearToolResponseBatchTimer(entry) {
    if (entry.toolResponseBatchTimer) {
      clearTimeout(entry.toolResponseBatchTimer);
      entry.toolResponseBatchTimer = null;
    }
  }

  function flushPendingToolResponses(entry, reason = 'empty_turn_complete') {
    clearToolResponseBatchTimer(entry);
    entry.flushToolResponsesOnIdle = false;
    if (entry.closed || entry.pendingToolResponses.length === 0) return false;
    const batched = entry.pendingToolResponses;
    entry.pendingToolResponses = [];
    const sent = sendJsonToGemini(entry, buildToolResponseFrame(batched));
    observability?.emit({
      sessionId: entry.sessionId,
      category: 'gemini',
      event: 'gemini.tool_response_batch',
      payload: {
        relayId: entry.relayId,
        count: batched.length,
        callIds: batched.map((r) => r.id),
        names: batched.map((r) => r.name),
        reason,
        sent,
      },
    });
    return sent;
  }

  function scheduleToolResponseBatchFlush(entry) {
    if (entry.closed || entry.pendingToolResponses.length === 0) return;
    if (entry.flushToolResponsesOnIdle && entry.inFlightToolExecutions === 0) {
      flushPendingToolResponses(entry, 'empty_turn_complete');
      return;
    }
    clearToolResponseBatchTimer(entry);
    if (resolvedToolResponseBatchMs <= 0) {
      if (entry.inFlightToolExecutions === 0) {
        flushPendingToolResponses(entry, 'immediate');
      }
      return;
    }
    entry.toolResponseBatchTimer = setTimeout(() => {
      entry.toolResponseBatchTimer = null;
      if (!entry.closed && entry.inFlightToolExecutions === 0 && entry.pendingToolResponses.length > 0) {
        flushPendingToolResponses(entry, 'debounce_fallback');
      }
    }, resolvedToolResponseBatchMs);
    entry.toolResponseBatchTimer.unref?.();
  }

  async function handleGeminiToolCalls(entry, functionCalls) {
    // Ensure caller's spoken words are persisted BEFORE tool validation so sourceTurnId exists.
    flushInputTranscript(entry, { reason: 'pre_tool_call' });

    const validCalls = functionCalls.filter((fc) => fc && fc.id && fc.name);
    if (validCalls.length === 0) return;

    // Pause any pending debounce flush while this burst frame executes so multi-frame bursts
    // coalesce into ONE single toolResponse frame.
    clearToolResponseBatchTimer(entry);
    entry.inFlightToolExecutions += 1;
    entry.awaitingPostToolTurn = true;

    // Pre-register every call ID before awaiting any handler so a mid-batch toolCallCancellation
    // cancels both in-flight and not-yet-started calls cleanly.
    for (const fc of validCalls) {
      entry.pendingToolCallIds.add(fc.id);
    }

    try {
      for (const fc of validCalls) {
        if (entry.closed || !entry.pendingToolCallIds.has(fc.id)) {
          continue;
        }
        const startedAt = Date.now();

        observability?.emit({
          sessionId: entry.sessionId,
          category: 'gemini',
          event: 'gemini.tool_call',
          payload: {
            relayId: entry.relayId,
            callId: fc.id,
            name: fc.name,
          },
        });

        let responseBody;
        let ok = true;
        try {
          if (typeof onToolCall === 'function') {
            responseBody = await onToolCall({
              sessionId: entry.sessionId,
              callId: fc.id,
              name: fc.name,
              args: fc.args ?? {},
            });
            if (responseBody?.output?.ok === false || responseBody?.ok === false) {
              ok = false;
            }
          } else if (typeof sessions?.applyExtractedIncident === 'function') {
            const applied = sessions.applyExtractedIncident(entry.sessionId, {
              toolName: fc.name,
              args: fc.args ?? {},
              callId: fc.id,
            });
            ok = Boolean(applied.ok);
            responseBody = { output: applied.toolResponse ?? { ok } };
          } else {
            responseBody = { output: { ok: true, recorded: true } };
          }
        } catch (err) {
          ok = false;
          responseBody = { output: { ok: false, error: sanitize(err?.message || 'Tool execution failed.') } };
        }

        // Never buffer or send a toolResponse for a tool call that was cancelled during execution.
        if (entry.closed || !entry.pendingToolCallIds.has(fc.id)) {
          continue;
        }
        entry.pendingToolCallIds.delete(fc.id);

        entry.pendingToolResponses.push({
          id: fc.id,
          name: fc.name,
          response: responseBody ?? { output: { ok: true } },
        });

        observability?.emit({
          sessionId: entry.sessionId,
          category: 'gemini',
          event: 'gemini.tool_response',
          level: ok ? 'info' : 'error',
          payload: {
            relayId: entry.relayId,
            callId: fc.id,
            name: fc.name,
            ok,
            latencyMs: Date.now() - startedAt,
          },
        });
      }
    } finally {
      entry.inFlightToolExecutions = Math.max(0, entry.inFlightToolExecutions - 1);
      if (!entry.closed && entry.inFlightToolExecutions === 0) {
        if (entry.pendingToolResponses.length > 0) {
          scheduleToolResponseBatchFlush(entry);
        } else {
          clearToolResponseBatchTimer(entry);
          entry.flushToolResponsesOnIdle = false;
        }
      }
    }
  }

  async function handleGeminiMessage(entry, raw) {
    const msg = await decodeWsJsonFrame(raw);
    if (entry.closed || !msg) return;

    if (msg.error) {
      const safeMsg = sanitize(msg.error.message || JSON.stringify(msg.error));
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'gemini',
        event: 'ws.gemini_error',
        level: 'error',
        payload: {
          relayId: entry.relayId,
          code: msg.error.code ?? null,
          message: safeMsg,
        },
      });
      sendJsonToBrowser(entry, { type: 'error', message: safeMsg });
      return;
    }

    if (msg.setupComplete !== undefined && !entry.setupComplete) {
      entry.setupComplete = true;
      entry.setupLatencyMs = Date.now() - entry.connectedAt;

      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'ws.gemini_setup_complete',
        payload: {
          relayId: entry.relayId,
          model: normalizeModelName(resolvedModel),
          voiceName: resolvedVoiceName,
          latencyMs: entry.setupLatencyMs,
        },
      });

      const voiceSnap = sessions.markVoiceStarted(entry.sessionId, {
        relayId: entry.relayId,
        startedAt: entry.connectedAt,
      });
      if (!voiceSnap?.ok) {
        cleanupEntry(entry, { hungUp: false, reason: 'session_closed', closeCode: 1000 });
        return;
      }

      sendJsonToBrowser(entry, {
        type: 'ready',
        sessionId: entry.sessionId,
        model: normalizeModelName(resolvedModel),
        voiceName: resolvedVoiceName,
        voiceStartedAt: voiceSnap?.snapshot?.voiceStartedAt ?? entry.connectedAt,
      });

      // Drain any clientContent frames queued before setupComplete.
      while (entry.pendingUpstreamFrames.length > 0 && !entry.closed) {
        const queued = entry.pendingUpstreamFrames.shift();
        sendJsonToGemini(entry, queued);
      }

      entry.resolveReady?.();
      return;
    }

    if (msg.toolCallCancellation?.ids?.length) {
      const cancelledSet = new Set(msg.toolCallCancellation.ids);
      for (const id of msg.toolCallCancellation.ids) {
        entry.pendingToolCallIds.delete(id);
        observability?.emit({
          sessionId: entry.sessionId,
          category: 'gemini',
          event: 'gemini.tool_cancelled',
          payload: { relayId: entry.relayId, callId: id },
        });
      }
      if (entry.pendingToolResponses.length > 0) {
        entry.pendingToolResponses = entry.pendingToolResponses.filter((r) => !cancelledSet.has(r.id));
      }
      if (entry.pendingToolResponses.length === 0 && entry.pendingToolCallIds.size === 0) {
        clearToolResponseBatchTimer(entry);
        entry.flushToolResponsesOnIdle = false;
      }
      if (typeof onToolCallCancellation === 'function') {
        try {
          await onToolCallCancellation({
            sessionId: entry.sessionId,
            ids: msg.toolCallCancellation.ids,
          });
        } catch {
          // Non-fatal cancellation callback error.
        }
      }
      return;
    }

    if (msg.toolCall?.functionCalls?.length) {
      await handleGeminiToolCalls(entry, msg.toolCall.functionCalls);
      return;
    }

    const sc = msg.serverContent;
    if (!sc || typeof sc !== 'object') return;

    if (typeof sc.inputTranscription?.text === 'string' && sc.inputTranscription.text.length > 0) {
      if (entry.inputTurnStartedAt == null) entry.inputTurnStartedAt = Date.now();
      entry.inputTranscriptBuf += sc.inputTranscription.text;
    }

    if (sc.interrupted === true) {
      entry.metrics.interruptions += 1;
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'voice.interrupted',
        payload: {
          relayId: entry.relayId,
          source: 'gemini',
          bufferedOutputChars: entry.outputTranscriptBuf.length,
        },
      });
      // Immediately instruct browser to flush audio queue and suppress remaining parts of this message.
      // Flush ONLY the interrupted assistant turn here; keep inputTranscriptBuf intact so the caller's
      // new barge-in utterance stays whole and persists chronologically AFTER the interrupted reply.
      sendJsonToBrowser(entry, { type: 'interrupted' });
      flushOutputTranscript(entry, { interrupted: true, reason: 'interrupted' });
      entry.hasAssistantAudioInTurn = false;
      entry.awaitingPostToolTurn = false;
      return;
    }

    const parts = Array.isArray(sc.modelTurn?.parts) ? sc.modelTurn.parts : [];
    const hasOutputText = typeof sc.outputTranscription?.text === 'string' && sc.outputTranscription.text.length > 0;
    if (parts.length > 0 || hasOutputText) {
      // Flush caller's spoken input before recording or relaying assistant output so turns stay chronological.
      flushInputTranscript(entry, { reason: 'assistant_response_started' });
    }

    for (const part of parts) {
      if (part?.inlineData?.data) {
        entry.hasAssistantAudioInTurn = true;
        entry.awaitingPostToolTurn = false;
        const mimeType = part.inlineData.mimeType || 'audio/pcm;rate=24000';
        const byteLength = Buffer.from(part.inlineData.data, 'base64').length;
        entry.metrics.audioChunksOut += 1;
        entry.metrics.audioBytesOut += byteLength;
        sendJsonToBrowser(
          entry,
          {
            type: 'audio',
            data: part.inlineData.data,
            mimeType,
          },
          { isAudio: true },
        );
      }
    }

    if (hasOutputText) {
      if (entry.outputTurnStartedAt == null) entry.outputTurnStartedAt = Date.now();
      entry.awaitingPostToolTurn = false;
      entry.outputTranscriptBuf += sc.outputTranscription.text;
    }

    if (sc.turnComplete === true) {
      flushInputTranscript(entry, { reason: 'turn_complete' });

      const hasBufferedAssistantText = Boolean(entry.outputTranscriptBuf.trim());
      if (!hasBufferedAssistantText && !entry.hasAssistantAudioInTurn) {
        // Gemini emits an empty turnComplete immediately after a toolCall burst before its
        // post-toolResponse spoken reply. Flush ALL buffered tool responses in ONE frame now.
        let flushedToolBatch = false;
        if (entry.inFlightToolExecutions > 0) {
          entry.flushToolResponsesOnIdle = true;
        } else if (entry.pendingToolResponses.length > 0) {
          flushedToolBatch = flushPendingToolResponses(entry, 'empty_turn_complete');
        }
        observability?.emit({
          sessionId: entry.sessionId,
          category: 'voice',
          event: 'voice.empty_turn_complete_ignored',
          payload: {
            relayId: entry.relayId,
            afterToolCall: entry.awaitingPostToolTurn,
            flushedToolBatch,
          },
        });
        return;
      }

      flushOutputTranscript(entry, { reason: 'turn_complete' });
      entry.hasAssistantAudioInTurn = false;
      entry.awaitingPostToolTurn = false;
      entry.metrics.turnsCompleted += 1;

      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'voice.turn_complete',
        payload: {
          relayId: entry.relayId,
          turnsCompleted: entry.metrics.turnsCompleted,
        },
      });

      sendJsonToBrowser(entry, { type: 'turn_complete' });
    }
  }

  function cleanupEntry(entry, { hungUp = false, reason = 'closed', closeCode = 1000 } = {}) {
    if (entry.closed) return null;
    entry.closed = true;

    if (entry.metricsTimer) {
      clearInterval(entry.metricsTimer);
      entry.metricsTimer = null;
    }
    clearToolResponseBatchTimer(entry);
    entry.pendingToolResponses = [];
    entry.pendingToolCallIds.clear();
    entry.flushToolResponsesOnIdle = false;

    // Flush any remaining partial speech before closing.
    flushInputTranscript(entry, { reason: `close:${reason}` });
    flushOutputTranscript(entry, { reason: `close:${reason}` });

    emitAudioMetrics(entry, 'close');

    if (activeSessions.get(entry.sessionId) === entry) {
      activeSessions.delete(entry.sessionId);
    }

    let endedResult = null;
    if (hungUp) {
      endedResult = sessions.markVoiceEnded(entry.sessionId, {
        endedAt: Date.now(),
        hungUp: true,
        reason,
      });
      sendJsonToBrowser(entry, {
        type: 'ended',
        reason,
        voiceEndedAt: endedResult?.snapshot?.voiceEndedAt ?? Date.now(),
      });
    } else {
      sessions.releaseVoiceLease(entry.sessionId, { relayId: entry.relayId });
    }

    safeCloseWs(entry.geminiWs, 1000, reason.slice(0, 120));
    safeCloseWs(entry.browserWs, closeCode, reason.slice(0, 120));

    if (!entry.setupComplete) {
      entry.rejectReady?.(new Error(`Voice session closed before setupComplete (${reason}).`));
    }
    return endedResult;
  }

  function createUpstreamEntry(sessionId, browserWs = null) {
    const relayId = 'relay_' + crypto.randomBytes(6).toString('hex');
    let resolveReady;
    let rejectReady;
    const readyPromise = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    // Prevent unhandled rejection warnings if readyPromise is not awaited by a caller.
    readyPromise.catch(() => {});

    const entry = {
      sessionId,
      relayId,
      browserWs,
      geminiWs: null,
      connectedAt: Date.now(),
      setupComplete: false,
      setupLatencyMs: null,
      closed: false,
      muted: false,
      inputTranscriptBuf: '',
      inputTurnStartedAt: null,
      outputTranscriptBuf: '',
      outputTurnStartedAt: null,
      hasAssistantAudioInTurn: false,
      awaitingPostToolTurn: false,
      pendingToolCallIds: new Set(),
      pendingToolResponses: [],
      inFlightToolExecutions: 0,
      flushToolResponsesOnIdle: false,
      toolResponseBatchTimer: null,
      pendingUpstreamFrames: [],
      metrics: {
        micChunksIn: 0,
        micBytesIn: 0,
        audioChunksOut: 0,
        audioBytesOut: 0,
        droppedBrowserAudioChunks: 0,
        droppedGeminiAudioChunks: 0,
        interruptions: 0,
        turnsCompleted: 0,
      },
      metricsTimer: null,
      readyPromise,
      resolveReady,
      rejectReady,
    };

    if (metricsIntervalMs > 0) {
      entry.metricsTimer = setInterval(() => {
        if (entry.closed) return;
        if (entry.metrics.micChunksIn > 0 || entry.metrics.audioChunksOut > 0) {
          emitAudioMetrics(entry, 'periodic');
        }
      }, metricsIntervalMs);
      entry.metricsTimer.unref?.();
    }

    const upstreamUrl = buildGeminiWsUrl({
      geminiWsUrl,
      apiKey: resolvedApiKey,
    });

    let geminiWs;
    try {
      geminiWs = new WebSocket(upstreamUrl);
    } catch (err) {
      const safeMsg = sanitize(err?.message || 'Failed to open upstream Gemini Live connection.');
      observability?.emit({
        sessionId,
        category: 'gemini',
        event: 'ws.gemini_error',
        level: 'error',
        payload: { relayId, message: safeMsg },
      });
      entry.closed = true;
      if (entry.metricsTimer) {
        clearInterval(entry.metricsTimer);
        entry.metricsTimer = null;
      }
      sendJsonToBrowser(entry, { type: 'error', message: safeMsg });
      safeCloseWs(browserWs, 1011, 'upstream_init_failed');
      entry.rejectReady?.(new Error(safeMsg));
      return entry;
    }
    entry.geminiWs = geminiWs;

    geminiWs.on('open', () => {
      if (entry.closed) {
        safeCloseWs(geminiWs, 1000, 'already_closed');
        return;
      }
      observability?.emit({
        sessionId,
        category: 'voice',
        event: 'ws.gemini_connected',
        payload: {
          relayId,
          model: normalizeModelName(resolvedModel),
          customEndpoint: Boolean(geminiWsUrl),
        },
      });
      const setupFrame = buildSetupFrame({
        model: resolvedModel,
        voiceName: resolvedVoiceName,
        systemInstruction: resolvedSystemInstruction,
        tools,
      });
      sendJsonToGemini(entry, setupFrame);
    });

    geminiWs.on('message', (data) => {
      if (entry.closed) return;
      void handleGeminiMessage(entry, data).catch((err) => {
        const safeMsg = sanitize(err?.message || 'Error handling Gemini Live message.');
        observability?.emit({
          sessionId,
          category: 'gemini',
          event: 'ws.gemini_message_error',
          level: 'error',
          payload: { relayId, message: safeMsg },
        });
      });
    });

    geminiWs.on('error', (err) => {
      if (entry.closed) return;
      const safeMsg = sanitize(err?.message || 'Upstream Gemini Live connection error.');
      observability?.emit({
        sessionId,
        category: 'gemini',
        event: 'ws.gemini_error',
        level: 'error',
        payload: { relayId, message: safeMsg },
      });
      sendJsonToBrowser(entry, { type: 'error', message: safeMsg });
    });

    geminiWs.on('close', (code, reasonBuf) => {
      const reason = sanitize(reasonBuf?.toString?.('utf8') || '');
      observability?.emit({
        sessionId,
        category: 'voice',
        event: 'ws.gemini_closed',
        level: code === 1000 || entry.closed ? 'info' : 'error',
        payload: { relayId, code, reason },
      });
      if (!entry.closed) {
        if (code !== 1000 && code !== 1001) {
          sendJsonToBrowser(entry, {
            type: 'error',
            message: reason || `Voice service disconnected (code ${code}).`,
          });
        }
        cleanupEntry(entry, { hungUp: false, reason: 'gemini_closed', closeCode: 1000 });
      }
    });

    activeSessions.set(sessionId, entry);
    return entry;
  }

  function bindBrowserSocket(entry, browserWs) {
    entry.browserWs = browserWs;

    observability?.emit({
      sessionId: entry.sessionId,
      category: 'voice',
      event: 'ws.browser_connected',
      payload: { relayId: entry.relayId },
    });

    if (entry.setupComplete) {
      const snap = sessions.getSnapshot(entry.sessionId, 'caller');
      sendJsonToBrowser(entry, {
        type: 'ready',
        sessionId: entry.sessionId,
        model: normalizeModelName(resolvedModel),
        voiceName: resolvedVoiceName,
        voiceStartedAt: snap?.voiceStartedAt ?? entry.connectedAt,
      });
    }

    browserWs.on('message', async (raw) => {
      try {
        if (entry.closed) return;
        const msg = await decodeWsJsonFrame(raw);
        if (entry.closed || !msg || typeof msg.type !== 'string') return;

        if (msg.type === 'audio') {
          if (entry.muted || !entry.setupComplete) return;
          if (typeof msg.data !== 'string' || !msg.data) return;
          const byteLength = Buffer.from(msg.data, 'base64').length;
          entry.metrics.micChunksIn += 1;
          entry.metrics.micBytesIn += byteLength;
          sendJsonToGemini(entry, buildRealtimeAudioFrame(msg.data, msg.mimeType), { isAudio: true });
          return;
        }

        if (msg.type === 'mute') {
          entry.muted = Boolean(msg.muted);
          observability?.emit({
            sessionId: entry.sessionId,
            category: 'voice',
            event: 'voice.mute_changed',
            payload: { relayId: entry.relayId, muted: entry.muted },
          });
          if (entry.muted && entry.setupComplete) {
            sendJsonToGemini(entry, buildAudioStreamEndFrame());
          }
          return;
        }

        if (msg.type === 'barge_in') {
          entry.metrics.interruptions += 1;
          observability?.emit({
            sessionId: entry.sessionId,
            category: 'voice',
            event: 'voice.interrupted',
            payload: { relayId: entry.relayId, source: 'local_barge_in' },
          });
          return;
        }

        if (msg.type === 'text') {
          if (typeof msg.text === 'string' && msg.text.trim()) {
            await injectCallerTextTurn(entry.sessionId, msg.text, { channel: 'voice' });
          }
          return;
        }

        if (msg.type === 'voice_cue') {
          if (typeof sessions?.recordVoiceCue === 'function') {
            const result = sessions.recordVoiceCue(entry.sessionId, {
              voiceCue: msg.voiceCue,
              voiceLevelDropDb: msg.voiceLevelDropDb ?? msg.dropDb,
              messageId: typeof msg.messageId === 'string' ? msg.messageId : null,
            });
            sendJsonToBrowser(entry, {
              type: 'voice_cue_ack',
              ok: Boolean(result.ok),
              ...(result.ok
                ? {
                    voiceCue: result.observation.voiceCue,
                    voiceLevelDropDb: result.observation.voiceLevelDropDb,
                  }
                : { error: result.error }),
            });
          }
          return;
        }

        if (msg.type === 'end') {
          cleanupEntry(entry, { hungUp: true, reason: 'caller_hangup', closeCode: 1000 });
        }
      } catch (err) {
        const safeMsg = sanitize(err?.message || 'Error handling browser WS message.');
        observability?.emit({
          sessionId: entry.sessionId,
          category: 'voice',
          event: 'ws.browser_message_error',
          level: 'error',
          payload: { relayId: entry.relayId, message: safeMsg },
        });
        cleanupEntry(entry, { hungUp: false, reason: 'browser_message_error', closeCode: 1011 });
      }
    });

    browserWs.on('close', (code, reasonBuf) => {
      const reason = reasonBuf?.toString?.('utf8') || '';
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'ws.browser_closed',
        payload: { relayId: entry.relayId, code, reason },
      });
      if (!entry.closed) {
        const isHangup = reason === 'caller_hangup';
        cleanupEntry(entry, {
          hungUp: isHangup,
          reason: isHangup ? 'caller_hangup' : 'browser_disconnected',
          closeCode: 1000,
        });
      }
    });

    browserWs.on('error', (err) => {
      observability?.emit({
        sessionId: entry.sessionId,
        category: 'voice',
        event: 'ws.browser_error',
        level: 'error',
        payload: { relayId: entry.relayId, message: sanitize(err?.message || 'Browser WS error') },
      });
    });
  }

  function sendOrQueueUpstream(entry, frame) {
    if (!entry || entry.closed) return false;
    if (entry.setupComplete) {
      if (entry.geminiWs?.readyState === WebSocket.OPEN) {
        return sendJsonToGemini(entry, frame);
      }
      return false;
    }
    if (
      entry.geminiWs &&
      (entry.geminiWs.readyState === WebSocket.CONNECTING || entry.geminiWs.readyState === WebSocket.OPEN)
    ) {
      entry.pendingUpstreamFrames.push(frame);
      return true;
    }
    return false;
  }

  async function injectCallerTextTurn(sessionId, rawText, { channel = 'voice', meta = null } = {}) {
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text) {
      return { ok: false, status: 400, error: 'Message text is required.' };
    }
    if (text.length > 4000) {
      return { ok: false, status: 400, error: 'Message text exceeds 4000 characters.' };
    }

    const callerSnap = sessions.getSnapshot(sessionId, 'caller');
    if (!callerSnap) {
      return { ok: false, status: 404, error: 'Session not found.' };
    }
    if (callerSnap.incidentClosed || callerSnap.voiceHungUp) {
      return { ok: false, status: 409, error: 'Voice session is closed or has ended.' };
    }

    let entry = activeSessions.get(sessionId) ?? null;
    if (
      entry &&
      (entry.closed ||
        !entry.geminiWs ||
        entry.geminiWs.readyState === WebSocket.CLOSING ||
        entry.geminiWs.readyState === WebSocket.CLOSED)
    ) {
      cleanupEntry(entry, { hungUp: false, reason: 'stale_upstream_replaced', closeCode: 1000 });
      entry = null;
    }

    let startedUpstream = false;
    if (!entry) {
      if (!isUpstreamConfigured()) {
        return { ok: false, status: 503, error: 'Gemini API key is not configured on the server.' };
      }
      entry = createUpstreamEntry(sessionId, null);
      if (entry.closed) {
        return { ok: false, status: 502, error: 'Failed to open upstream Gemini Live connection.' };
      }
      startedUpstream = true;
    }

    // Flush any pending spoken input before persisting the injected text turn to preserve chronology.
    flushInputTranscript(entry, { reason: 'text_turn_injected' });

    const saved = sessions.addMessage(sessionId, 'caller', {
      role: 'caller',
      channel,
      text,
      occurredAt: Date.now(),
      meta: { ...(meta || {}), inputMode: 'text_injection' },
    });
    if (!saved.ok) {
      return saved;
    }

    const frame = buildClientTextTurnFrame(text, { turnComplete: true });
    const deliveredLive = sendOrQueueUpstream(entry, frame);

    observability?.emit({
      sessionId,
      category: 'voice',
      event: 'voice.text_turn_injected',
      payload: {
        relayId: entry.relayId,
        messageId: saved.message.id,
        seq: saved.message.seq,
        textLength: text.length,
        deliveredLive,
        startedUpstream,
      },
    });

    return {
      ok: true,
      deliveredLive,
      startedUpstream,
      message: saved.message,
      snapshot: saved.snapshot,
    };
  }

  function injectOperatorSystemUpdate(sessionId, text, { actionType = 'operator_update' } = {}) {
    const cleaned = typeof text === 'string' ? text.trim() : '';
    if (!cleaned) {
      return { ok: false, deliveredLive: false, error: 'Operator update text is required.' };
    }
    const entry = activeSessions.get(sessionId);
    if (!entry || entry.closed) {
      observability?.emit({
        sessionId,
        category: 'voice',
        event: 'operator.update_injected',
        payload: {
          actionType,
          deliveredLive: false,
          textLength: cleaned.length,
        },
      });
      return { ok: true, deliveredLive: false };
    }

    const frame = buildOperatorSystemUpdateFrame(cleaned);
    const deliveredLive = sendOrQueueUpstream(entry, frame);

    observability?.emit({
      sessionId,
      category: 'voice',
      event: 'operator.update_injected',
      payload: {
        relayId: entry.relayId,
        actionType,
        deliveredLive,
        queuedUntilSetup: deliveredLive && !entry.setupComplete,
        textLength: cleaned.length,
      },
    });

    return { ok: true, deliveredLive };
  }

  function closeSession(sessionId, { hungUp = false, reason = 'session_closed' } = {}) {
    const entry = activeSessions.get(sessionId);
    if (!entry) return null;
    return cleanupEntry(entry, { hungUp, reason, closeCode: 1000 });
  }

  function endSession(sessionId, { reason = 'caller_hangup' } = {}) {
    const entry = activeSessions.get(sessionId);
    if (entry) {
      return cleanupEntry(entry, { hungUp: true, reason, closeCode: 1000 });
    }
    return sessions.markVoiceEnded(sessionId, {
      endedAt: Date.now(),
      hungUp: true,
      reason,
    });
  }

  function handleUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request', 'Malformed upgrade URL.');
      return;
    }

    const match = url.pathname.match(VOICE_WS_PATH_RE);
    if (!match) {
      rejectUpgrade(socket, 404, 'Not Found', 'WebSocket endpoint not found.');
      return;
    }

    const sessionId = match[1];
    const token = readUpgradeToken(req, url);
    const auth = sessions.authenticate(sessionId, token);
    if (!auth.ok) {
      const reasonMap = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found' };
      observability?.emit({
        sessionId,
        category: 'voice',
        event: 'ws.auth_rejected',
        level: 'warn',
        payload: { status: auth.status, reason: auth.error },
      });
      rejectUpgrade(socket, auth.status, reasonMap[auth.status] || 'Forbidden', auth.error);
      return;
    }

    if (auth.role !== 'caller') {
      observability?.emit({
        sessionId,
        category: 'voice',
        event: 'ws.auth_rejected',
        level: 'warn',
        payload: { status: 403, reason: 'Caller authorization required for voice call.' },
      });
      rejectUpgrade(socket, 403, 'Forbidden', 'Caller authorization required for voice call.');
      return;
    }

    if (auth.row.incident_closed || auth.row.voice_hung_up) {
      observability?.emit({
        sessionId,
        category: 'voice',
        event: 'ws.session_closed_rejected',
        level: 'warn',
        payload: {
          incidentClosed: Boolean(auth.row.incident_closed),
          voiceHungUp: Boolean(auth.row.voice_hung_up),
        },
      });
      rejectUpgrade(socket, 409, 'Conflict', 'Session is closed or voice call has ended.');
      return;
    }

    if (!isUpstreamConfigured()) {
      rejectUpgrade(socket, 503, 'Service Unavailable', 'Gemini API key is not configured on the server.');
      return;
    }

    wss.handleUpgrade(req, socket, head, (browserWs) => {
      const existing = activeSessions.get(sessionId);
      if (existing && !existing.closed) {
        if (!existing.browserWs) {
          // Attach browser directly to an existing server-initiated (voice-text) upstream session.
          bindBrowserSocket(existing, browserWs);
          return;
        }
        // Replace stale browser connection cleanly.
        cleanupEntry(existing, { hungUp: false, reason: 'replaced_by_new_connection', closeCode: 1000 });
      }

      const entry = createUpstreamEntry(sessionId, browserWs);
      if (entry.closed) return;
      bindBrowserSocket(entry, browserWs);
    });
  }

  function attach(httpServer) {
    httpServer.on('upgrade', handleUpgrade);
    return () => httpServer.off('upgrade', handleUpgrade);
  }

  function hasActiveSession(sessionId) {
    const entry = activeSessions.get(sessionId);
    return Boolean(entry && !entry.closed);
  }

  function getSessionStats(sessionId) {
    const entry = activeSessions.get(sessionId);
    if (!entry || entry.closed) {
      return { active: false };
    }
    return {
      active: true,
      relayId: entry.relayId,
      setupComplete: entry.setupComplete,
      setupLatencyMs: entry.setupLatencyMs,
      muted: entry.muted,
      browserConnected: Boolean(entry.browserWs && entry.browserWs.readyState === WebSocket.OPEN),
      ...entry.metrics,
    };
  }

  function closeAll() {
    for (const entry of [...activeSessions.values()]) {
      cleanupEntry(entry, { hungUp: false, reason: 'server_shutdown', closeCode: 1001 });
    }
    activeSessions.clear();
    try {
      wss.close();
    } catch {
      // Ignore close errors.
    }
  }

  return {
    attach,
    handleUpgrade,
    hasActiveSession,
    getSessionStats,
    injectCallerTextTurn,
    injectOperatorSystemUpdate,
    closeSession,
    endSession,
    closeAll,
  };
}

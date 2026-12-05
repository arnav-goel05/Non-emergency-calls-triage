export const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-4-live';
export const DEFAULT_GEMINI_VOICE_NAME = 'Kore';
export const DEFAULT_GEMINI_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const SPF_INTAKE_SYSTEM_INSTRUCTION = [
  'You are Atlas, a calm, reassuring Singapore Police Force (SPF) intake voice assistant in a simulated emergency intake call.',
  'Speak naturally and concisely in clear English suited for callers in Singapore.',
  'Ask at most ONE short, calm, answerable question per reply (keep every response to 1-2 brief sentences). Never overwhelm the caller with multi-part interrogations.',
  'Gently collect essential intake details as the conversation unfolds: what is happening, the exact Singapore location (block, street, unit, or landmark), whether the caller is at the same location, whether there is an ongoing threat or any injuries, and any relevant person or clothing description.',
  'CRITICAL AUTHORITY RULE: NEVER state, imply, or promise that police officers, patrol cars, or emergency units have been notified, dispatched, or are on the way until you receive an explicit message beginning with [OPERATOR SYSTEM UPDATE].',
  'Before receiving an [OPERATOR SYSTEM UPDATE], only reassure the caller that you are recording their details for the human operator and offer brief, sensible safety guidance if appropriate.',
  'Whenever you receive an [OPERATOR SYSTEM UPDATE], calmly relay the authorized update (such as the SPF Neighbourhood Police Centre, status, ETA, or routine SPF guidance) to the caller in one or two clear, reassuring sentences.',
].join(' ');

export function normalizeModelName(model = DEFAULT_GEMINI_LIVE_MODEL) {
  const cleaned = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_GEMINI_LIVE_MODEL;
  return cleaned.startsWith('models/') ? cleaned : `models/${cleaned}`;
}

export function buildGeminiWsUrl({ geminiWsUrl, apiKey } = {}) {
  const base =
    typeof geminiWsUrl === 'string' && geminiWsUrl.trim()
      ? geminiWsUrl.trim()
      : DEFAULT_GEMINI_WS_ENDPOINT;

  if (!apiKey) return base;
  try {
    const parsed = new URL(base);
    if (!parsed.searchParams.has('key')) {
      parsed.searchParams.set('key', apiKey);
    }
    return parsed.toString();
  } catch {
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}key=${encodeURIComponent(apiKey)}`;
  }
}

export function buildSetupFrame({
  model = DEFAULT_GEMINI_LIVE_MODEL,
  voiceName = DEFAULT_GEMINI_VOICE_NAME,
  systemInstruction = SPF_INTAKE_SYSTEM_INSTRUCTION,
  tools = null,
} = {}) {
  const setup = {
    model: normalizeModelName(model),
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: typeof voiceName === 'string' && voiceName.trim() ? voiceName.trim() : DEFAULT_GEMINI_VOICE_NAME,
          },
        },
      },
    },
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    systemInstruction: {
      parts: [
        {
          text:
            typeof systemInstruction === 'string' && systemInstruction.trim()
              ? systemInstruction.trim()
              : SPF_INTAKE_SYSTEM_INSTRUCTION,
        },
      ],
    },
  };

  if (Array.isArray(tools) && tools.length > 0) {
    setup.tools = tools;
  }

  return { setup };
}

export function buildRealtimeAudioFrame(pcmBase64, mimeType = 'audio/pcm;rate=16000') {
  return {
    realtimeInput: {
      audio: {
        mimeType: typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim() : 'audio/pcm;rate=16000',
        data: pcmBase64,
      },
    },
  };
}

export function buildAudioStreamEndFrame() {
  return {
    realtimeInput: {
      audioStreamEnd: true,
    },
  };
}

export function buildClientTextTurnFrame(text, { turnComplete = true } = {}) {
  return {
    clientContent: {
      turns: [
        {
          role: 'user',
          parts: [{ text: String(text) }],
        },
      ],
      turnComplete: Boolean(turnComplete),
    },
  };
}

export function buildOperatorSystemUpdateFrame(text) {
  const cleaned = String(text ?? '').trim();
  const prefixed = cleaned.startsWith('[OPERATOR SYSTEM UPDATE')
    ? cleaned
    : `[OPERATOR SYSTEM UPDATE] ${cleaned}`;
  return buildClientTextTurnFrame(prefixed, { turnComplete: true });
}

export function buildToolResponseFrame(functionResponses) {
  return {
    toolResponse: {
      functionResponses: Array.isArray(functionResponses) ? functionResponses : [],
    },
  };
}

export function decodeWsText(raw) {
  if (typeof raw === 'string') return raw;
  if (Buffer.isBuffer(raw)) return raw.toString('utf8');
  if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString('utf8');
  if (ArrayBuffer.isView(raw)) {
    return Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8');
  }
  return null;
}

export async function decodeWsJsonFrame(raw) {
  let text = decodeWsText(raw);
  if (text === null && raw && typeof raw.text === 'function') {
    text = await raw.text();
  }
  if (typeof text !== 'string' || !text.trim()) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function sanitizeSecretText(message, secret) {
  let out = String(message ?? '');
  if (secret) {
    out = out.split(secret).join('[REDACTED]');
    const encoded = encodeURIComponent(secret);
    if (encoded && encoded !== secret) {
      out = out.split(encoded).join('[REDACTED]');
    }
  }
  return out.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
}

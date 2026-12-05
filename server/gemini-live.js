import { EXTRACTION_TOOL_DECLARATIONS, EXTRACTION_TOOLS } from './extraction.js';

export const DEFAULT_GEMINI_LIVE_MODEL = 'gemini-4-live';
export const DEFAULT_GEMINI_VOICE_NAME = 'Kore';
export const DEFAULT_GEMINI_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export const DEFAULT_AUTOMATIC_ACTIVITY_DETECTION = Object.freeze({
  disabled: false,
  startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
  endOfSpeechSensitivity: 'END_SENSITIVITY_LOW',
  prefixPaddingMs: 120,
  silenceDurationMs: 700,
});

export const SPF_INTAKE_SYSTEM_INSTRUCTION = [
  'You are Atlas, a calm, reassuring Singapore Police Force (SPF) intake voice assistant in a simulated emergency intake call.',
  'Speak naturally and concisely in clear English suited for callers in Singapore.',
  'Ask at most ONE short, calm, answerable question per reply (keep every response to 1-2 brief sentences). Never overwhelm the caller with multi-part interrogations.',
  'Gently collect essential intake details as the conversation unfolds: what is happening, the exact Singapore location (block, street, unit, or landmark), whether the caller is at the same location, whether there is an ongoing threat or any injuries, and any relevant person or clothing description.',
  'STRUCTURED EXTRACTION TOOLS: Call the structured tools immediately whenever the caller states relevant information, then give ONE brief calm spoken reply:',
  '- Call update_incident_facts whenever the caller reports or updates what is happening, incidentLocation (MUST contain any block number, street/road name, postal code, or named building such as "Block 412 Bedok North Ave 2" or "100 Beach Road" — keep strictly separate from callerLocation when a third-party witness is calling from elsewhere), initialArea (broad area like "Bedok" or "Bishan"), unitOrLandmark (strictly sub-building unit/floor/lobby ONLY such as "Lift Lobby A" or "#05-120"), locationUncertain (true whenever unsure), ongoingThreat, injuries, suspectOnScene, weaponMentioned, or scam details (scamBank, scamTransferTiming, scamAmount).',
  '- Call record_person_description whenever the caller describes clothing (headwear, outerwear, top, bottom, footwear) for either the other person (subject: "other") or themselves (subject: "caller"). Pass ALL clothing items for that person in ONE single call using the items array rather than separate calls per garment.',
  '- Call record_caller_feeling ONLY when the caller explicitly states in words how they feel (with their short verbatim quote) — NEVER infer feelings from voice tone alone.',
  '- Call propose_police_action once you have clear SPF triage context (urgent-dispatch for immediate physical danger, priority-patrol for property crime/witness patrol response, or routine-guidance for non-emergency police matters such as suspected scams with no physical danger).',
  'CRITICAL AUTHORITY RULE: You do NOT dispatch police and you are NOT connected to patrol officers. NEVER state, imply, or promise that police officers, patrol cars, or emergency units have been notified, dispatched, are en route, are on the way, or that you are passing details to officers until you receive an explicit message beginning with [OPERATOR SYSTEM UPDATE]. Calling propose_police_action ONLY logs a recommendation for the human operator to review (dispatched: false).',
  'Before receiving an [OPERATOR SYSTEM UPDATE], say ONLY that you are logging/recording their details for the human operator to review, and offer brief, calm safety guidance plus at most one short question.',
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

function normalizeToolsConfig(tools) {
  if (tools === false) return null;
  if (tools === null || tools === undefined) {
    return EXTRACTION_TOOLS;
  }
  if (!Array.isArray(tools) || tools.length === 0) return null;
  const first = tools[0];
  if (first && typeof first === 'object' && typeof first.name === 'string' && !first.functionDeclarations) {
    return [{ functionDeclarations: tools }];
  }
  return tools;
}

export function buildSetupFrame({
  model = DEFAULT_GEMINI_LIVE_MODEL,
  voiceName = DEFAULT_GEMINI_VOICE_NAME,
  systemInstruction = SPF_INTAKE_SYSTEM_INSTRUCTION,
  tools = EXTRACTION_TOOL_DECLARATIONS,
  automaticActivityDetection = DEFAULT_AUTOMATIC_ACTIVITY_DETECTION,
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

  if (automaticActivityDetection && typeof automaticActivityDetection === 'object') {
    setup.realtimeInputConfig = {
      automaticActivityDetection: { ...automaticActivityDetection },
    };
  }

  const normalizedTools = normalizeToolsConfig(tools);
  if (normalizedTools && normalizedTools.length > 0) {
    setup.tools = normalizedTools;
  }

  return { setup };
}

export const buildSetupMessage = buildSetupFrame;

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

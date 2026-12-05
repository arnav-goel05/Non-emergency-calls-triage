import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

function loadEnvLocal() {
  const envPath = resolve(process.cwd(), '.env.local');
  if (!existsSync(envPath)) return;
  for (const rawLine of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvLocal();
const apiKey = process.env.GEMINI_API_KEY;
const model = process.env.GEMINI_LIVE_MODEL || 'gemini-4-live';
const targetModel = model.startsWith('models/') ? model : `models/${model}`;

if (!apiKey) {
  console.error('Missing GEMINI_API_KEY');
  process.exit(1);
}

const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;

const tools = [
  {
    functionDeclarations: [
      {
        name: 'update_incident_facts',
        description: 'Record or update caller-reported incident details for the Singapore Police Force operator dashboard.',
        parameters: {
          type: 'OBJECT',
          properties: {
            incidentSummary: { type: 'STRING', description: 'Short label of what is happening' },
            incidentLocation: { type: 'STRING', description: 'Reported incident address, block, or landmark in Singapore' },
            ongoingThreat: { type: 'STRING', enum: ['yes', 'no', 'unknown'] },
            injuries: { type: 'STRING', description: 'Reported injuries or "none reported"' },
          },
        },
      },
      {
        name: 'record_person_description',
        description: 'Record clothing or appearance reported by the caller for either the suspect/other person or the caller.',
        parameters: {
          type: 'OBJECT',
          properties: {
            subject: { type: 'STRING', enum: ['other', 'caller'] },
            items: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  slot: { type: 'STRING', enum: ['headwear', 'outerwear', 'top', 'bottom', 'footwear'] },
                  color: { type: 'STRING' },
                  label: { type: 'STRING' },
                },
                required: ['slot', 'label'],
              },
            },
          },
          required: ['subject', 'items'],
        },
      },
      {
        name: 'record_caller_feeling',
        description: 'Record a feeling explicitly stated by the caller along with their quote.',
        parameters: {
          type: 'OBJECT',
          properties: {
            feeling: { type: 'STRING', enum: ['calm', 'unsure', 'worried', 'overwhelmed'] },
            quote: { type: 'STRING' },
          },
          required: ['feeling', 'quote'],
        },
      },
    ],
  },
];

const ws = new WebSocket(wsUrl);
let stage = 'setup';
let audioBytes = 0;
let audioMime = null;
let transcriptChunks = [];
let toolCallsReceived = [];
let startTime = Date.now();

const timeout = setTimeout(() => {
  console.error(`Timed out in stage "${stage}". Tool calls: ${toolCallsReceived.length}, audioBytes: ${audioBytes}`);
  ws.close();
  process.exit(1);
}, 30_000);

function send(payload) {
  ws.send(JSON.stringify(payload));
}

ws.addEventListener('open', () => {
  send({
    setup: {
      model: targetModel,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' },
          },
        },
      },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      systemInstruction: {
        parts: [
          {
            text: 'You are Atlas, a calm Singapore Police Force intake voice assistant in a simulation. Whenever the caller reports incident facts, location, clothing, or stated feelings, call the matching tools immediately, then speak one brief, calm English follow-up question. Never claim dispatch until the operator authorizes it.',
          },
        ],
      },
      tools,
    },
  });
});

ws.addEventListener('message', async (event) => {
  const raw = typeof event.data === 'string' ? event.data : await event.data.text();
  const msg = JSON.parse(raw);

  if (msg.error) {
    clearTimeout(timeout);
    console.error('Gemini Live error:', JSON.stringify(msg.error));
    ws.close();
    process.exit(1);
  }

  if (msg.setupComplete !== undefined && stage === 'setup') {
    console.log(`[${Date.now() - startTime}ms] setupComplete OK (voice=Kore, transcription=on, tools=3)`);
    stage = 'caller-turn';
    send({
      clientContent: {
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: "Someone is banging on my flat door at Block 183 Toa Payoh Central, Lift Lobby B! He's wearing a red cap and a navy hoodie. I'm really scared he'll break in.",
              },
            ],
          },
        ],
        turnComplete: true,
      },
    });
    return;
  }

  if (msg.toolCall?.functionCalls?.length) {
    const responses = [];
    for (const fc of msg.toolCall.functionCalls) {
      toolCallsReceived.push({ name: fc.name, args: fc.args });
      console.log(`[${Date.now() - startTime}ms] toolCall: ${fc.name}(${JSON.stringify(fc.args)})`);
      responses.push({
        id: fc.id,
        name: fc.name,
        response: { output: { ok: true, recorded: true } },
      });
    }
    send({ toolResponse: { functionResponses: responses } });
    return;
  }

  const sc = msg.serverContent;
  if (sc) {
    if (sc.outputTranscription?.text) {
      transcriptChunks.push(sc.outputTranscription.text);
    }
    for (const part of sc.modelTurn?.parts || []) {
      if (part.inlineData?.data) {
        audioMime = part.inlineData.mimeType || audioMime;
        audioBytes += Buffer.from(part.inlineData.data, 'base64').length;
      }
    }
    if (sc.turnComplete) {
      const fullText = transcriptChunks.join('').trim();
      console.log(`[${Date.now() - startTime}ms] turnComplete (stage=${stage}): audio=${audioBytes}B (${audioMime || 'none'}) text="${fullText}"`);

      if (stage === 'caller-turn' && audioBytes > 0) {
        // Now test injecting an Operator-approved dispatch update!
        stage = 'operator-dispatch';
        audioBytes = 0;
        transcriptChunks = [];
        send({
          clientContent: {
            turns: [
              {
                role: 'user',
                parts: [
                  {
                    text: '[OPERATOR SYSTEM UPDATE — AUTHORIZED BY HUMAN OPERATOR]: Simulated SPF dispatch approved from Toa Payoh Neighbourhood Police Centre to Block 183 Toa Payoh Central, Lift Lobby B. Status: En route, estimated ETA 5 minutes. Calmly inform the caller of this update in one short sentence and remind them to stay safe inside.',
                  },
                ],
              },
            ],
            turnComplete: true,
          },
        });
      } else if (stage === 'operator-dispatch' && audioBytes > 0) {
        clearTimeout(timeout);
        console.log('\n=== E2E INTEGRATION CHECK PASSED ===');
        console.log(`Total tool calls captured: ${toolCallsReceived.length}`);
        ws.close(1000, 'done');
        process.exit(0);
      }
    }
  }
});

ws.addEventListener('close', (event) => {
  if (event.code !== 1000) {
    clearTimeout(timeout);
    console.error(`WebSocket closed unexpectedly: code=${event.code} reason=${event.reason}`);
    process.exit(1);
  }
});

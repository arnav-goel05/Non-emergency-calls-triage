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

const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
const configuredModel = process.env.GEMINI_LIVE_MODEL || 'gemini-4-live';

if (!apiKey) {
  console.error('Missing GEMINI_API_KEY in .env.local (or environment).');
  process.exit(1);
}

console.log(`Key detected (length ${apiKey.length}, starts with "${apiKey.slice(0, 6)}…").`);
console.log('1) Checking REST API & listing available Live/Bidi models…');

const listRes = await fetch(
  `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(apiKey)}`,
  { signal: AbortSignal.timeout(10_000) },
);

if (!listRes.ok) {
  const errText = await listRes.text().catch(() => '');
  console.error(`REST check failed (${listRes.status}): ${errText.slice(0, 300)}`);
  process.exit(1);
}

const { models = [] } = await listRes.json();
const liveModels = models
  .filter((m) =>
    (m.supportedGenerationMethods || []).includes('bidiGenerateContent') ||
    /live/i.test(m.name || '')
  )
  .map((m) => ({
    name: m.name,
    displayName: m.displayName,
    methods: m.supportedGenerationMethods,
  }));

console.log(`REST API OK (${models.length} total models visible).`);
console.log('Live / Bidi-capable models available to this key:');
if (!liveModels.length) {
  console.log('  (none matched bidiGenerateContent or "live" in name)');
} else {
  for (const m of liveModels) {
    console.log(`  - ${m.name} (${m.displayName || 'no display name'}) [${(m.methods || []).join(', ')}]`);
  }
}

const targetModel = configuredModel.startsWith('models/') ? configuredModel : `models/${configuredModel}`;
console.log(`\n2) Testing Gemini Live WebSocket handshake with ${targetModel}…`);

const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;

await new Promise((resolvePromise, rejectPromise) => {
  const ws = new WebSocket(wsUrl);
  const timer = setTimeout(() => {
    ws.close();
    rejectPromise(new Error('Timed out waiting for setupComplete from Gemini Live WebSocket.'));
  }, 12_000);

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({
      setup: {
        model: targetModel,
        generationConfig: {
          responseModalities: ['AUDIO'],
        },
      },
    }));
  });

  ws.addEventListener('message', async (event) => {
    const raw = typeof event.data === 'string'
      ? event.data
      : await event.data.text();
    const msg = JSON.parse(raw);
    if (msg.setupComplete !== undefined) {
      clearTimeout(timer);
      console.log(`WebSocket handshake SUCCESS (setupComplete received for ${targetModel})!`);
      ws.close(1000, 'check complete');
      resolvePromise();
    } else if (msg.error) {
      clearTimeout(timer);
      ws.close();
      rejectPromise(new Error(`Gemini Live error: ${JSON.stringify(msg.error)}`));
    }
  });

  ws.addEventListener('close', (event) => {
    clearTimeout(timer);
    if (event.code !== 1000) {
      rejectPromise(new Error(`WebSocket closed early (code ${event.code}): ${event.reason || 'no reason'}`));
    }
  });

  ws.addEventListener('error', () => {
    clearTimeout(timer);
    rejectPromise(new Error('WebSocket connection error.'));
  });
});

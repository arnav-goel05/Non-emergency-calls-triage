# Atlas Gemini 4 Live (Singapore SPF) — Technical Research Reference

> Actionable, verified reference for Tickets 02, 03, 04, 05, and 06.
> All SPF NPC addresses and coordinates are verified against official SPF / OneMap Singapore data; Gemini Live wire formats and Web Audio / Node.js 22 proxy patterns are verified against `BidiGenerateContent` v1beta documentation and production implementation reports.

---

## 1. Verified Singapore Police Force (SPF) NPCs & SG Geo Reference (Tickets 04 & 06)

### 1.1 Verified SPF Neighbourhood Police Centres (15 Stations)

Use these official addresses, Police Land Divisions, and WGS84 coordinates (OneMap / SLA grounded) for the station directory and nearest-NPC selection (`Haversine` straight-line distance in km):

| ID | Station Name | Police Land Division | Official Address | Lat (WGS84) | Lng (WGS84) | Primary Coverage Area |
| :--- | :--- | :--- | :--- | ---: | ---: | :--- |
| `toa-payoh-npc` | Toa Payoh NPC | Tanglin Division | 93 Toa Payoh Central, Toa Payoh Community Building, #01-02, Singapore 319194 | `1.332303` | `103.847953` | Toa Payoh Central, Lorongs 1–8, HDB Hub |
| `bishan-npc` | Bishan NPC | Tanglin Division | 20 Bishan Street 23, Singapore 579757 | `1.357802` | `103.847715` | Bishan, Junction 8, Marymount |
| `amk-south-npc` | Ang Mo Kio South NPC | Ang Mo Kio Division | 81 Ang Mo Kio Avenue 3, Singapore 569929 | `1.369912` | `103.851676` | Ang Mo Kio Central, AMK Hub, Ave 1–6 |
| `amk-north-npc` | Ang Mo Kio North NPC (Div HQ) | Ang Mo Kio Division | 51 Ang Mo Kio Avenue 9, Singapore 569784 | `1.384919` | `103.845047` | AMK North, Yio Chu Kang |
| `serangoon-npc` | Serangoon NPC | Ang Mo Kio Division | 50 Serangoon Avenue 2, #01-01 / #01-02, Singapore 556129 | `1.353500` | `103.868000` | Serangoon Central, NEX, Braddell Heights |
| `rochor-npc` | Rochor NPC | Central Division | 11 Kampong Kapor Road, Singapore 208678 | `1.307660` | `103.854270` | Bugis, Rochor, Victoria St, Little India |
| `kampong-java-npc` | Kampong Java NPC (Tanglin HQ) | Tanglin Division | 21 Kampong Java Road, Singapore 228892 | `1.312040` | `103.846480` | Novena, Newton, Bukit Timah / Kampong Java |
| `orchard-npc` | Orchard NPC | Tanglin Division | 51 Killiney Road, Singapore 239572 | `1.298990` | `103.839790` | Orchard Rd, Somerset, ION, River Valley |
| `marina-bay-npc` | Marina Bay NPC | Central Division | 70 Marina View, Singapore 018962 | `1.274810` | `103.849010` | Marina Bay, Raffles Place, CBD |
| `bukit-merah-east-npc` | Bukit Merah East NPC (Central HQ) | Central Division | 391 New Bridge Road, Police Cantonment Complex Blk A, Singapore 088762 | `1.278410` | `103.839330` | Outram, Chinatown, Cantonment, Tiong Bahru East |
| `bukit-merah-west-npc` | Bukit Merah West NPC | Clementi Division | 500 Bukit Merah View, #01-01, Singapore 159682 | `1.284200` | `103.821700` | Tiong Bahru, Redhill, Bukit Merah |
| `tampines-npc` | Tampines NPC | Bedok Division | 6 Tampines Avenue 4, Singapore 529682 | `1.346260` | `103.938710` | Tampines Central, Our Tampines Hub |
| `bedok-npc` | Bedok NPC (Bedok HQ) | Bedok Division | 30 Bedok North Road, Singapore 469676 | `1.332710` | `103.937060` | Bedok Town Centre, Bedok Mall, Bedok North |
| `clementi-npc` | Clementi NPC (Clementi HQ) | Clementi Division | 6 Lempeng Drive, Singapore 128496 | `1.321930` | `103.760110` | Clementi Central, West Coast |
| `jurong-east-npc` | Jurong East NPC | Jurong Division | 92 Boon Lay Way, Singapore 609962 | `1.340130` | `103.737230` | Jurong East, JEM/Westgate, Chinese Garden |

> **Demo sanity checks (straight-line distances):**
> - **Blk 183 Toa Payoh Central → Toa Payoh NPC:** ~0.16 km (immediate nearest; Kampong Java NPC ~2.4 km, Bishan NPC ~2.7 km, Serangoon NPC ~3.1 km).
> - **Blk 185 Toa Payoh Central → Toa Payoh NPC:** ~0.24 km (distinct pin ~130 m east-southeast of Blk 183, visibly moving the pin on post-dispatch correction).
> - **Bugis Junction (200 Victoria St) → Rochor NPC:** ~0.96 km (nearest; Kampong Java NPC ~1.7 km, Orchard NPC ~1.7 km).
> - **Tiong Bahru (Seng Poh Rd / Tiong Bahru Rd) → Bukit Merah East NPC:** ~1.0 km, **Bukit Merah West NPC:** ~1.3 km.

---

### 1.2 Verified Singapore Demo Landmarks & Curated Local Geocoding Directory

Use this curated deterministic directory *before* falling back to Nominatim so demo addresses resolve in `< 1 ms` with zero network flakiness:

| Canonical Name | Common Spoken Aliases | Lat (WGS84) | Lng (WGS84) | Granularity |
| :--- | :--- | ---: | ---: | :--- |
| **Blk 183 Toa Payoh Central** | `block 183 toa payoh`, `blk 183 toa payoh central`, `183 toa payoh central` | `1.333360` | `103.848870` | `exact` |
| **Blk 185 Toa Payoh Central** | `block 185 toa payoh`, `blk 185 toa payoh central`, `185 toa payoh central` | `1.332980` | `103.849990` | `exact` |
| **Toa Payoh Central / HDB Hub** | `toa payoh central`, `toa payoh`, `hdb hub`, `toa payoh mrt` | `1.332800` | `103.847500` | `area` |
| **Bugis Junction (200 Victoria St)** | `bugis junction`, `200 victoria street`, `victoria street`, `bugis` | `1.299110` | `103.855410` | `exact` (area if just `bugis`) |
| **ION Orchard / Orchard Road** | `ion orchard`, `orchard road`, `orchard mrt`, `orchard` | `1.303900` | `103.832000` | `area` / `exact` |
| **Tiong Bahru (Seng Poh Rd / Market)** | `tiong bahru`, `tiong bahru market`, `seng poh road`, `tiong bahru road` | `1.285180` | `103.833310` | `area` |
| **Ang Mo Kio Hub (53 AMK Ave 3)** | `amk hub`, `ang mo kio hub`, `ang mo kio central`, `53 ang mo kio ave 3` | `1.369400` | `103.849300` | `exact` (area if just `ang mo kio`) |
| **Our Tampines Hub (1 Tampines Walk)** | `our tampines hub`, `tampines hub`, `tampines central`, `1 tampines walk` | `1.353500` | `103.939680` | `exact` (area if just `tampines`) |
| **Raffles Place** | `raffles place`, `raffles place mrt`, `cbd` | `1.284200` | `103.851700` | `area` |
| **Jurong East MRT / JEM** | `jurong east`, `jurong east mrt`, `jem`, `westgate` | `1.333200` | `103.742300` | `area` |
| **Bishan Junction 8** | `bishan`, `junction 8`, `bishan junction 8`, `bishan mrt` | `1.350700` | `103.848500` | `area` |
| **Bedok Mall / Bedok Town Centre** | `bedok`, `bedok mall`, `bedok central`, `bedok mrt` | `1.323600` | `103.927300` | `area` |
| **The Clementi Mall / Clementi Central** | `clementi`, `clementi mall`, `clementi central`, `clementi mrt` | `1.315000` | `103.764400` | `area` |

- **Singapore Default Map Viewport:** Center `[1.3521, 103.8198]`, default zoom `12`, `minZoom: 11`, `maxZoom: 19`, `maxBounds: [[1.14, 103.56], [1.49, 104.08]]`.
- **Ambiguous / Unresolved Rule:** Generic terms without an SG neighbourhood/block (e.g., `"near the MRT"`, `"at the coffeeshop"`, `"void deck"`, `"by the bus stop"`) MUST return `{ status: "needs_clarification" }` with NO guessed pin.

---

### 1.3 OneMap Singapore Raster Tile URLs & SLA Attribution

Zero API keys required for public raster basemap tiles:

- **GreyLite (recommended for calm Atlas console):**
  `https://www.onemap.gov.sg/maps/tiles/GreyLite/{z}/{x}/{y}.png`
- **Grey (standard / HD):**
  `https://www.onemap.gov.sg/maps/tiles/Grey/{z}/{x}/{y}.png` (HD: `Grey_HD`)
- **Default (color / HD):**
  `https://www.onemap.gov.sg/maps/tiles/Default/{z}/{x}/{y}.png` (HD: `Default_HD`)
- **Night:**
  `https://www.onemap.gov.sg/maps/tiles/Night/{z}/{x}/{y}.png` (HD: `Night_HD`)

**Mandatory SLA Attribution (Terms of Use — do not omit):**
```html
<img src="https://www.onemap.gov.sg/web-assets/images/logo/om_logo.png" style="height:16px;width:16px;vertical-align:middle;" alt="OneMap"/>&nbsp;<a href="https://www.onemap.gov.sg/" target="_blank" rel="noopener noreferrer">OneMap</a>&nbsp;&copy;&nbsp;contributors&nbsp;&#124;&nbsp;<a href="https://www.sla.gov.sg/" target="_blank" rel="noopener noreferrer">Singapore Land Authority</a>
```
*(Leaflet setup: `minZoom: 11, maxZoom: 19, detectRetina: false` for `GreyLite` since `GreyLite` has no `_HD` suffix, or `Grey_HD`/`Default_HD` when retina is enabled.)*

---

### 1.4 Nominatim Singapore Geocoding Best Practices (Fallback)

1. **Mandatory Custom `User-Agent` Header:** Generic or library-default user agents (`fetch`, `undici`, `Mozilla/5.0`) get blocked with HTTP `403`. Always send an identifying header, e.g.:
   `User-Agent: AtlasSPFIntakeDemo/1.0 (local-demo@atlas-spf.invalid)`
2. **Singapore-Scoped Query Params:**
   ```text
   https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=sg&viewbox=103.60,1.15,104.05,1.48&bounded=1&addressdetails=1&limit=3&q=<encoded_query>
   ```
   - `countrycodes=sg` restricts strictly to Singapore.
   - `viewbox=<xmin>,<ymin>,<xmax>,<ymax>&bounded=1` (lon/lat order!) enforces Singapore bounds.
3. **Rate Limit & Caching:** Hard limit is **1 req/sec**. Cache normalized query strings in memory/SQLite per server process and enforce a `>= 1100 ms` throttle queue + short timeout (`3500 ms`) so slow/offline networks degrade gracefully to `"needs_clarification"` without stalling SSE or audio.
4. **Attribution:** If Nominatim results are rendered, include `© OpenStreetMap contributors` alongside OneMap attribution.

---

## 2. Gemini Live API (`BidiGenerateContent`) Wire Protocol, Audio, Barge-In & Node 22 Proxy (Tickets 02, 03, 05)

### 2.1 WebSocket Endpoint & Exact JSON Wire Schemas (`v1beta`)

- **Endpoint:**
  `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${GEMINI_API_KEY}`
- **Model Prefix:** Always include `models/` prefix in `setup.model`, e.g. `models/gemini-4-live` (or `models/${process.env.GEMINI_LIVE_MODEL || 'gemini-4-live'}`).

#### A. Session Setup (`client -> Gemini`, must be the VERY FIRST frame)
```json
{
  "setup": {
    "model": "models/gemini-4-live",
    "generationConfig": {
      "responseModalities": ["AUDIO"],
      "speechConfig": {
        "voiceConfig": {
          "prebuiltVoiceConfig": { "voiceName": "Aoede" }
        }
      }
    },
    "inputAudioTranscription": {},
    "outputAudioTranscription": {},
    "systemInstruction": {
      "parts": [{ "text": "..." }]
    },
    "tools": [
      {
        "functionDeclarations": [ ... ]
      }
    ]
  }
}
```
> **Pitfall — `responseModalities`:** For native-audio Live models, pass `["AUDIO"]` only (passing `["AUDIO", "TEXT"]` frequently causes setup rejection or duplicate text/transcription quirks). Rely on `inputAudioTranscription: {}` and `outputAudioTranscription: {}` in `setup` to get live text transcripts for both caller and assistant. Wait for `{ "setupComplete": {} }` from Gemini before forwarding mic audio or `clientContent`.

#### B. Streaming 16kHz PCM Mic Audio (`client -> Gemini`)
Use **`realtimeInput.audio`** (single `Blob` object). **`realtimeInput.mediaChunks` is deprecated** (multiple chunks in `mediaChunks[]` are ignored by v1beta):
```json
{
  "realtimeInput": {
    "audio": {
      "mimeType": "audio/pcm;rate=16000",
      "data": "<base64-encoded-16khz-mono-int16-little-endian-pcm>"
    }
  }
}
```
*(When ending/muting a mic stream cleanly, you can optionally send `{ "realtimeInput": { "audioStreamEnd": true } }` so server VAD flushes any buffered trailing speech.)*

#### C. Text Turn Injection & Operator System Updates (`client -> Gemini`)
Use `clientContent` for Cue Card one-click caller lines AND mid-call `[OPERATOR SYSTEM UPDATE]` briefings:
```json
{
  "clientContent": {
    "turns": [
      {
        "role": "user",
        "parts": [
          { "text": "[OPERATOR SYSTEM UPDATE] Dispatch approved: Toa Payoh NPC, ETA 4 minutes. Inform the caller calmly." }
        ]
      }
    ],
    "turnComplete": true
  }
}
```

#### D. Function Calling (`Gemini -> client` & `client -> Gemini`)
- **Incoming `toolCall`:**
  ```json
  {
    "toolCall": {
      "functionCalls": [
        { "id": "call_123", "name": "update_incident_facts", "args": { "incidentLocation": "Blk 183 Toa Payoh Central" } }
      ]
    }
  }
  ```
- **Outgoing `toolResponse` (MUST echo BOTH `id` AND `name`):**
  ```json
  {
    "toolResponse": {
      "functionResponses": [
        {
          "id": "call_123",
          "name": "update_incident_facts",
          "response": { "ok": true, "saved": true }
        }
      ]
    }
  }
  ```
- **Incoming `toolCallCancellation`:**
  ```json
  {
    "toolCallCancellation": {
      "ids": ["call_123"]
    }
  }
  ```
  **Rule:** Track pending tool call IDs in a `Set`. If `toolCallCancellation` arrives for an ID before its `toolResponse` is sent, remove it immediately and **do NOT send a `toolResponse`** for that cancelled ID (orphan responses desynchronize or close the Live session).

#### E. Incoming `serverContent` (Audio, Transcriptions, Interruption, Turn State)
```json
{
  "serverContent": {
    "modelTurn": {
      "parts": [
        {
          "inlineData": {
            "mimeType": "audio/pcm;rate=24000",
            "data": "<base64-24khz-int16-pcm>"
          }
        }
      ]
    },
    "inputTranscription": { "text": "There's someone banging on the door at Block 183" },
    "outputTranscription": { "text": "Stay inside and lock the door. Are you hurt?" },
    "interrupted": false,
    "generationComplete": false,
    "turnComplete": false
  }
}
```

### 2.2 Top Real-World Gemini Live API Wire Pitfalls & Fixes

| Pitfall | Root Cause | Optimal Fix |
| :--- | :--- | :--- |
| **`JSON.parse` fails with `[object Blob]` or binary buffer errors** | Gemini Live sends JSON payloads inside **WebSocket binary frames** (`opcode 0x2`), not text frames. | In Node (`ws`): always decode `Buffer` via `raw.toString('utf8')` before `JSON.parse`. With Node native `WebSocket` / browser: check `if (data instanceof Blob) text = await data.text()` or `new TextDecoder().decode(data)`. |
| **Premature turn finalization on empty `turnComplete` after `toolCall`** | After emitting `toolCall`, Gemini often sends an empty `serverContent: { turnComplete: true }` *before* the post-`toolResponse` spoken turn begins. | Track whether the current assistant turn has emitted any audio or `outputTranscription`. Ignore empty `turnComplete` frames when no assistant content was buffered (or while a `toolResponse` is pending). |
| **Hanging on `generationComplete`** | On barge-in (`interrupted: true`) or tool handoffs, `generationComplete` may be omitted completely. | Never block state transitions waiting for `generationComplete`. Treat `interrupted: true` and `turnComplete: true` as terminal turn boundaries, and add a watchdog timeout (~8s) if awaiting a post-tool spoken reply. |
| **Fragmented / out-of-order transcriptions** | `inputTranscription.text` and `outputTranscription.text` arrive as incremental word/phrase deltas asynchronously relative to `modelTurn` audio and `toolCall`. | Accumulate `inputTranscriptBuf` and `outputTranscriptBuf` cleanly in the proxy; flush the caller turn into SQLite + SSE as soon as `modelTurn`, `toolCall`, or `outputTranscription` starts (so `sourceTurnId` exists *before* tool validation runs!), and flush the assistant turn on `turnComplete` or `interrupted`. |
| **Sending `toolResponse` for cancelled calls** | User barges in mid-tool-call; Gemini sends `toolCallCancellation.ids`. | Maintain an active `pendingToolIds` set; filter out cancelled IDs before calling `send(toolResponse)`. |

---

### 2.3 Browser Web Audio Pipeline: Capture, Gapless 24kHz Playback & Barge-In

#### A. 48kHz/44.1kHz Mic → 16kHz Int16 PCM via `AudioWorklet`
1. **Enable Hardware AEC on `getUserMedia`:**
   ```js
   const stream = await navigator.mediaDevices.getUserMedia({
     audio: {
       channelCount: 1,
       echoCancellation: true,
       noiseSuppression: true,
       autoGainControl: true,
     }
   });
   ```
   Without `echoCancellation: true`, Gemini's 24kHz speaker output leaks into the mic and triggers infinite false barge-in loops.
2. **Resample inside `AudioWorkletProcessor` (never deprecated `ScriptProcessorNode`):**
   - Browser `AudioContext` usually runs at `48000` or `44100` Hz (even if `{ sampleRate: 16000 }` is passed, some macOS/Safari/Bluetooth stacks ignore it). Read `sampleRate` inside the worklet and compute `ratio = sampleRate / 16000`.
   - Use fractional phase accumulation with linear interpolation to produce exact 16kHz samples, clamp `[-1, 1]`, convert to Int16 (`s < 0 ? s * 0x8000 : s * 0x7fff`).
   - **Chunk cadence:** Buffer **640 samples (40 ms = 1280 bytes)** — or 320 samples (20 ms) — before posting via `port.postMessage({ pcm: int16.buffer, rms }, [int16.buffer])` (transferable `ArrayBuffer` = zero-copy). Posting every 128-sample Web Audio render quantum (~2.6 ms) floods the main thread and WebSocket.
   - **Compute RMS inside the worklet** on the raw input frame (`Math.sqrt(sumSq / n)`) and ship it alongside the chunk to power Atlas's quiet-voice acoustic indicator and optional local barge-in detector.

#### B. Gapless 24kHz PCM Playback Queue (`AudioBufferSourceNode`)
- **Avoid the "Chipmunk / Slow-Motion" Pitfall:** When creating each `AudioBuffer`, pass `24000` explicitly as the sample rate:
  ```js
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;
  const audioBuffer = playbackCtx.createBuffer(1, float32.length, 24000);
  audioBuffer.copyToChannel(float32, 0);
  ```
  The Web Audio engine automatically resamples the 24kHz buffer to the hardware output clock (48kHz/44.1kHz) cleanly without pitch distortion.
- **Gapless `nextPlayTime` Scheduling with Active-Node Tracking:**
  ```js
  const JITTER_LEAD_SEC = 0.025; // 25ms lead prevents click/underrun on first chunk
  const now = playbackCtx.currentTime;
  if (nextPlayTime < now) nextPlayTime = now + JITTER_LEAD_SEC;

  const src = playbackCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(playbackCtx.destination);
  activeSources.add(src);
  src.onended = () => {
    activeSources.delete(src);
    src.disconnect();
  };
  src.start(nextPlayTime);
  nextPlayTime += audioBuffer.duration;
  ```
  Always disconnect and delete from `activeSources` in `onended` to prevent memory leaks over multi-minute calls.

#### C. Instant Barge-In Queue Flush (Zero "Zombie Audio")
Trigger `flushPlayback()` immediately on EITHER:
1. Server sends `serverContent.interrupted === true` (forwarded by proxy as `{ type: "interrupted" }`), OR
2. Local speech onset while assistant is playing (RMS > threshold for 2–3 consecutive 40ms frames, guarded by a **300 ms echo blanking window** right after playback starts so speaker onset does not self-interrupt).

```js
function flushPlayback() {
  playbackEpoch += 1; // Drop any already-in-flight chunks tagged with older epoch
  for (const src of activeSources) {
    try { src.stop(0); } catch {}
    try { src.disconnect(); } catch {}
  }
  activeSources.clear();
  nextPlayTime = 0;
}
```

---

### 2.4 Node.js 22 WebSocket Proxy Architecture (`ws` vs Zero-Dep)

- **Key Node.js 22 Fact:** Node.js 22 includes a stable built-in WebSocket **client** (`globalThis.WebSocket` via Undici), but **NO built-in WebSocket server** (`http.Server` only emits raw `'upgrade'` sockets).
- **Recommendation — Install `ws` (single minimal, zero-dependency package):**
  - Writing a hand-rolled RFC 6455 server is error-prone for real-time audio proxies (fragmented continuation frames, 64-bit payload lengths >65KB for large setup/tool JSON, interleaved ping/pong control frames, clean close handshakes, and socket backpressure).
  - Use `ws` with `new WebSocketServer({ noServer: true })` attached to the existing Ticket 01 `node:http` server's `'upgrade'` event (`GET /ws/sessions/:id/live?callerToken=...`), validating `callerToken` BEFORE calling `wss.handleUpgrade(...)` (reject unauthorized upgrades with `HTTP/1.1 403 Forbidden\r\n\r\n`).
  - **Upstream (Node → Gemini):** Using `ws`'s `new WebSocket(geminiUrl)` (already installed for the server) is cleaner than mixing Undici's `globalThis.WebSocket` because both legs share identical `Buffer` handling, `'open'`/`'message'`/`'close'`/`'error'` events, `bufferedAmount`, and explicit `ping`/`pong` + `terminate()` semantics (and cleanly injects a local fake Gemini WS URL in tests).

#### Backpressure, Media Drop Policy & Observability Rules
1. **Separate Control Frames from Real-Time Audio Frames:**
   - **Never drop** `setup`, `clientContent`, `toolCall`, `toolResponse`, `toolCallCancellation`, `interrupted`, or transcription frames.
   - **Drop stale real-time audio chunks** if `targetWs.bufferedAmount > 262_144` (256 KB — ~8 seconds of 16kHz PCM or ~5 seconds of 24kHz PCM). For live voice, dropping stale audio preserves low latency and prevents OOM; queuing unbounded audio causes seconds of lag and breaks barge-in.
2. **Proxy-Side Barge-In Flush:** When Gemini sends `serverContent.interrupted: true`, immediately send `{ type: "interrupted" }` to the browser and suppress forwarding any remaining buffered audio parts from that same message/turn.
3. **Structured Per-Session Observability Events:** Record into `observability.js` / SQLite `/diagnostics`:
   - `ws.browser_connected` / `ws.browser_closed` (close code, reason)
   - `ws.gemini_connected` / `ws.gemini_setup_complete` (latency ms) / `ws.gemini_closed` (code, reason)
   - `audio.metrics` (periodic summary every ~5s + on close: `micChunksIn`, `micBytesIn`, `audioChunksOut`, `audioBytesOut`, `droppedChunks`)
   - `voice.interrupted` (source: `gemini` or `local_barge_in`)
   - `gemini.tool_call` / `gemini.tool_response` / `gemini.tool_cancelled` (tool name, call ID, validation ok/err, latency ms)
   - `operator.update_injected` (action type, delivered live vs queued)

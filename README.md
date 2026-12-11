# Atlas — Singapore Police Force (SPF) intake demos

## SPF non-emergency intake on GPT-Live

Run `npm ci`, set `OPENAI_API_KEY` in the ignored `.env.local` with access to `gpt-live-1.1`, and start the server with `npm run dev`. Open [Atlas](http://127.0.0.1:8787/) in Chrome. Use fictional details for all calls.

- For automatic playback, choose one of the seven calls in **Scenarios**. The call starts on the **Operator** dashboard and plays the scripted caller and Atlas through the browser’s audio output. No microphone is needed. Use **Pause** and **Play** to hold and resume the run. Select the scenario again for a fresh call. To see the scenario status in a second window, use **Copy caller link** and open the link there.
- For a manual call, choose **Start demo session** on the setup screen, then open **Caller** or use **Copy caller link** for a second window. In Caller, click **Start call**, grant microphone access and wait for the spoken disclosure. For a scripted manual rehearsal, open the [separate presenter cue page](http://127.0.0.1:8787/spf-presenter.html).

The **Operator** view displays speaker-separated excerpts during the call. After a completed intake, **Call transcript** can replay the recording and seek to recorded statements. The recording requires operator access. **Reset** on the scenario banner or a new selection in **Scenarios** discards the temporary recording.

The recording captures the caller’s microphone or scripted audio, GPT-Live replies heard by the caller, the bundled disclosure, and application guidance played through the call’s audio graph. For the automated answered handoff, it also captures the simulated operator and caller after takeover. The server synthesizes guidance locally with macOS `say` when available and uses the included offline eSpeak NG voice on other platforms or if `say` fails. If both server options fail, Chrome can still speak guidance with a local English voice. Prompts spoken by Chrome's speech synthesis remain text-only in replay.

The offline voice ships in the pinned `text2wav` 0.0.14 dependency, about 11 MB unpacked. Its MIT-licensed Node wrapper contains eSpeak NG WebAssembly and voice data, so synthesis needs no runtime download or external service. Upstream eSpeak NG uses GPL-3.0-or-later. [Node wrapper and build instructions](https://github.com/abbr/text2wav.node.js#under-the-hood) · [eSpeak NG source used by the package](https://github.com/espeak-ng/espeak-ng/commit/e13b602ce0bd81bb5b84f03631819fb2820fe19f) · [eSpeak NG license](https://github.com/espeak-ng/espeak-ng#license-information)

WebRTC carries audio between the caller and OpenAI. The server connects to GPT-Live for transcript events with session storage disabled. The app keeps call transcripts in memory. Its SQLite diagnostics record identifiers, statuses and timings. The session's operator token is required to read them at `/api/spf/sessions/<sessionId>/diagnostics`. Atlas resolves confirmed map locations from local Singapore data when it can. Specific addresses or MRT stations that require an external lookup may be sent to OpenStreetMap Nominatim. SPF lookup results are kept in the current session projection. The initial disclosure is a bundled synthetic audio clip, and approved application prompts use the local synthesis path described above.

Use the [SPF rehearsal guide](docs/spf-rehearsal.md) to check automatic playback, rehearse a manual call and record live outcomes. Run `node --test tests/spf-*.test.js` for scripted provider and application checks.

The dashboard shows a Singapore basemap for orientation. Set `CARTO_BASEMAP_KEY` in `.env.local` and restart Atlas to use labeled Voyager. Use a [CARTO Basemaps key](https://carto.com/basemaps/apikey) restricted to the dashboard's host because the operator's browser sends it directly to CARTO. Linked Git worktrees also use the primary checkout’s key when they have no local or process setting. Atlas shows OneMap GreyLite when the key is absent.

## Gemini emergency intake demo

A local-first **Singapore Police Force (SPF)** simulated intake call and operator console powered by **Gemini 4 Live**, backed by Node.js 22 built-in SQLite, real-time Server-Sent Events (SSE), OneMap Singapore tiles, verified SPF Neighbourhood Police Centres (NPCs), and deterministic human-only dispatch safety guards.

> **Simulation only:** This demo never dials emergency services or contacts real police agencies.

---

## Prerequisites

- **Node.js 22.13+** (uses built-in `node:sqlite` and native `node:test`)
- A **Gemini API key** with access to `gemini-4-live`

---

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure `.env.local` in the repository root:**
   ```dotenv
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_LIVE_MODEL=gemini-4-live
   PORT=8787
   ```
   Optional environment variables:
   - `HOST` (default `127.0.0.1`)
   - `ATLAS_DB_PATH` (default `./atlas.db`, or `:memory:`)
   - `ATLAS_LOG_JSON=1` (stream structured JSON diagnostic logs to stdout)

   The API key stays strictly server-side behind the Node WebSocket proxy and is never sent to the browser.

3. **Run locally:**
   ```bash
   npm run dev
   ```
   Open [the Gemini demo](http://127.0.0.1:8787/gemini) in Chrome.

---

## Gemini Demo Workflows

### Single-Screen or Side-by-Side Caller Link
- Click **Start demo session** (or choose one of the 3 quick-start SPF scenarios on the setup screen or top-bar **Scenarios** menu).
- Switch between **Operator** and **Caller** using the top-bar toggle, **or** click **Copy caller link** to open `/caller#<sessionId>.<callerToken>` in a second browser window or phone tab.
- Both views stay synchronized instantaneously over SSE while keeping Caller snapshots strictly isolated from operator-only fields.

### Three Built-In Gemini Demo Scenarios
Selecting a scenario starts a fresh isolated session pre-loaded with a collapsible **Caller Presenter Cue Card** (strictly local UI guidance — never leaked into Gemini's prompt or Operator facts before the caller speaks). Each caller beat can be read live into your microphone or injected with one click via **Send line** (`POST /api/sessions/:id/voice-text`) for muted/noisy rooms:

1. **Active Threat + Post-Dispatch Location Correction (`active-threat-toa-payoh`)**
   - Approximate Toa Payoh opening (*Initial area* on OneMap) → clarified **Block 183 Toa Payoh Central, Lift Lobby B** + nearest **Toa Payoh NPC** (~0.16 km) + Other-person SVG clothing + stated fear & quiet-voice cue → Operator dispatches Toa Payoh NPC (~5 min ETA) → Gemini briefs caller aloud → Caller corrects address to **Block 185 Toa Payoh Central** → original Blk 183 snapshot stays immutable, critical *Location changed after dispatch* alert fires, and Operator sends an updated dispatch.
2. **Third-Party Break-In / Property Crime Witness (`witness-breakin-bugis`)**
   - Ambiguous witness call near Bugis → Gemini separates **Caller location** (Raffles Hospital side kopitiam) from **Incident location** (**Bugis Junction, 200 Victoria Street**) + nearest **Rochor NPC** (~0.96 km) + populates **both** *Other person* and *Caller* SVG clothing tabs → Operator approves **Priority Patrol** dispatch → Gemini gives safe witness next steps.
3. **Non-Emergency Suspected Scam / Financial Fraud (`scam-fraud-guidance`)**
   - Uncertain WhatsApp impersonation call → caller confirms physical safety at home in Tampines and discloses a recent $4,800 DBS PayNow transfer → zero ongoing threat/injuries → Operator approves **Routine SPF Guidance (No Dispatch)** (`unitCount: 0`) → Gemini walks caller through **bank kill-switch**, **SPF e-Report**, and **1799 ScamShield** with zero emergency units dispatched.

---

## Observability & Diagnostics

Each session records structured lifecycle, Gemini tool-call, audio-metric, geocoding, dispatch, and SSE diagnostics in SQLite. Operators can inspect per-session telemetry via:

```bash
curl -H "Authorization: Bearer <operatorToken>" \
  "http://127.0.0.1:8787/api/sessions/<sessionId>/diagnostics?limit=100"
```

Health check (never exposes secrets):
```bash
curl http://127.0.0.1:8787/api/health
```

---

## Verification & Tests

Run syntax checks and the full automated test suite (Tickets 01–06):

```bash
npm run check
npm test
```

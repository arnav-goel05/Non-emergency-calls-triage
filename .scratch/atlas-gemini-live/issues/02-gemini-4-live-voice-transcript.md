# 02: Gemini 4 Live Full-Duplex Voice Call & Live Transcript

**What to build:** Connect the Caller portrait phone screen through a server-side WebSocket proxy to Gemini 4 Live (`models/gemini-4-live`) for full-duplex bidirectional voice calls with instant barge-in interruption, live input/output audio transcription persisted and pushed in real time to the Operator transcript, and a text-turn injection path so muted or noisy demos still drive live Gemini voice replies.

**Blocked by:** 01 · Core Atlas Shell, Zero-Friction Sessions & Instant SSE Sync

**Status:** ready-for-agent

- [ ] Clicking **Start call** on the Caller phone opens a WebSocket to the local server proxy, which authenticates server-side to Gemini 4 Live using `GEMINI_API_KEY` (never exposed to the browser) with configurable model ID (`GEMINI_LIVE_MODEL`, default `gemini-4-live`), calm preset voice, SPF intake system instructions, and input/output audio transcription enabled.
- [ ] The Caller browser streams 16kHz 16-bit PCM microphone audio and plays returned 24kHz 16-bit PCM audio cleanly without noticeable clicks or stutter; Mute suppresses outgoing mic frames, and End call cleanly stops audio, closes the upstream session, and freezes the call timer on both views.
- [ ] Full-duplex barge-in works cleanly: when Gemini sends an interruption event (or caller speech interrupts playback), queued browser audio stops immediately so the AI yields to the caller.
- [ ] Caller and assistant speech transcriptions persist in chronological order in SQLite and appear live in the Operator transcript via SSE with speaker labels and elapsed timestamps, ignoring empty `turnComplete` frames right after tool calls.
- [ ] A caller text-turn injection endpoint feeds a text turn into the active Gemini 4 Live session (or starts/reuses the call cleanly), persists the caller turn, and receives Gemini's spoken audio and transcript reply.
- [ ] Session diagnostics record WebSocket connection stages, audio byte/chunk counters, interruptions, turn completions, and upstream errors.
- [ ] Automated server-boundary tests (using a scripted local fake Gemini Live WebSocket server) verify proxy handshake, audio/text relay, barge-in forwarding, transcript persistence, and clean hang-up; a real `models/gemini-4-live` smoke check confirms live connectivity.

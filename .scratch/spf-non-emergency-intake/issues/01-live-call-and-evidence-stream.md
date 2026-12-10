# 01: Start a GPT-Live call in the existing Atlas UI

**What to build:** Start an English voice call from the Atlas Caller view. Hear the disclosure, speak naturally and see the live conversation in the AI + Dashboard view.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] **Do this first:** Before implementing the Atlas UI or routing, run a minimal real gpt-live-1.1 browser WebRTC session with the intended OpenAI project and server sideband. Confirm session startup, one spoken caller input and browser playback of the assistant reply, both transcript event streams, and clean closure. Record the result with redacted diagnostics. Fix any access or connection failure before continuing.
- [ ] Caller and AI + Dashboard retain the existing Atlas typography, palette and layout. The phone view supports call, mute, timer and hang-up. The dashboard uses the existing transcript panel.
- [ ] Calling opens a full-duplex gpt-live-1.1 session over browser WebRTC, with credentials kept server-side. An audible disclosure identifies the AI, demo and provider processing.
- [ ] Caller and AI speech show separately with approximate timestamps. Original fragments remain addressable and duplicate and delayed events are handled. Overlapping speech does not merge speakers.
- [ ] Reuse Atlas's structured logger, optional ATLAS_LOG_JSON output and operator-only diagnostics. Correlate the provider session, delegation, browser playback and connection events. Record playback completion or interruption reasons without logging conversation text, audio or credentials.
- [ ] Use the Gemini Live relay, browser playback and cancellation tests as debugging references. Exercise GPT-Live equivalents for duplicate events, canceled work, delayed transcripts and late events after teardown. The caller hears an uninterrupted reply through its last words unless they actually interrupt or the call transitions away from the AI.
- [ ] End and reset release media. Review remains available until reset or restart. Role scoping and reset prevent access to other or expired sessions. Audio and raw transcript text are absent from persistent app storage.
- [ ] A scripted provider check exercises both views and failures. A paired Chrome smoke call checks actual GPT-Live audio, interruption and transcription. A brief acknowledgment does not restart or cut off the reply. A deliberate interruption stops the old reply without clipping the caller's new input.

**Connection preflight, 10 December 2026:** A standalone Chrome WebRTC session using the workspace key reached startup and attached the server sideband. A synthetic spoken input produced six caller transcript fragments and six assistant fragments. Chrome started playback and measured non-silent remote audio. Both connections observed session closure. Human listening, microphone input, and the integrated Atlas call remain part of the paired Chrome check above.

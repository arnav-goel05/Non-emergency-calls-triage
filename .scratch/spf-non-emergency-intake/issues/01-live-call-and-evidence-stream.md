# 01: Start a GPT-Live call in the existing Atlas UI

**What to build:** Start an English voice call from the Atlas Caller view. Hear the disclosure, speak naturally and see the live conversation in the AI + Dashboard view.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Caller and AI + Dashboard retain the existing Atlas typography, palette and layout. The phone view supports call, mute, timer and hang-up. The dashboard uses the existing transcript panel.
- [ ] Calling opens a full-duplex gpt-live-1.1 session over browser WebRTC, with credentials kept server-side. An audible disclosure identifies the AI, demo and provider processing.
- [ ] Caller and AI speech show separately with approximate timestamps. Original fragments remain addressable and duplicate and delayed events are handled. Overlapping speech does not merge speakers.
- [ ] End and reset release media. Review remains available until reset or restart. Role scoping and reset prevent access to other or expired sessions. Audio and raw transcript text are absent from persistent app storage.
- [ ] A scripted provider check exercises both views and failures. A paired Chrome smoke call checks actual GPT-Live audio, interruption and transcription.

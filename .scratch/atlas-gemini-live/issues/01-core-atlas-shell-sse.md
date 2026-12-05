# 01: Core Atlas Shell, Zero-Friction Sessions & Instant SSE Sync

**What to build:** Stand up the standalone local Node.js 22 Atlas server with built-in SQLite persistence, one-click demo session creation, the ported Atlas Operator and Caller visual shell (header switcher, shareable Caller link, incident history selector, live call timer), instant Server-Sent Events (SSE) synchronization across tabs and reloads, and the structured session observability foundation.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Running the local dev command starts the Node.js 22 server cleanly with built-in SQLite storage and zero external database setup.
- [ ] Opening the app lets the presenter start a demo session in one click (no 64-character access code wall), toggle between Operator and Caller views in the top bar, copy a dedicated Caller link for a second window, start a fresh incident, and reopen saved incidents from the history selector.
- [ ] The Operator console and portrait Caller phone screen faithfully port the Atlas visual system (palette, typography, card layout, SVG person placeholders, feeling card, transcript panel, priority alert slot, and phone controls).
- [ ] Submitting or updating session data pushes the new state instantaneously over SSE to all connected Operator and Caller tabs without polling, and reloading either tab restores the full persisted session from SQLite.
- [ ] Structured per-session observability logs and a read-only session diagnostics endpoint record session lifecycle and SSE events.
- [ ] Automated server-boundary tests verify session creation, role isolation on the Caller link, fresh incident creation, SSE live broadcast, diagnostics output, and reload persistence.

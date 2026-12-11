# 05: Run an urgent handoff with no answer

**What to build** Choosing **Urgent handoff with no answer** escalates the caller's situation automatically and waits for the normal missed-handoff outcome.

**Blocked by** [02 · Pause, resume and recover a running demo](02-pause-resume-and-recover.md).

**Status** ready-for-agent

- [ ] The caller starts with the corridor complaint, then gives the urgent update at the intended intake checkpoint. The dashboard shows the urgent request and its supporting caller statement.
- [ ] The real answer window expires with no operator connected. Pause holds the remaining answer time and Play restores it.
- [ ] The dashboard shows the missed handoff and the fallback guidance finishes audibly before the run completes. Verify both the live call and the recording in Chrome.

# 06: Run the unclear-speech escalation

**What to build** Choosing **Unclear speech** plays two audible hesitation clips and shows how Atlas handles a caller it cannot understand.

**Blocked by** [02 · Pause, resume and recover a running demo](02-pause-resume-and-recover.md).

**Status** ready-for-agent

- [ ] The scripted caller plays a hesitation after the opening, waits for the actual repeat request to finish, then plays a fresh hesitation.
- [ ] The expected ordinary handoff request appears as the outcome. If live recognition diverges, the run pauses with its waiting checkpoint and the real state stays visible.
- [ ] Verify ordering, the recognition-deviation path and both hesitation clips in live or replayed audio.

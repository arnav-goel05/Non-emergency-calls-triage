# 03: Emergency handoff and replay cutoff

**What to build** Show the transition from routine intake to urgent handoff in Neighbour complaint turns urgent. Let the Operator replay the intake through the connection, with the notice audible and the two handoff steps distinct.

**Blocked by** [02 · Routine replay and scam transcript](02-routine-replay-and-scam-transcript.md).

**Status** ready-for-agent

- [ ] Routine corridor noise comes before immediate danger. The red flag opens the caller’s exact evidence about the door and the threat.
- [ ] **Operator requested** appears at escalation. Atlas says that an operator will take over. **Handed off to operator** appears as a separate divider once the existing connection is confirmed.
- [ ] In paired Chrome views, the demo Operator answers and both parties confirm the handoff on the same call. The recording contains the audible Atlas notice and ends at the intake boundary. No human-to-human speech or turns appear in the recording or transcript.
- [ ] Existing failed or missed handoff paths still report their real outcome. They never display a completed divider.
- [ ] Assert ordering and evidence at the existing SPF app boundary, then verify the two visible states, replayed notice and cutoff in Chrome.

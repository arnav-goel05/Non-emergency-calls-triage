# 02: Pause, resume and recover a running demo

**What to build** While the MRT run is playing, the presenter can hold the next turn, explain what is on screen and resume from the same position. The same controls handle an off-script response or unexpected wait.

**Blocked by** [01 · Run the MRT lost-item demo from Scenarios](01-mrt-demo-from-scenarios.md).

**Status** ready-for-agent

- [ ] Pause and Play appear beside live scenario status in the Operator dashboard. Caller view reflects the paused or running state. The finished recording has its own controls.
- [ ] Pause lets the current speaker finish and prevents the next caller beat from starting. Play continues at the correct checkpoint with no repeated line. Paused time does not consume the scenario's checkpoint deadline.
- [ ] If the expected checkpoint fails to arrive, the demo holds and identifies the checkpoint. Play resumes waiting, and choosing a scenario again starts fresh.
- [ ] Verify pause during caller and Atlas speech, late events, repeated control clicks, off-script recovery and reset. The transcript and recording survive a pause.

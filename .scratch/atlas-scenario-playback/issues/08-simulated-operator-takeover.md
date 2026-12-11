# 08: Play and record the simulated operator takeover

**What to build** Choosing **Neighbour complaint turns urgent** runs the existing urgent call and automatically answers the handoff with a distinct simulated Operator voice.

**Blocked by** [02 · Pause, resume and recover a running demo](02-pause-resume-and-recover.md).

**Status** ready-for-agent

- [ ] The routine complaint escalates and the dashboard shows the urgent request supported by the caller's words.
- [ ] The demo answers through the normal handoff. The same call reaches confirmed connection before the simulated Operator speaks, Atlas stops speaking, and the caller replies audibly without microphone permission or manual input.
- [ ] Pause holds the next scripted beat and any scenario-owned handoff wait. A failed connection displays its actual state.
- [ ] Replay includes Atlas's notice and the complete simulated Operator and caller exchange across the handoff on a single timeline. The existing manual-call recording boundary and caller access restrictions remain intact.
- [ ] Verify the live audio and recording in Chrome. Before delivery, run the SPF suites and smoke-test all seven scenario menu entries together.

# 05: Check silence, unclear speech and apparent joking

**What to build:** Give a caller a voice-only chance to continue when Atlas cannot establish intent, and leave an accurate outcome visible to the operator.

**Blocked by:** 04 · Hand the live call to a human from the dashboard

**Status:** ready-for-agent

- [ ] Over healthy audio, wait 8 seconds after the initial prompt playback, speak one check, then wait 10 seconds after that check finishes. The waits are configurable and measured from playback. Caller speech cancels or restarts the timer.
- [ ] A brief pause, delayed caption or in-progress prompt cannot start an extra check or cut off the current audio. Record timer start, cancellation and expiry in the existing session diagnostics without logging speech.
- [ ] Check media health. A muted mic, transport loss, and missing transcript events remain distinct from confirmed silence. Continued silence with no danger cue ends as **No response · unresolved**.
- [ ] When speech is unintelligible, ask once for a repeat. If the person is still trying to communicate and Atlas still cannot understand, request ordinary human assistance.
- [ ] When the caller appears to be joking, ask whether help is needed. Close as **No assistance requested** only on explicit confirmation. Tone is insufficient to close or assign urgency.
- [ ] An existing or newly recognised credible danger cue keeps urgent handoff active across silence, unclear speech or a joke. The operator can inspect the timeline for the check and the decision.
- [ ] Use controlled time to verify both timer boundaries, speech resumption, mute, disconnect, unclear speech, and danger followed by silence. Rehearse the caller experience with live audio.

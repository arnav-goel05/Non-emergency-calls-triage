# 04: Hand the live call to a human from the dashboard

**What to build:** Start with a neighbour complaint, catch a credible danger disclosure mid-call, show why Atlas escalated, and let a person speak to the caller from the AI + Dashboard view.

**Blocked by:** 02 · Resolve a lost MRT item with transcript evidence

**Status:** ready-for-agent

- [ ] Urgency is reassessed throughout intake. Credible immediate danger triggers one urgent request without waiting for missing details. When urgency is ambiguous, Atlas can ask one targeted safety question and escalates if plausible immediate danger remains.
- [ ] An explicit request for a person without a danger cue creates an ordinary request. An urgent update supersedes ordinary priority and preempts routine conversation or pending guidance.
- [ ] **Answer call** appears with the reason, supporting caller excerpt and available details. The Caller view shows waiting until two-way browser audio is established. Both participants can speak without redialling.
- [ ] After takeover, GPT-Live is disconnected from the audio and pre-handoff evidence remains on screen. Repeated answers, late media events and call reset cannot revive the AI or create a second handoff.
- [ ] The caller hears one handoff notification and one playback source at a time. Existing diagnostics record any intentional cutoff and reason, browser audio connection, and GPT-Live closure in order. Stale AI audio cannot resume over the operator.
- [ ] No-answer, media failure or caller disconnect produces the correct terminal state. An unanswered or failed urgent handoff delivers verified emergency guidance immediately if the caller is reachable.
- [ ] Verify both priorities, urgent override, failed connection and actual two-way takeover in paired browsers. Check that no OpenAI audio processing continues after the operator connects.

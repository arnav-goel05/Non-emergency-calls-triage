# 04: Reference match and three-scenario rehearsal

**What to build** Bring the finished transcript panel into pixel-level alignment with the [approved reference](../reference.png) and produce verification evidence for all three existing demo scenarios.

**Blocked by** [03 · Emergency handoff and replay cutoff](03-emergency-handoff-and-replay-cutoff.md), which depends on both routine slices.

**Status** ready-for-agent

- [ ] Capture the panel with the reference fixture at 1346 × 1168, at 1× and paused at 0:24. Compare the native-sized capture to the reference with a pixel diff and overlay. Resolve visual discrepancies in spacing, typography, controls, waveform, alignment, flags, fill and divider. Record any residual rendering differences.
- [ ] Rehearse **Lost item on the MRT**, **Recent scam transfer** and **Neighbour complaint turns urgent** through the current scenario launcher. Capture each actual Operator view at 1440 × 900; compare content, colors and timing against the [spec’s scenario checks](../spec.md#three-required-scenario-checks). Confirm wrapping and pinned controls on a narrow panel.
- [ ] Listen to playback of each intake in Chrome. Verify actual spoken order, highlight timing, five-second skips, direct seek, follow-scroll, reset and the urgent cutoff. Record observed results and defects per scenario separately from automated fixture results.
- [ ] Run existing SPF tests and syntax checks. Keep access tokens and recordings out of the verification notes.

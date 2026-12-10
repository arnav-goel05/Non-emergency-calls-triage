# 02: Resolve a lost MRT item with transcript evidence

**What to build:** Give a caller with a misplaced MRT item a useful next step, and let the operator inspect exactly what Atlas used to choose it.

**Blocked by:** 01 · Start a GPT-Live call in the existing Atlas UI

**Status:** ready-for-agent

- [ ] Ask only for missing facts that affect routing, such as which line or operator was involved and whether the caller has reason to suspect theft. Use the verified operator's lost-property channel when supported.
- [ ] Show intent, captured details, and recommendation in the repurposed Atlas panels. Every captured detail opens its exact caller transcript excerpt. The route shows caller evidence and the official source separately.
- [ ] Unsupported or uncertain details do not become established facts. A correction preserves both sourced values, updates the active value and invalidates a stale recommendation.
- [ ] Atlas communicates the approved next step in speech and on screen. The outcome records that guidance was given without implying that an operator or agency was contacted.
- [ ] Replay a delegated result and delay a result until after a correction. The caller hears each current recommendation once and old guidance cannot restart. Use the existing diagnostics to correlate duplicate suppression and decision revisions with playback.
- [ ] Verify the complete path from live or scripted provider events through the spoken advice, dashboard evidence and final outcome, including a corrected MRT line and an unsupported routing suggestion.

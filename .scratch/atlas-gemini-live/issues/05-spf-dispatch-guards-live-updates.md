# 05: SPF Dispatch Guards, Post-Dispatch Conflict Alert, Routine Guidance & Live Caller Updates

**What to build:** Implement the complete human-in-the-loop Singapore Police Force decision engine inside the Operator's **Dispatch help** card and **Priority alert** banner—covering simulated SPF station dispatch with ETA progression, duplicate prevention, post-dispatch location-conflict detection and re-dispatch, Operator-approved Routine SPF Guidance (No Dispatch) for non-emergency police cases, and direct injection of approved actions into the active Gemini 4 Live call so Gemini briefs the caller aloud.

**Blocked by:** 03 · Structured Fact Extraction, Person SVG, Caller Feeling & Acoustic Cue; 04 · Singapore OneMap, Geocoding & Verified SPF Station Pins

**Status:** ready-for-agent

- [ ] Clicking an eligible SPF NPC marker lets the Operator approve one simulated police dispatch (**Urgent dispatch** or **Priority patrol**), persisting the station, pinned incident revision snapshot, submitted message, simulated ~5 minute ETA, and live **Sent → En route → Arrived** progression while ignoring duplicate clicks.
- [ ] If the caller corrects the incident location after dispatch approval, the backend keeps the original dispatch snapshot intact, automatically raises a critical **"Location changed after dispatch"** alert in the single Priority alert banner comparing old vs. new locations, updates the map pin, and allows the Operator to approve an updated dispatch.
- [ ] For non-emergency police cases (such as suspected scam / financial fraud with no physical danger), the **Dispatch help** card surfaces an Operator-approved **Routine SPF Guidance (No Dispatch)** action covering bank kill-switch, SPF e-Report, and 1799 ScamShield next steps, explicitly recording zero emergency unit dispatch.
- [ ] The single **Priority alert** banner deterministically shows only the highest-severity active condition (critical threat or post-dispatch location conflict outranking routine updates) with clickable source links and no manual dismiss button.
- [ ] Every approved Operator action (SPF dispatch, updated dispatch, or routine SPF guidance) immediately updates the Caller phone status banner over SSE AND injects an authoritative `[OPERATOR SYSTEM UPDATE]` into the active Gemini 4 Live session so Gemini speaks a calm, accurate update to the caller without any separate TTS service.
- [ ] Automated server-boundary tests verify dispatch pinning, duplicate protection, post-dispatch location-conflict alert and re-dispatch, routine SPF guidance with zero dispatch, priority-alert precedence, and authoritative WebSocket injection into the fake Gemini Live upstream.

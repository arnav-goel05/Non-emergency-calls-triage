# 06: Three End-to-End SPF Demo Scenarios & Presenter Cue Card

**What to build:** Add the top-bar **Scenarios** launcher and collapsible Caller **Presenter Cue Card** (live speaking cues plus one-click *"Send line"* failsafe into Gemini 4 Live) for all three comprehensive police-only Singapore scenarios, and verify every full cycle end-to-end across paired Operator and Caller views, reloads, and live Gemini 4 Live.

**Blocked by:** 05 · SPF Dispatch Guards, Post-Dispatch Conflict Alert, Routine Guidance & Live Caller Updates

**Status:** ready-for-agent

- [ ] A compact **Scenarios** launcher in the top header lets the presenter start a fresh session pre-loaded with Presenter Cue Cards for any of the three police-only Singapore scenarios without leaking scenario scripts or answers into Gemini's prompt or the Operator's incident state before the caller speaks.
- [ ] **Scenario 1 (Active Threat + Post-Dispatch Location Correction — Toa Payoh HDB)** runs full-cycle: uncertain initial area → clarified block & lift lobby, ongoing threat, Other-person clothing building the SVG figure, stated fear + quiet-voice cue → Operator dispatches nearest SPF NPC (~5 min ETA) → Gemini briefs caller aloud → caller corrects block/unit → critical *"Location changed after dispatch"* alert fires and Operator issues an updated dispatch.
- [ ] **Scenario 2 (Third-Party Break-In / Property Crime Witness — Bugis / Orchard)** runs full-cycle: ambiguous opening → Gemini separates Caller location from Incident location, clarifies active threat/weapon/injuries, populates both Suspect and Caller SVG clothing tabs → Operator approves SPF Priority Patrol dispatch → Gemini gives safe witness next steps.
- [ ] **Scenario 3 (Non-Emergency Suspected Scam / Financial Fraud)** runs full-cycle: uncertain opening → caller discloses recent transfer → Gemini confirms no physical danger/injuries and captures timing/bank details → Operator approves Routine SPF Guidance (No Dispatch) → Gemini walks caller through bank kill-switch, SPF e-Report, and 1799 ScamShield with zero emergency unit dispatched.
- [ ] On the Caller screen, the collapsible Presenter Cue Card shows suggested beats to speak live into the mic and provides a one-click **"Send line"** button per beat that injects the turn straight into the live Gemini 4 Live session for noisy/muted demos.
- [ ] End-to-end automated verification plus paired Chrome inspection (with full-window screenshots of Operator and Caller views) and live `models/gemini-4-live` verification confirm all three scenarios pass cleanly through reload with zero console/server errors.

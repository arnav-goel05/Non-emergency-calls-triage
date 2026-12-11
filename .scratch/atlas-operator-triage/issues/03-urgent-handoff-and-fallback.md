# 03: Urgent handoff and fallback

**What to build** Let the Operator see a neighbour complaint become urgent, inspect the danger and location evidence, and follow a successful or missed transfer from the same dashboard.

**Blocked by** [01: MRT overview and captured details](01-mrt-overview-and-captured-details.md).

**Status** ready-for-agent

- [ ] Clear immediate danger preempts routine intake and requests an operator immediately. Plausible ambiguity gets one exact safety check. The handoff card shows the request without an answer button and preserves it through review until reset.
- [ ] Preserve the existing answer action outside the overview cards and keep the actual transfer behavior. Show distinct request, exact audible notice, and confirmed connection milestones. Replay ends at confirmed takeover.
- [ ] Show incident location and safety gaps beneath their categories. Map resolved and approximate locations at the supported precision. Distinguish incident and caller roles, handle corrected and late lookup results, and keep urgent handoff moving when the location is missing or the map fails.
- [ ] In the no-answer scenario, retain urgency and show the missed transfer in the transcript. Put the emergency fallback first when the caller remains reachable. Track whether exact guidance finished playing and avoid marking a missed transfer as connected.
- [ ] Verify both the answered and unanswered urgent scenarios in paired Chrome views, including two-way audio, fallback playback, and location variants.

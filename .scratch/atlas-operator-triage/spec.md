# Atlas operator triage and intake details

**Status** ready-for-agent

## Problem Statement

The Operator needs to see what Atlas knows, what still matters, and what action the caller should take. Today the overview, handoff, captured facts, and action guidance occupy separate panels. Triage and question selection are also implemented independently of the fields visible in Captured details. A caller correction can change the right route while an older question or instruction is queued or in progress.

## Solution

Put four status cards above one Captured details panel. Use an intent-specific checklist to select follow-up questions and render the supporting details and gaps. Inside Captured details, put the current Next steps below one divider. Make each captured value and each spoken action inspectable in the existing transcript and replay. Keep Atlas's routine conversation flexible and let the server control what is asked and when exact audio is required.

## Visual references

![Combined Atlas sidebar showing the four overview cards and the Captured details panel with its Next steps subsection](references/operator-sidebar.png)

The combined sidebar is the pixel-comparison target at 1122 × 1402 pixels. [Earlier overview states](references/overview-states.png) guide the use of blue, amber, red, and neutral. [Earlier captured-details examples](references/captured-details.png) guide field grouping, corrected values, and local gaps. The final decisions below govern copy and interactions. In particular, the earlier overview illustrates a Time-sensitive card and an Answer call button. The scam card reads Routine, and the handoff card has no answer button. Align the captured values and Next steps instructions to the same right column. The generated composite shifts the Next steps column to the right, so use the Captured details column as the alignment target. The transcript uses its [existing approved reference](../atlas-transcript-replay/reference.png).

## User Stories

1. As an Operator, I want four status cards in fixed positions, so I can quickly find the call state that changed.
2. As an Operator, I want state colors and readable labels to match the transcript, so both surfaces communicate urgency consistently.
3. As an Operator, I want to see when an operator was requested, so I know an escalation occurred even during review.
4. As an Operator, I want the transcript to carry the handoff milestones, so I can distinguish a request, a confirmed connection, and a failed attempt.
5. As an Operator, I want details grouped by triaged intent, so I can focus on information relevant to the current call.
6. As an Operator, I want missing subfields below their category, so I can see gaps in context.
7. As an Operator, I want a clear correction beside its crossed-out predecessor, so I can understand why routing changed.
8. As an Operator, I want the current and previous values to open their own transcript excerpts, so I can verify each independently.
9. As an Operator, I want an evidence jump to pause active replay, so I can inspect the excerpt without playback moving the highlight.
10. As an Operator, I want current actions under Captured details, so I can see what to do and why in one place.
11. As an Operator, I want status and evidence for a spoken instruction, so I can distinguish an available step from completed playback.
12. As an Operator, I want an independent link to the official source, so I can verify the referral even before playback.
13. As a Caller, I want Atlas to ask one useful question at a time and use information I volunteer, so intake feels conversational.
14. As a Caller, I want interruptions and clear corrections to take effect promptly, so I can rectify a misunderstanding.
15. As a Caller, I want uncertainty to remain visible if I cannot answer, so Atlas can safely proceed with the available information.
16. As a Caller, I want danger to start handoff immediately, so intake questions do not delay escalation.
17. As a Caller, I want immediate bank guidance after a supported scam transfer, so optional report questions can wait.
18. As a Presenter, I want a dedicated interruption rehearsal, so I can demonstrate a corrected route and its evidence repeatably.
19. As a Presenter, I want each selected scenario to start a fresh session and keep its script available in Caller view and on its standalone page, so I can rehearse without supplying answers to Atlas.
20. As an Operator, I want all panels to remain readable at narrow widths, so I can use the dashboard in a smaller window.
21. As an Operator, I want relevant captured locations on the map, so I can see where an incident or journey detail applies and verify the caller's words.

## Implementation Decisions

- **Call overview.** Keep Human handoff and Urgency on top and Intent and Call status below. Stack in this order when two columns cannot fit readable labels. Use neutral for idle and normal ending, blue for normal progress and evidenced status, amber for uncertainty or a connection problem, and red for urgent danger or an urgent request. Preserve routine scam urgency and display amber on the time-sensitive action. Remove Outcome and Presenter cues from the Operator overview.
- **Handoff status and controls.** The handoff card shows Operator requested on escalation and keeps that milestone through review until reset. It has no Answer call button or separate Operator connected state. Preserve actual transfer behavior and two-way audio. The transcript shows the request, takeover notice, and confirmed takeover or failure. For a successful demo, a human still answers through the existing transfer workflow. Surface the existing Answer call control outside the information cards. The unanswered scenario leaves that control untouched. Keep a missed transfer visible in the transcript and surface reachable fallback guidance in Next steps.
- **Checklist and evidence.** Use one server-owned checklist per triaged call type. Show Triaging… until intent is supported. Carry forward evidence that applies on a clear change of intent and recompute current gaps and actions. Scenario selection starts a session and shows cues to the presenter. Atlas derives intent and facts from the caller.
- **Captured details.** Use compact label/value rows with no row dividers. Put missing subfields directly beneath their group using small amber labels. Leave unfilled values blank. Put supported corrections side by side when space allows and wrap readably at small widths. Current and struck-through values each focus their own evidence. Pause active replay on selection and scroll to the excerpt without auto-starting audio. Keep current values when apparent conflicts remain ambiguous.
- **Location and map.** Link each relevant captured location to the existing Operator map. Distinguish incident location, caller location when relevant, and journey locations such as boarding or alighting stations. Reuse the existing Singapore geocoding where it fits. Show a pin for a resolved address, landmark, or station and a clearly labeled approximate area for a supported neighbourhood-level location. Keep a line name as journey context until the caller gives a mappable place. Selecting a mapped detail focuses its marker and supporting transcript excerpt. A clear correction moves the active marker and keeps the previous text and evidence accessible. Ignore late results for superseded locations. Leave missing or conflicting locations visibly unresolved. Keep the text and evidence usable if the map or lookup fails, and never hold up urgent handoff for a location or lookup. Reset removes session markers.
- **Next steps.** Show the subsection and its single divider as soon as an action exists. The left column names the action and the right column shows its instruction, playback status, and any separate official link. Order current actions by priority. Questions belong with their fields. Make a spoken action link to Atlas's matching turn once available and mark Guidance played only on completed playback. A changed route replaces stale actions in the panel while the transcript keeps guidance that actually played. Prioritize emergency fallback when the urgent transfer is unanswered and the caller remains reachable.
- **Questions and speech.** Reuse volunteered evidence and ask the highest-priority missing question that affects the next action. Move on when the caller does not know. GPT-Live can naturally phrase the server-selected routine question. Gate overlapping playback, tie short answers to the relevant delivered question, and use the approved fallback wording once if a still-needed question never reached the caller. Use application-controlled playback for exact safety checks, handoff notices, and official guidance. Confirmed danger uses the immediate server path. Give bank guidance before optional, caller-requested report drafting.
- **AI-assisted evaluation.** Provide concise server-selected context to GPT-Live. Evaluate a candidate intent/detail helper separately with supporting transcript spans. Track unsupported suggestions, missed cues, false alerts, and latency. Initial evaluation does not affect live routes, facts, or actions.
- **Scope of referrals.** Apply the scenario-specific identification, details, and official next actions in the [Atlas SPF triage guide](../../docs/spf-triage-guide.md). Use current session evidence. Atlas's actions and transfer are a fictional demo.

## Testing Decisions

Use the existing SPF HTTP/SSE application boundary with scripted provider and browser-media events for repeatable assertions. Verify visible user outcomes, question order, authoritative action, evidence, and playback state. Use Google Chrome with paired Operator and Caller views for real playback, responsive layout, and each scenario below. Keep fixture results separate from the paired Chrome results.

| Scenario | Required behavior in Chrome |
| --- | --- |
| Lost item on the MRT | Capture the backpack and line. Show journey gaps under Journey. Route to SBS Transit on the Downtown Line correction, keep the prior value struck through, and open the two distinct excerpts. Check the official link and finished guidance. |
| Recent scam transfer | Keep Urgency Routine. Show amber bank-first guidance before optional report details. Preserve S$480 and corrected S$485 evidence. Ask for missing basics only if the caller wants a draft. Show the current filing action after confirmed readback. |
| Neighbour complaint turns urgent | Routine noise becomes red Urgent and Operator requested on a supported immediate threat. Check the audible notice, two-way takeover through the transfer workflow, separate transcript milestones, and intake replay cutoff at connection. |
| Silent call | Healthy, unmuted silence yields one audible presence check and an unresolved ending after the configured waits. Show meaningful status in the transcript or Call status. Test mute and media interruption separately from genuine silence. |
| Urgent handoff with no answer | Leave the transfer unanswered. Keep urgent evidence and request visible. Show missed transfer in the transcript and the fallback as the first action. Verify complete emergency playback if reachable and truthful status when playback is unavailable. |
| Unclear speech | Make two fresh unintelligible attempts over a healthy connection. Check one repeat request and ordinary human assistance. Confirm distinct handling for silence, mute, late captions, and credible danger. |
| MRT line correction during interruption | Use the new rehearsal. Tentatively indicate North South Line, then clearly correct to Downtown Line during the route question. Verify the old question yields, current guidance routes to SBS Transit, neither question nor guidance repeats unnecessarily, and each value opens its own excerpt. |
| MRT conflict variant | Say the line might be North South or Downtown and remains unknown after one clarification. Keep the route unresolved and offer general rail lost-property help. Display the uncertainty and withhold an unsupported correction. |

- Test interruptions while a question is queued, while audible and just after it finishes. Include fresh and stale yes/no replies. In each case check which exact audio played.
- Check replay pause on evidence selection, current and previous excerpt navigation, official source links, keyboard operation, visible focus, narrow wrapping and session reset. Preserve the existing caller access boundary and transcript replay regression checks.
- In Chrome, verify a volunteered MRT station, an urgent incident address, an approximate location, a corrected address, and missing or conflicting location. Confirm map focus and transcript evidence, separation of caller and incident locations, stale-lookup rejection, and reset. Exercise map failure while urgent handoff continues. The standard scripts can leave some locations blank, so add variations with fictional locations to exercise the map.
- Capture a controlled Chrome sidebar screenshot with the reference copy and selected excerpt, using the same crop at 1×. Register the comparison at the PNG's native dimensions. Log the overlay and pixel diff, inspect bounding boxes and color samples, and fix differences in card geometry, padding, typography, column alignment, divider, chips, and links. Record residual differences due to generated texture and font rasterization. Use the live scenario values for separate 1440 × 900 and narrow snapshots. Compare them to the shared styles without treating different copy as a visual defect.
- The current-checkout Chrome baseline launched all six existing scenarios to Ready to call and verified each matching Presenter cues title. All 153 existing SPF tests passed. The seventh scenario, revised panel screenshot, paired Chrome audio, and AI-assisted evaluation are acceptance work for the implementation.

## Out of Scope

- Legacy Gemini scenarios and real dispatch, filings, or account actions.
- Automatic control of live triage by the evaluation helper.
- Changes to the existing transcript visual target, recording retention, or human-to-human recording scope.

## Implementation tickets

| # | Ticket | Blocked by | Demonstrable result |
| --- | --- | --- | --- |
| 01 | [MRT overview and captured details](issues/01-mrt-overview-and-captured-details.md) | None | Four live status cards and the first checklist-driven details panel, with clickable current and old values, a map link for a volunteered station, and current Lost & Found action. |
| 02 | [Scam triage and action delivery](issues/02-scam-triage-and-action-delivery.md) | 01 | Shared checklist drives missing questions and amber bank guidance, with caller-requested draft, correction, current filing action, and status linked to playback. |
| 03 | [Urgent handoff and fallback](issues/03-urgent-handoff-and-fallback.md) | 01 | Neighbour escalation and missed transfer use the new cards, show urgent gaps and distinct transcript milestones, map supported incident locations, and put audible fallback first when applicable. |
| 04 | [Silence and unclear speech](issues/04-silence-and-unclear-speech.md) | 01 | Demonstrate distinct evidence, actions, and outcomes for no response and two failed speech attempts, including media and mute variations. |
| 05 | [MRT interruption rehearsal and conflict variant](issues/05-mrt-interruption-rehearsal.md) | 01 | Add the seventh picker scenario, verify audio yield and correction timing, and prove the unresolved conflict path. |
| 06 | [AI-assisted triage evaluation](issues/06-ai-assisted-triage-evaluation.md) | 02, 03, 04, 05 | Compare supported candidates with the agreed cases in evaluation only, including danger, misleading phrasing, unsupported details, and latency. |
| 07 | [Reference match and seven-scenario Chrome rehearsal](issues/07-reference-match-and-chrome-rehearsal.md) | 02, 03, 04, 05 | Produce screenshot overlays, pixel diffs, responsive evidence, and paired Chrome results for each scripted case and the conflict variant. |

## Further Notes

The combined mockup was generated from the earlier approved overview and Captured details images with the final four-card, one-divider sidebar layout, MRT correction, grouped amber gaps, and an evidenced Next steps action. Implementation will produce a rendered sidebar and completed Chrome acceptance evidence.

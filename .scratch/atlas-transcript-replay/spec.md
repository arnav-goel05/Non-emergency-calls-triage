# Atlas operator call transcript and replay

**Status** ready-for-agent

## Problem Statement

The Operator can read the live SPF intake transcript and open excerpts from Captured details, but cannot replay the intake. In a demo, the Operator needs to see which caller statement supports each detail, follow the statement being replayed, and distinguish the request for an operator from the completed handoff.

## Solution

Update the existing **Call transcript** panel on the Operator dashboard. During intake, show Caller turns on the left and Atlas AI turns on the right, with labeled evidence below its source. After intake, play the actual demo audio from the player at the top. Follow the spoken statement with a soft blue fill. For the urgent scenario, show the request, the spoken takeover notice, and a separate divider at the confirmed connection.

## Approved visual reference

![Approved Atlas Call transcript mockup with a waveform, staggered turns, evidence labels, and two handoff steps](reference.png)

The 1346 × 1168 PNG is the pixel-level target for the visible panel in a controlled screenshot. It depicts an illustrative emergency. Use the existing scenario cues and observed call data for the actual demo. In particular, do not add Tampines to the neighbour scenario unless the caller supplies it.

Match the framing, proportions, margins, vertical spacing, text sizing, corner radii, visual hierarchy and color treatment. Use the bundled Source Sans 3. Match the compact waveform and controls, content-width bubbles, speaker and elapsed time below each turn, separate evidence labels, red request banner aligned with the Atlas AI reply, and quiet handoff divider. The spoken statement in progress has a slight blue fill alone. Keep play and pause in the top player. Transcript bubbles have no playback icons or dark outlines. Use the available dashboard space in the live app and keep long turns readable when they wrap.

## User Stories

1. As an Operator, I want to find the redesigned transcript in the usual panel, so I can review the call without switching views.
2. As an Operator, I want Caller and Atlas AI to stay on consistent sides, so I can scan without losing track of who spoke.
3. As an Operator, I want speaker names and elapsed times under the turns, so I can verify attribution and order.
4. As an Operator, I want to jump from a captured detail to its source statement, so I can verify what the caller meant.
5. As an Operator, I want flags beside the turns that support them, so I can see why something needs attention.
6. As an Operator, I want corrections to supersede earlier values while both source turns remain inspectable, so I can understand why guidance changed.
7. As an Operator, I want the actual intake audio available after the call, so I can verify wording and context.
8. As an Operator, I want to see the waveform and elapsed and total time, so I can find a moment in the recording.
9. As an Operator, I want to play, pause, scrub, change speed, control volume and skip five seconds, so I can review this call at my own pace.
10. As an Operator, I want to select a timed statement and jump to its audio, so I can check evidence quickly.
11. As an Operator, I want the currently spoken statement to use a soft blue fill and scroll into view during playback, so I can read along.
12. As an Operator, I want to read elsewhere while audio continues and restore following when ready, so the panel does not pull me away from a detail.
13. As an Operator, I want a text-only turn and its evidence to remain readable, so I can still inspect a caption without a playable timestamp.
14. As an Operator, I want to see the red request while Atlas tells the caller an operator will take over, so I can follow the transition.
15. As an Operator, I want a separate divider when the operator actually connects, so I know where the reviewable AI intake ends.
16. As a Caller, I want the urgent handoff to preserve my current call, so the operator can answer without asking me to reconnect.
17. As a Presenter, I want each demo run to start with a clean panel and recording, so the next audience sees only the selected call.

## Implementation Decisions

- Use the existing Operator panel, speaker identity, chronological transcript, evidence references, and handoff state. Continue supporting excerpt navigation from Captured details, Next steps, and Human handoff. Preserve the existing Caller and Operator access boundary.
- Blue flags identify evidenced facts. Amber flags identify uncertainty or time-sensitive actions, such as contacting the bank after a recent transfer. Red flags identify immediate danger and urgent operator requests. Every flag has readable text. Use existing structured evidence and policy outcomes rather than adding scenario-dependent parsing or posing a provider guess as an established fact.
- Display live turns and evidence as they arrive. After a routine call ends or intake hands off, make the available recording playable on deliberate Operator input. Keep the player pinned over the scrollable conversation. Clamp seeks and five-second skips to the media timeline. Selecting a timed statement seeks to its start and preserves the playing or paused state. Give keyboard users visible focus and accessible controls.
- Use a single recording timeline for waveform, elapsed time, seeking and spoken-turn intervals. Include caller audio and the Atlas output the caller actually heard, including application-spoken guidance where used. Validate capture at the actual playback boundary, particularly for local speech synthesis. Gated or unheard output stays text-only. When a reply is interrupted, represent only its played portion in the audio interval. Confirm alignment after play, pause, scrubbing, skipped time, silence, and end of replay. Keep text available if capture fails.
- Apply the soft blue fill to the active spoken turn only. Update it immediately after seeking. Follow playback by default. When the Operator scrolls to inspect another turn, hold their position and provide **Follow playback** to resume. Honor reduced-motion preferences.
- In the urgent happy path, show **Operator requested** when the handoff is requested. The active Atlas intake tells the caller that an operator will take over. Show **Handed off to operator** only after the existing confirmed connection event, and end review of the intake at that boundary. The scripted demo operator answers. Preserve truthful existing missed or failed states if a run deviates from the script.
- Keep audio ephemeral for the fictional prototype. Keep the finished intake available during the current session and discard audio and its playback state on reset, including when launching another scenario. Keep audio out of logs and durable storage. Keep access scoped to the Operator. The prototype uses the existing spoken opening without a new recording notice.

## Testing Decisions

Use the existing running SPF app boundary with scripted provider and browser media events for scenario order, evidence and handoff assertions. Use Chrome at the Operator dashboard to verify actual audio capture, playback and visual layout. The existing SPF HTTP/SSE integration tests and paired-browser rehearsal are the starting points. Assertions observe rendered output, audible content, session access and visible transitions.

### Three required scenario checks

| Scenario in the existing list | Transcript and replay acceptance |
| --- | --- |
| **Lost item on the MRT** | The grey backpack and initial North South Line indication appear under the supporting Caller turns. The Downtown Line correction is current, the first source stays inspectable, and the SBS Transit guidance follows the correction. Uncertainty is labeled when present. Replay the correction and guidance in order with the matching bubbles highlighted. The routine call has no urgent banner or handoff divider. |
| **Recent scam transfer** | Capture the $480 PayNow statement and show bank-first guidance in amber before report review. Keep the initial amount source when $485 supersedes it. Show corrected readback and caller confirmation before **Draft ready**. The call indicates that the caller still has to file. Replay the guidance, correction and confirmation in order. The routine call has no urgent banner or handoff divider. |
| **Neighbour complaint turns urgent** | Routine corridor noise comes first. The exact caller threat about the door and threatened harm supports **Immediate danger**. Show **Operator requested** as a distinct red event, then the audible takeover notice, then **Handed off to operator** on connection. The operator answers in the existing call. Replay includes the audible notice and ends at the divider. Human-to-human speech is outside the replayed transcript and audio. |

### Pixel-level verification

- Capture a panel-only screenshot in Chrome with the approved viewport crop at 1× and a stable fixture matching the reference copy, timing and replay position. Freeze playback at 0:24. Compare the screenshot to the included PNG at native size using an overlay and pixel diff. Inspect individual differences around the player, turn alignment, separate evidence strips, highlight fill, alert banner and divider. Fix visually meaningful layout or color differences before approval. Document residual differences caused by generated-image texture, font rasterization or browser rendering.
- Separately capture actual output for all three existing scenarios in the normal dashboard at 1440 × 900. Check representative small and long turns, reading order, wrapping, and access to the pinned controls as the panel scrolls. Use the approved image to verify shared styling while comparing each run against its actual scenario content.
- In paired Chrome views, play back each completed intake and listen for both caller and the Atlas audio heard on the call. Play, pause, seek through silence, jump to evidence, scrub across both sides, stop and resume following, and reset between runs. Check that the active statement follows the actual audio and that every recorded clip is reachable only by the Operator. Exercise a text-only caption, an interrupted reply, and a missing recording in controlled fixtures. Record outcome and any deviations for each scenario.
- Baseline before implementation: the three selected existing SPF integration checks passed for MRT correction, scam guidance and correction, and urgent override. They cover current evidence and routing behavior. The redesigned panel, audio recording and screenshot comparisons are acceptance work for the implementation.

## Out of Scope

- Recording or transcribing the human-to-human portion of a handoff.
- Durable call archives, downloads, word-by-word karaoke highlighting, or production recording policy.
- New scenarios, new public-service routing, or changes to the existing secondary rehearsal paths.

## Implementation Tickets

1. [MRT transcript and evidence](issues/01-mrt-transcript-and-evidence.md)
2. [Routine replay and scam transcript](issues/02-routine-replay-and-scam-transcript.md)
3. [Emergency handoff and replay cutoff](issues/03-emergency-handoff-and-replay-cutoff.md)
4. [Reference match and three-scenario rehearsal](issues/04-reference-match-and-three-scenario-rehearsal.md)

## Further Notes

The three primary scenarios are drawn from the six cases in the current SPF launcher. The remaining cases retain current routing and outcomes. The approved PNG is a static visual target. The scenario checks verify the behavior that a still image cannot show.

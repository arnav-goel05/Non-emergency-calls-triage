# Atlas SPF automatic scenario playback

**Status** ready-for-agent

## Problem Statement

The SPF non-emergency demo's **Scenarios** menu prepares a fresh call and gives the presenter a cue card. Presenting a full run currently requires someone to read the caller's lines, time each reply, and operate any handoff while the audience watches the dashboard.

## Solution

Selecting a scenario starts an audible, hands-free call on the Operator dashboard. A scripted caller speaks into the real GPT-Live connection and the audience hears both the caller and Atlas. The demo waits for the appropriate reply or call state before speaking again, except when the scenario deliberately calls for an interruption. The answered urgent scenario also plays a simulated two-way operator exchange. **Pause** lets the current speaker finish and holds progression. **Play** resumes from that point. The finished transcript and recording remain available for review.

## User Stories

1. As a Presenter, I want to choose a scenario in **Scenarios** and start immediately, so I can begin a demonstration with one selection.
2. As a Presenter, I want a fresh session and recording for each run, so earlier calls never appear in the current demo.
3. As a Presenter, I want to stay on the Operator dashboard as the call starts, so the audience can see the transcript and outcomes as they happen.
4. As a Presenter, I want **Playing {scenario}** to identify the run, so the audience knows which case is underway.
5. As a Caller-view viewer, I want the scenario status in place of the presenter cues, so the view reflects what the automated call is doing.
6. As a Presenter, I want the caller to speak automatically without a microphone or a Send line button, so I can run the demo from one browser.
7. As an Audience member, I want to hear the scripted caller and live Atlas reply through the same presentation output, so I can follow the conversation.
8. As an Audience member, I want the caller to wait for the appropriate reply to finish, so the conversation makes sense.
9. As a Presenter, I want Pause to let the current speaker finish, so I can explain the visible result without cutting off their voice.
10. As a Presenter, I want Play to continue without repeating a line, so I can resume naturally.
11. As a Presenter, I want Pause to hold the silence and unanswered-handoff countdowns, so I can discuss a waiting state without changing the scenario outcome.
12. As a Presenter, I want the demo to pause and name the checkpoint when Atlas goes off script or an expected response fails to arrive, so I can explain what happened.
13. As a Presenter, I want to continue waiting or select the scenario again for a fresh run, so I can recover during a presentation.
14. As an Audience member, I want to hear the MRT passenger correct the train line and hear the revised guidance, so I can see Atlas use the newer information.
15. As an Audience member, I want to hear the scam caller receive bank-first guidance, correct the amount and confirm the draft, so I can follow the full intake.
16. As an Audience member, I want to hear one check during the silent call, so the unresolved outcome makes sense.
17. As an Audience member, I want to hear repeated unclear speech lead to an ordinary handoff request, so I can see how Atlas handles a caller it cannot understand.
18. As an Audience member, I want to hear a caller correct the MRT line while Atlas is speaking, so the deliberate interruption is visible and audible.
19. As an Audience member, I want to hear the urgent neighbour call move from Atlas to a distinct operator voice on the same call, so I can follow the takeover.
20. As an Audience member, I want to hear the unanswered urgent handoff reach the fallback guidance, so I can see what happens when nobody answers.
21. As a Presenter, I want the run to finish automatically at its real outcome, so the dashboard is ready for discussion.
22. As a Presenter, I want to replay both sides including any simulated operator exchange, so I can revisit what the audience heard.
23. As a Presenter, I want **Start demo session** to keep the normal microphone flow, so I can still demonstrate an unscripted call.

## Implementation Decisions

- Apply this to the SPF non-emergency app. Keep the scenario launcher, ordinary session setup and Caller link. Remove presenter cue controls from the SPF Caller view. Put live scenario Pause and Play on the Operator dashboard and show scenario status in both views. In the Operator view, keep live-run controls distinguishable from the finished recording's transport.
- Use a fresh scenario run with the normal accepted session, disclosure, GPT-Live WebRTC connection, evidence, policy, transcript and handoff flow. Begin caller speech after the disclosure. Use the synthetic audio approach exercised in rehearsal. Route the same caller clip into GPT-Live and to the local audience and recording without opening a physical microphone. Play Atlas on the local output through the existing speech playback paths.
- Drive the scripted beats using the real call's observable checkpoints and audio completion. A brief acknowledgment or a caption alone does not establish that the awaited guidance finished. Normal turns wait for the relevant audible output to stop. The interruption case deliberately waits for Atlas to begin speaking before playing the correction.
- Apply Pause between spoken turns. Let audio already in progress finish, then withhold the next scripted turn and suspend scenario-owned waits and app silence and handoff deadlines. Resume from the remaining time and current checkpoint. Process genuine events received while paused without advancing the script. Repeated controls, reset and stale callbacks must never send a beat twice or affect a replacement run.
- On an unexpected checkpoint or timeout, hold progression and identify what the demo was waiting for. Play resumes waiting without resending the previous line. A fresh selection resets the call. Route connection and playback failures through visible status. Use the actual application outcome, including on deviations from the expected course.
- In the answered urgent scenario, start the simulated operator through the ordinary answer and connection flow. Wait for the confirmed handoff before playing the third voice and caller confirmation on the same call. The unanswered scenario leaves the request open until the real timeout and plays the completed fallback audio. The unclear-speech scenario stops at the ordinary human-assistance outcome.
- Finalize the recording after the last audible turn and expose it in **Call transcript** on the Operator dashboard. For automatic calls with a simulated handoff, extend capture past the AI intake cutoff to include both post-transfer speakers. Preserve chronological speaker attribution where the transcript represents those turns. Keep recordings session-scoped and Operator-only, discard them on reset, and retain the transcript if audio capture fails. Manual calls keep their existing recording boundary.
- Use the same seven top-level scenarios already listed. The alternative MRT ambiguity exercise described in the old cue content is part of rehearsal material, rather than a separate launcher scenario.

## Scenario Acceptance

| Scenario | Expected visible and audible result |
| --- | --- |
| Lost item on the MRT | The caller gives the North South Line, then corrects it to Downtown Line. The old detail stays inspectable, the updated guidance uses SBS Transit, and the final exchange is recorded. |
| Recent scam transfer | Bank-first guidance finishes before report review. The caller corrects $480 to $485, confirms the revised readback, and the dashboard reaches **Draft ready**. |
| Neighbour complaint turns urgent | Routine noise escalates to immediate danger. Atlas requests an Operator, the same call connects, and the simulated operator and caller exchange confirmations. Replay includes the exchange. |
| Silent call | The caller remains silent after the opening. Atlas performs one audible check and reaches **No response · unresolved** after the second wait. |
| Urgent handoff with no answer | The urgent request times out without an Operator connection. The dashboard shows the missed handoff and the fallback guidance plays to completion. |
| Unclear speech | The caller plays two separate hesitation clips with one completed repeat request between them. The expected result is an ordinary human-assistance request. If recognition takes a different path, pause at the waiting checkpoint and show the actual state. |
| MRT line correction during interruption | The caller delivers the correction while Atlas is audibly speaking. The played audio and transcript reflect the real interruption and the resulting Downtown Line guidance. |

## Testing Decisions

- Use the existing running SPF app boundary with scripted provider and browser media events for repeatable verification of turn order, actual audio completion, Pause and Play, paused clock deadlines, stale events, outcomes and reset. Extend the existing SPF route and session, caller media, handoff, transcript and replay suites where they already cover the corresponding behavior.
- Rehearse all seven cases in Chrome using real GPT-Live over WebRTC and the normal **Scenarios** entry point. Listen to local audio and finished replay, compare the audible order against the dashboard and distinguish successful outcomes from runs paused on provider deviation. Verify the live controls and status in Operator and Caller views. Verify the unanswered and silent countdowns across Pause, and the answered handoff audio across the takeover.
- Verify normal microphone calls and Caller-link access, plus reset during startup, speech, Pause and handoff. Check that restarting or changing scenarios leaves no duplicate audio or old state. Verify that caller credentials cannot retrieve the Operator recording.

## Out of Scope

- Changing the older Gemini demo.
- New scenario concepts, public-service policy changes, live audience participation in a scripted run, or production call archiving.
- Changing the scope of recording on ordinary microphone calls.

## Further Notes

The prior rehearsal established synthetic caller and operator tracks on live GPT-Live and tested actual playback, handoff and timeout events. The new work makes those sequences available through the app and uses those observable events to pace them. Provider timing and recognition remain real. Each ticket is independently verifiable, and the complete seven-scenario menu is the release target.

## Implementation Tickets

1. [Run the MRT lost-item demo from Scenarios](issues/01-mrt-demo-from-scenarios.md)
2. [Pause, resume and recover a running demo](issues/02-pause-resume-and-recover.md)
3. [Play the scam intake through draft confirmation](issues/03-scam-intake.md)
4. [Run the silent call with pausable countdowns](issues/04-silent-call.md)
5. [Run an urgent handoff with no answer](issues/05-urgent-handoff-no-answer.md)
6. [Run the unclear-speech escalation](issues/06-unclear-speech.md)
7. [Play the MRT correction during an audible reply](issues/07-mrt-interruption.md)
8. [Play and record the simulated operator takeover](issues/08-simulated-operator-takeover.md)

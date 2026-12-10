# Atlas non-emergency call intake for SPF

**Status:** ready-for-agent

## Problem Statement

SPF call-takers need time for calls that require an immediate human response. Residents need a straightforward way to get help with routine problems without knowing which agency to contact. The current Atlas demo is built around emergency intake and simulated dispatch. It cannot yet resolve a routine call on its own or let a human take over the audio when the call becomes urgent.

MHA reported about 1.3 million annual 999 calls in 2014–2016, of which around 40% required direct Police intervention. SPF separately reported more than 1.3 million 999 calls in January–August 2023, including about 4,000 silent mobile calls a day, and said those calls increased wait times for genuine emergencies. These describe different historical workloads. Neither establishes the share of calls that Atlas could safely resolve. [MHA parliamentary reply](https://www.mha.gov.sg/media-room/newsroom/written-reply-to-parliament-question-on-proportion-of-999-calls-that-were-emergencies-and-required-police-intervention-by-mr-k-shanmugam-minister-for-home-affairs-and-minister-for-law/) · [SPF silent-call figures](https://www.police.gov.sg/media-hub/news/2023/09/20230927_duo_to_be_charged_for_making_hoax_calls_to_emergency_hotline)

## Solution

Build an English, voice-only browser demo of a proposed caller-initiated SPF non-emergency service. The **Caller** speaks naturally to GPT-Live. The **AI + Dashboard** view shows the live transcript, caller intent, urgency, captured details, and next steps in the existing Atlas visual design. Each captured detail opens the transcript excerpt that supports it.

Atlas resolves supported routine calls with verified guidance. When a call becomes urgent or needs human assistance, Atlas requests a handoff and an operator answers from the dashboard. A second person speaks directly to the caller over browser audio. Atlas ends its audio session upon connection. The demo uses fictional incidents throughout.

## User Stories

1. As a caller, I want to start a call from a phone-shaped screen, so that I can describe what happened naturally.
2. As a caller, I want an audible AI disclosure, so that I know who is answering and how my speech is processed.
3. As a caller, I want mute, hang-up and connection status, so that I can control the call.
4. As a caller, I want to interrupt Atlas or correct myself mid-call, so that I can raise an urgent issue or fix a misunderstanding.
5. As a caller, I want Atlas to ask one focused question at a time, so that I can answer without repeating myself.
6. As a caller who left something on the MRT, I want the correct lost-property channel, so that I can look for it.
7. As a caller who just transferred money to a scammer, I want immediate bank guidance, so that I can limit further losses.
8. As a caller who needs to file a report, I want to review a summary and receive the official route, so that I can reuse the information.
9. As a caller receiving guidance, I want Atlas to describe the action status clearly, so that I know whether anyone was contacted or a report was filed.
10. As a caller whose situation becomes dangerous, I want Atlas to request an urgent human handoff, so that routine questioning stops.
11. As a caller who asks to speak to a person, I want Atlas to request human assistance, so that I can choose how to get help.
12. As a caller whose speech is unclear, I want a chance to repeat myself and a human fallback, so that a recognition error does not end the call.
13. As a caller who pauses, I want a spoken check and time to respond, so that a normal pause does not end the call.
14. As a caller making a joke or calling by mistake, I want a direct question about whether I need help, so that Atlas does not infer urgency from tone.
15. As a caller waiting for an operator, I want to know whether a person has actually connected, so that I can act on accurate information.
16. As a caller speaking to an operator, I want to stay in the same call view, so that I do not have to redial.
17. As an operator, I want the existing Atlas layout, so that the dashboard remains familiar and scannable.
18. As an operator, I want time-stamped speaker labels, so that I can follow overlapping speech.
19. As an operator, I want to open the original excerpt for every captured detail, so that I can verify it.
20. As an operator, I want corrected and superseded details to retain both excerpts, so that I can see what changed.
21. As an operator, I want uncertainty and missing audio or transcript evidence visible, so that I can verify the relevant details with the caller.
22. As an operator, I want to see the caller evidence and policy or official source for each route, so that I can explain the decision.
23. As an operator, I want urgent and ordinary handoffs clearly distinguished, so that I can prioritise immediate danger.
24. As an operator, I want to answer from the dashboard with the escalation reason already visible, so that I can take over without making the caller start again.
25. As an operator, I want missed, failed and disconnected handoffs reported accurately, so that I can see the actual outcome.
26. As a presenter, I want repeatable scenario cues, so that I can show the workflow in a short meeting.
27. As a presenter, I want to inspect a completed call and then reset it, so that I can show the evidence and start a fresh run.
28. As an SPF reviewer, I want to see which rehearsed calls resolved, escalated or stayed unresolved, so that I can assess the proposed workflow.

## Implementation Decisions

### Voice and interface

- Preserve Atlas typography, colours, cards, desktop dashboard, portrait phone layout, call clock, controls and transcript highlight interaction. Repurpose the incident panels for intent, urgency, evidence and next steps. Replace dispatch controls with handoff status and **Answer call**. Keep the existing scenario launcher pattern, with spoken presenter cues.
- Use the OpenAI GPT-Live API with gpt-live-1.1, browser WebRTC, server-side session setup and a trusted sideband connection for events and delegation. Keep credentials server-side. Support English, including Singapore English and local place names. Surface provider problems truthfully. Use role-scoped access so a Caller cannot issue operator commands or retrieve operator-only state. [GPT-Live guide](https://developers.openai.com/api/docs/guides/live) · [Server controls](https://developers.openai.com/api/docs/guides/voice-server-controls?api=live)
- Keep the demo transcript and decisions in memory until reset or server restart. Reset invalidates access and releases media resources. Use fictional caller inputs, leave provider-side session storage and recording off, and avoid persistent audio or transcript logging in the app. Disclose voice provider processing separately from app storage.

### Voice reliability and observability

- Extend Atlas's existing structured observability, operator-only session diagnostics and optional ATLAS_LOG_JSON output. Use the same session correlation and voice/audio event categories where they fit. Record join and close reasons, input activity, response or guidance IDs, delegation timing, duplicate suppression, playback start, completion and interruption reason, media stalls and handoff transitions. Correlate provider, server and browser events using event IDs and elapsed times. Store counts, timing and reason codes. Exclude audio, raw transcript text, credentials and personal details.
- When diagnosing repetition or cutoffs, start with the existing Gemini Live relay, browser playback controls and regression tests. Gemini already handles canceling stale tool work, coalescing bursts of tool results, ignoring empty completion signals and flushing interrupted assistant audio while preserving the caller's new utterance. Reuse provider-independent logic where it fits and translate the regression cases to GPT-Live events and WebRTC playback.
- Keep one owner for each spoken step or approved guidance item. Ignore duplicate or stale events and make retries idempotent for the same call and decision revision. Acknowledge a brief interjection without restarting the prompt, continue listening through overlap, and use new caller evidence to advance the conversation. An explicit request to repeat or a material correction can trigger fresh speech.
- Keep transcript and delegation timing separate from actual playback. A caption gap, delegation result, or provider generation signal alone cannot complete an audible reply. Let valid output finish through its final words. Support deliberate barge-in, urgent preemption and human takeover, and log the reason when playback stops early. Only one voice source may own caller playback at a time.

### Evidence and routing

- Keep original transcript fragments with event IDs, speaker and approximate session offsets. GPT-Live does not emit a completed conversational turn. Group fragments for display and link evidence to the underlying caller excerpts. Handle overlapping speech, delayed fragments, and capture gaps without fabricating text. Show that an excerpt is transcript evidence and may contain recognition errors. [GPT-Live transcript events](https://developers.openai.com/api/docs/guides/live-conversations#transcript-deltas)
- Validate caller evidence before adding a captured detail. Keep superseded values and source links. Mark uncertainty and protect the current route from stale decisions after a correction. Atlas's own speech is not caller evidence.
- GPT-Live handles the conversation and proposes interpretations. The server owns the routing policy, service directory and action state. Record caller evidence separately from the policy and official sources behind the route. Store source URLs, verification dates and rule versions. Authoritative claims in speech and UI must reflect approved application state, including phone numbers, emergency guidance, whether a report was filed, and whether a human answered.
- Start with three paths. A misplaced item goes to the appropriate MRT operator once supported by caller evidence. A recent scam transfer gets bank guidance first, then official reporting or ScamShield options. A neighbour complaint that reveals immediate danger goes to urgent handoff. Prepare a caller-reviewed summary when a formal report is appropriate. Show the distinction between a draft, a recommendation, and an action confirmed by the caller. [SMRT contacts](https://www.smrt.com.sg/contact-us/) · [SBS Transit lost property](https://sbstransit.com.sg/lost-found) · [ScamShield response steps](https://www.scamshield.gov.sg/i-have-been-scammed/) · [SPF contacts](https://www.police.gov.sg/Contact-Us)

### Handoff and call recovery

- Monitor for danger throughout AI intake. Credible immediate danger bypasses routine questions and requests urgent handoff. Ask one focused safety question if urgency is genuinely ambiguous, and escalate urgently if plausible immediate danger remains. Requests for a human and unresolved comprehension without a danger cue use ordinary human assistance. Maintain urgent priority if the caller subsequently goes silent. Transfer with available details even when some fields are unresolved. [SNO911 precedent for separate queue priorities](https://cityofgoldbar.us/wp-content/uploads/2024/12/SNO911-Important-Notice.pdf#page=2)
- The operator answers from the dashboard. Show **Operator connected** only when both sides establish working browser audio. Close the GPT-Live audio session at takeover and retain pre-handoff evidence. Guard against repeated acceptance and stale connection events. Show no-answer, media failure or caller disconnect truthfully. If an urgent handoff fails and the caller remains reachable, immediately give verified emergency instructions appropriate to the situation. The demo never places that call.
- Check media health before classifying silence. Wait 8 seconds after Atlas finishes speaking, give one spoken check, then wait 10 seconds after that prompt ends. Cancel or restart the timer on speech, and handle mute or transport loss separately. Keep both waits configurable. If healthy audio remains silent and no danger cue exists, end the demo call as **No response · unresolved**. For unclear speech, ask for one repeat and request ordinary assistance if comprehension still fails. For apparent joking, check whether help is needed and close as **No assistance requested** only after explicit confirmation. Treat credible danger as urgent in all these cases. The timer is a demo setting. [Google speech timeout guidance](https://docs.cloud.google.com/dialogflow/cx/docs/concept/advanced-speech) · [Google voice error guidance](https://developers.google.com/assistant/conversation-design/errors)

## Testing Decisions

- **First implementation check:** Before changing the Atlas UI or routing code, run a minimal live gpt-live-1.1 connection using the demo's actual OpenAI project, browser WebRTC, and server sideband. Verify session startup, a short fictional spoken input, actual audible output, caller and assistant transcript events, and clean closure. Record pass or fail and redacted session diagnostics. A model listing, an SDP answer alone, or a fixture run does not satisfy this check. Resolve any credential, project access, or transport failure before proceeding.
- Use the existing Atlas running-server test pattern across actual session endpoints, media events, and role-scoped live updates. Inject a scripted GPT-Live provider and controllable clock or media events. Assert caller-visible and operator-visible behavior, including spoken claims, evidence links, and handoff state.
- Cover overlapping speech, late and duplicate fragments, transcript gaps, unsupported facts, correction during routing, danger disclosed mid-call, ordinary human requests, no-answer, double acceptance, media failure, and reset. Test speech at both timeout boundaries, microphone mute, dropped transport, persistently unclear speech, joking followed by danger, and silence after urgency.
- Translate the current Gemini Live relay and cancellation regression tests into GPT-Live fixtures. Exercise delayed or replayed delegation, cancellation followed by a fresh request, brief caller acknowledgements, a deliberate interruption, and late or missing captions while playback continues. Assert that guidance is scheduled once per decision revision and that only justified interruption can stop it early. Use the existing operator diagnostics endpoint to verify event order and privacy-safe payloads.
- Verify the three scenarios plus silence in paired Chrome views using a real GPT-Live call and human-to-human audio. Rehearse interruption, evidence navigation and urgent no-answer fallback. Check the desktop dashboard and narrow portrait caller view. Distinguish fixture results from real-network and media verification.
- In Chrome, listen through the last words of replies before and after a backend lookup, listen for unintended repetitions, and compare what the caller heard with playback diagnostics. Rehearse a short acknowledgment during a reply, a true interruption, and an ordinary thinking pause. Log any audible repeat or cutoff with the session and relevant events. Use browser-observed playback and listening evidence alongside provider captions.
- Record the run count by outcome, routing errors, unsupported facts, and successful handoffs. Measure danger cue to alert and operator acceptance to audio connection in rehearsal. Demo measurements describe the rehearsed calls. [GPT-Live evaluation guide](https://developers.openai.com/cookbook/examples/audio/voice_agent_evaluation#evaluation-strategy)

## Out of Scope

- Answering or diverting the live 999 service, PSTN or SIP connectivity, real agency integration, dispatch and formal report submission.
- Caller chat, typed replies, SMS integration and languages beyond English in this demo.
- Public deployment, real citizen reports, persistent recordings, and estimates of operational impact. SPF would need to validate live silence handling, queue ownership and data controls.

## Further Notes

SPF's Report Lodging Co-Pilot is an existing downstream service. The Atlas demo addresses voice intake, routine resolution and evidence-backed handoff before formal filing. The local implementation sequence is in the [ticket directory](issues/). [SPF Workplan Seminar 2026](https://www.police.gov.sg/Media-Hub/Police-Life/2026/05/From-Frontlines-to-Frontiers-Police-Workplan-Seminar-2026)

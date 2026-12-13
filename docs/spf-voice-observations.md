# Operator speech observations

Atlas can display **Long pause** under a caller turn or a completed live Atlas reply. It means the audio contained a sustained quiet interval within that turn. It says nothing about why someone paused. The tag has no effect on questions, language, facts, urgency or handoff. A missing tag gives no information about the speaker.

## What qualifies

The existing replay audio worklet measures the microphone and the audible provider branch separately in roughly 10 ms frames. The decoded provider branch can veto a muted segment and cannot establish a positive. The observer accepts a 900–1550 ms internal gap with at least 600 ms of active signal on each side, some level variation and no overlapping playback, clipped peaks, indicated media interruption or mute change. Longer gaps separate turns. Short, weak, flat, ambiguous and over-20-second windows are skipped. Noise that resembles speech or network silence can still fool this heuristic.

The browser waits for 1.55 seconds of trailing quiet and processes one-second batches. Expect approximately 1.55–2.55 seconds plus network time for caller observations. Atlas also needs the playback tracker to confirm a complete requested reply and matching start and end within 150 ms. Replay timing is captured immediately. Atlas measurements become eligible on the next batch after the server acknowledges completed playback. A failed completion leaves later turns eligible. Both the mute button and microphone track mute or unmute events invalidate a window spanning the change. No disclosure, local application playback, simulated operator or unfinished Atlas reply qualifies. Real operator takeover cuts off capture at the existing replay boundary. Without replay capture or matching captions the conversation continues without tags.

The browser keeps up to 24 seconds of frame flags, 512 recent caller caption marks and four recent reply ranges. It sends at most one candidate per speaker per call, one request at a time, with a two-second timeout and no retries. The request contains the call attempt, speaker, caption IDs and measured durations. No extra PCM recording, transcript, external analysis upload or per-call provider fee is added. The browser discards quality flags before retaining replay activity. Reset aborts outstanding work.

Like other browser playback reports, timing is client-supplied and cannot prove what a person heard. The server validates the caller token and active attempt, exact ordered caption range, duration within 550 ms of the caption span and Atlas playback completion. Only operator snapshots receive the fixed label keyed by the first event ID. Regrouped turns and unmatched replay endpoints lose it. No free-form labels, scores or diagnostic text enter the policy or persistent logs.

## Context during handoff

After an operator request, **Captured details** can show two additional rows. Select either value to highlight the original caller words. The rows remain available during connection, failure and review. They use the current operator transcript, translations and validated observations. They add no requests or recording time. Only simulated takeovers can contribute new caller turns after connection. Reset clears the rows.

- **Language** prioritizes the most recent direct preference, such as “Can we speak Tamil?” Otherwise it shows the latest supported observation and links the previous language when a switch is visible. The browser uses conservative English sentence cues on original or translated captions. It skips pending and unavailable translations and tries to ignore brief acknowledgements, numbers and names. An earlier language may remain visible while a translation is pending. Mixed speech, indirect requests and transcription errors can mislead these heuristics. Check the highlighted words.
- **Speech** points to a caller turn with a validated long pause. An Atlas pause stays on the Atlas turn. No speed, emotion or reason for the pause is inferred.

Neither row affects the transfer, the operator’s ability to answer or the urgency assessment. Run `node --test tests/spf-{handoff-context,view}.test.js` for language changes, links, focus, unavailable analysis, transfer states and reset.

## Evaluation on 13 December 2026

Six isolated English turns from a listened synthetic scam replay were compared with OpenAI GPT-Audio-1.5. The offline reference used 20 ms frames above −42 dBFS. Approximate words per minute include internal pauses. The production worklet uses the existing thresholds for each branch.

| Turn | Words/min | Measured longest gap | Model estimate |
|---|---:|---:|---:|
| Caller opening | 218 | 420 ms | 400 ms |
| Caller transfer | 227 | 300 ms | 300 ms |
| Caller question | 187 | 440 ms | 350 ms |
| Atlas disclosure | 170 | 540 ms | 250 ms |
| Atlas bank guidance | 177 | 440 ms | 300 ms |
| Atlas evidence answer | 210 | 480 ms | 280 ms |

Observed rates varied with wording and short answers. The model judged bank guidance slower despite a small rise in words per minute. Active levels varied by under 1 dB within each speaker. These samples do not support rate, softness or emotion tags. Mixed Tamil and English samples included a voice switch. The pause detector uses no language model, but the thresholds have no validation on physical microphones, noisy rooms, Mandarin, Malay or Tamil.

Three evaluation-only API requests used fictional audio encoded in memory with storage disabled. No real callers, case identifiers or transcripts were provided. Project retention settings were unverified. The three probes took roughly 2.4–3.6 seconds each and cost an estimated US$0.043 total. The first returned an identifier, the second advice and the third six readable rows in malformed output. All three would fail automated acceptance. Offline level measurement took a median 0.50 ms for the six loaded windows over 101 trials. That figure excludes audio acquisition and display.

In a live Chrome call with synthetic microphone input, a measured 1100 ms pause appeared only for the operator and survived replay. In a separate controlled check the worklet processed the caller opening and Atlas bank guidance from the same recorded scenario on isolated branches. Neither original triggered. Inserting 1200 ms of silence in memory produced measured gaps of 1220 and 1200 ms respectively. The Atlas check supplied controlled completion markers. A spontaneous positive Atlas pause in a live conversation remains unverified.

Run `node --test tests/spf-{observations,integration,transcript}.test.js` for timing, failure, role isolation, playback, ordering, rendering and reset checks.

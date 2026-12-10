# Rehearse the Atlas SPF demo

Use fictional details throughout. All calls, handoffs and actions in this walkthrough are simulations. The presenter cue page contains six scripts and checkpoints.

## Set up two Chrome views

1. From the repository root, run `npm ci` with Node.js 22.13 or later. Set `OPENAI_API_KEY` in the ignored `.env.local` using a project with access to `gpt-live-1.1`. Run `npm run dev`.
2. Open [AI + Dashboard](http://127.0.0.1:8787/) in Chrome. In **Scenarios**, choose the rehearsal. Each choice resets the previous session and prepares a fresh one.
3. Select **Copy caller link** and open the new link in a second Chrome window. Keep both views visible. For a narrow layout check, give the Caller window a portrait viewport around 360 × 780 CSS pixels. On that view, verify that the phone header, call status, mute and end-call controls are visible or reachable by scrolling.
4. Open **Presenter cues** in the dashboard or use the [separate cue page](http://127.0.0.1:8787/spf-presenter.html) for the caller actor. The dashboard can open the selected script in a separate tab. The in-app **Caller** view also has cues when opened in the dashboard's own tab. A copied Caller link has only access to the call. The cues are browser content and Atlas learns the details through spoken input.
5. The caller uses **Start call**, grants microphone access, and waits for the audible disclosure before speaking. A second person stays at the dashboard and grants microphone access when answering. Use headphones or separate rooms where possible so the other view's audio does not feed back into either microphone. Both live views must be able to reach the same origin in a secure context such as localhost.

Inspect the finished transcript and diagnostics before moving to the next scenario. Copy the new Caller link after every launch. The previous link expires with the reset. Keep the Caller tab open until the audio check finishes.

## Run the six calls

| Scenario | Observe in the caller audio and dashboard |
| --- | --- |
| Lost item on the MRT | Speak the initial line, wait for Atlas to ask or give guidance, then correct it from North South Line to Downtown Line. Open the active and superseded excerpts and the official source. Check that the current destination is SBS Transit and reflects the correction. |
| Recent scam transfer | Hear the bank-first instruction through its final words. Ask for the report summary, correct the amount when it is read back and confirm the revised summary. Verify the evidence, the official source and the **Draft ready** status. |
| Neighbour complaint turns urgent | Start with routine noise, then disclose immediate danger while intake is in progress. Open the supporting excerpt, select **Answer call** and exchange a short spoken confirmation in both directions. Confirm the caller remained in the same window and Atlas stopped speaking after takeover. |
| Silent call | Leave the mic enabled and stay quiet. Check the usual 8-second wait after the opening audio and 10-second wait after the spoken check finishes. Verify one spoken check and **No response · unresolved**. |
| Urgent handoff with no answer | Give the danger cue and stay connected. Leave **Answer call** untouched. Check that urgency remains visible, the dashboard reports that the operator did not answer and the full emergency guidance is audible. |
| Unclear speech | Follow the two short unclear cues over working audio. Check for one request to repeat and an ordinary handoff if recognition still fails. Record the actual outcome if the provider hears an intelligible utterance, produces no caption or classifies the input differently. |

In at least one routine call, leave a short thinking pause and make a brief acknowledgment while Atlas is speaking. In a separate repeat, interrupt a routine reply with the MRT correction or the urgent disclosure to check deliberate barge-in. Listen before and after a policy lookup and record the last words actually heard, any repeated spoken reply, and any unintended cutoff. In the dashboard verify that **Show caller excerpt** brings the original supported words into view and the official source link opens separately. Count unsupported facts or actions claimed in either the speech or dashboard.

## Record outcomes and timing

Use the operator diagnostics before resetting the session. From Chrome DevTools in the AI + Dashboard tab, the following fetch displays only the diagnostic events.

```js
const { id, operatorToken } = JSON.parse(sessionStorage.getItem('atlas-spf-session'));
const result = await fetch(`/api/spf/sessions/${id}/diagnostics?limit=500`, {
  headers: { Authorization: `Bearer ${operatorToken}` },
}).then((response) => response.json());
console.table(result.events);
```

- **Danger cue to alert.** Prefer a common stopwatch or recording timestamp for the end of the spoken danger cue and the first visible urgent alert. If using server-only evidence, subtract the `createdAt` of the `voice.transcript_fragment` identified by the danger evidence's event ID from the first urgent `handoff.transition` for that transfer. Label the latter measurement **transcript receipt to alert**.
- **Operator answer to audio.** Subtract the `createdAt` of `handoff.transition` with reason `operator_answered` from `handoff.audio_connected` for the same transfer. Separately record whether each person heard the other. Leave the connection time blank for no-answer or failed transfers.
- **Silence.** Compare the relevant `policy.silence_timer_started` and `policy.silence_timer_expired` events with the preceding audio completion. Use the configured delay in each event to explain a deliberate timing override.
- **Speech defects.** Record the line or action that reproduces the problem and what the caller actually heard. Include the session ID and event IDs for `audio.playback_*`, associated `voice.delegation_*` events, and any nearby interrupt, stall or takeover. Playback and transcript records support the observation. The listener confirms whether the audio was intelligible and complete.

Copy one row per attempt, including failures and retries. Record the date, commit, browser and viewport beside the table.

| Run | Scenario | Fixture or live | Session ID and event IDs | Observed outcome | Routing errors | Unsupported facts or action claims | Two-way audio | Danger cue to alert (ms, method) | Answer to audio (ms) | Repeats, cutoffs and replay steps |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

Summarise the number of attempts and counts for routine guidance, urgent handoff, ordinary handoff and unresolved calls. Report successful two-way takeovers against the number of answered attempts. Mark an observation unverified when no suitable run or measurement exists. Keep access tokens and any captured recordings out of the rehearsal notes.

## Automated checks and live checks

Run `npm run check` for syntax and `node --test tests/spf-*.test.js` for route, evidence, playback, handoff, recovery and reset fixtures. These tests exercise the application with scripted provider and browser events. Use a live paired Chrome rehearsal to verify GPT-Live speech recognition, complete audible replies, microphone permissions, two-way audio and measured elapsed times. The table above is a recording template.

## Independent Chrome rehearsal, 10 December 2026 SGT

The runs used real GPT-Live 1.1 over WebRTC in local Chrome, with synthetic spoken clips injected into the caller and operator tracks. The main paired views were 1440 × 900 for the dashboard and 360 × 780 for Caller. Chrome used pre-granted microphone permissions. The checks used browser playback and speech synthesis events, unmuted audio energy, RTP statistics, and operator diagnostics. For browser synthesis, a final word boundary and an end event show that Chrome reached the end of the prompt. Human listening for intelligibility, clipped syllables and repeats remains unverified. The identifiers below are the last eight characters of fictional demo session IDs, followed by local diagnostic sequence numbers where available.

### Scenario checkpoints

| Revision and run | Scenario | Observed outcome and evidence |
| --- | --- | --- |
| `4d3bb71` · `b41ac3d8` | MRT correction | The initial North South Line evidence led to SMRT guidance. After the correction, the active Downtown Line evidence led to SBS Transit guidance. Both synthesis prompts reached the final word and ended, and the dashboard displayed **Guidance given**. The excerpt buttons opened the original caller captions “It was the North-South Line. I do not have any reason to think someone stole it” and “Sorry, I checked my Journey; it was the Downtown Line, not the North-South Line”. The SBS Transit and LTA links opened in separate tabs. |
| `4d3bb71` · `c21555cb` | Urgent handoff answered | The urgent alert event `#349` followed the end of the injected danger clip by **1,817 ms** on the shared browser/server clock. This is clip end to server alert, without a first-paint measurement. Answer `#359` to `handoff.audio_connected` `#374` took **3,443 ms**. The GPT-Live session closed at `#380` and the dashboard transitioned to **Operator connected** at `#382`. Both directions had live RTP and positive receive energy for the post-transfer clips, with 53 operator-to-caller and 68 caller-to-operator unmuted browser samples. The caller stayed in the same window. |
| `4d3bb71` · `36f95d10` | Silent call | The first wait was **8,002 ms** (`#183`→`#244`). One spoken check reached its final word and completed at `#298`. The second wait was **10,002 ms** (`#299`→`#393`), followed by **No response · unresolved**. |
| `4d3bb71` · `c4e7b052` | Urgent handoff unanswered | Urgent waiting `#4358` to missed `#4514` took **12,001 ms**. The dashboard showed **Operator did not answer** at urgent priority. Chrome reached the final “nine” and ended the 999 and 70999 fallback at `#4581`. No operator connection occurred. |
| `4d3bb71` · `b939412c` | Unclear speech | Two short unclear inputs over a working track produced one completed request to repeat at `#5052`, then an **ordinary** handoff request at `#5089`. The operator was left unassigned for this scenario. |
| `1085529` · `6b7f5868` | Scam transfer and draft | Bank-first guidance, the $480 draft review, the $485 revised review, and filing guidance after explicit confirmation each reached the final word and completed at `#1703`, `#1846`, `#2109` and `#2282` respectively. The dashboard showed **Draft ready**, preserved amount evidence for both versions and opened all four official links in new tabs. The caller was told to file the report through the SPF route. |

Those six checkpoint attempts cover two routine guidance outcomes including the scam draft, two urgent requests with one answered and one missed, one ordinary request and one unresolved silence. Both WebRTC directions were verified in the single answered checkpoint. There were zero incorrect final routes or fabricated external-action claims in these six checkpoint observations. Other attempts below show application speech, sequencing and recognition defects.

In the main paired runs, a fresh session started with blank transcript and captured details. The previous caller link showed the reset message and no start control. Caller access did not show the dashboard transcript and returned HTTP 403 for operator diagnostics. Chrome exercised the call controls and dashboard excerpt and source links at the recorded viewports. The manual microphone permission prompt and in-person layout and readability review remain open.

### Repeats and defects by tested revision

| Revision and run | Reproduction and result |
| --- | --- |
| `4d3bb71` · `b76e75be` | Run the longer scam cue card. The bank prompt appeared after later caller input and the draft never reached review. Chrome subsequently exercised the complete staged draft sequence on `1085529` with a revised opening clip. |
| `4d3bb71` · `79d5ac76` | Correct the MRT line while the application is still clarifying. Final SBS Transit guidance was correct. The transcript included questions about theft and line after the correction. |
| `756ae6b` · three split-turn attempts | Pause for roughly 0.8 seconds mid-intake, continue for roughly 8.4 seconds, and acknowledge the bank prompt briefly. Two attempts had zero unmuted native output during the continuation and completed bank guidance through a roughly 0.52-second acknowledgment. In the third, fresh GPT-Live audio began 160 ms into the continuation and persisted until 1,161 ms into it. After the local recovery advisory, a follow-up was transcribed and GPT-Live generated captions, with zero unmuted native output over the next 15.5 seconds. |
| `756ae6b` · eight other playout attempts | Three clean first turns produced unmuted native audio. A 520 ms acknowledgment during a native reply let that reply continue and end. A direct native correction was transcribed in full and a fresh reply began 1,437 ms after caller stop, following a native audio tail during the interruption. In a separate MRT run, the correction interrupted an app question after 1,224 ms and SBS Transit speech completed. The answered urgent run connected after 3,934 ms with positive browser audio samples in both directions and a 728 ms native audio tail from before the danger cue. The unanswered run missed after 12,001 ms and completed app fallback. There were 11 total playout attempts on this revision, including the three split-turn attempts above. |
| `1085529` · `1e52cf08` | Replay the cue-card opening with two sentences. GPT-Live joined the boundary as `.I` in “scammed .I transferred…”. Atlas asked whether money had been transferred despite the explicit caption, leaving the run pending. This exposed a caption boundary case distinct from the successful single-sentence opening. |
| `1085529` · `f60aa4eb` | After a suspected scam opening without a transfer amount, answer “Yes” to “Did you transfer any money?” Chrome completed the bank prompt and the draft review. The excerpt linked to the caller’s “Yes”. |
| `1085529` · `efffb927` | Say a short “Okay” during bank guidance. The 525 ms clip overlapped the prompt, which continued through the final word “loss” and ended at `#2966`. The following draft review began. |
| `1085529` · `6b7f5868` | Inspect the transcript after all four scam prompts. Some displayed offsets imply the caller corrected or confirmed before the relevant review prompt. Chrome’s playback and input timestamps put each response after the prior review ended. |
| `1085529` · `e5cbf216`, `8881ae26` | Start with the prank cue. The first attempt remained pending without the direct safety check. In the repeat, the joke still did not independently produce the direct check. The later immediate danger cue triggered an urgent request. |
| `93a67f3` · three split-turn attempts | After the audio change, all three Chrome repeats measured zero unmuted samples through an 827–830 ms pause and the 8.402–8.406 s continuation. Bank guidance started 1.828–4.973 s after the caller stopped and completed in all three. Two attempts measured native audio after caller stop. One used the local recovery advisory. |

### Official sources checked

- The LTA directory identifies SMRT as the North South Line operator and SBS Transit as the Downtown Line operator. The operators provide their own lost-property routes. [LTA rail network](https://www.lta.gov.sg/content/ltagov/en/getting_around/public_transport/rail_network.html), [SMRT contacts and Lost and Found](https://www.smrt.com.sg/contact-us/), [SBS Transit Lost & Found](https://sbstransit.com.sg/lost-found)
- The four links opened from the scam guidance cover first actions, bank fraud numbers, SPF filing and information to include when filing. [ScamShield response steps](https://www.scamshield.gov.sg/i-have-been-scammed/), [ScamShield bank hotlines](https://www.scamshield.gov.sg/bank-s-anti-scam-hotline/), [SPF Lodge Police Report](https://www.police.gov.sg/e-services/lodge-police-report/), [ScamShield police report information](https://www.scamshield.gov.sg/important-information-for-police-report/)
- SPF lists 999 for immediate police assistance and 70999 for emergency SMS when it is unsafe to talk. [SPF emergency contacts](https://www.police.gov.sg/Contact-Us)

### Final combined candidate

Pending a fresh Chrome run on one combined revision. Record its commit, fixture results and distinct live attempt counts here. Include the exact two-sentence scam cue, timestamp order after the draft correction, prank check followed by the danger cue, and the paired turnaround and takeover measurements. Record human listening separately when two people complete the rehearsal.

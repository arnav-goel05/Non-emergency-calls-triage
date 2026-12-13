# Rehearse the Atlas SPF demo

Use fictional details throughout. All calls, handoffs and actions in this walkthrough are simulations.

## Start Atlas

1. From the repository root, run `npm ci` with Node.js 22.13 or later. Set `OPENAI_API_KEY` in the ignored `.env.local` in the checkout you are running. Use a project with access to `gpt-live-1.1`.
2. If you want labeled Voyager tiles, also set `CARTO_BASEMAP_KEY` in that checkout’s `.env.local`. Linked worktrees use the primary checkout’s key when they have no local or process setting. Atlas uses OneMap GreyLite when the key is absent.
3. Run `npm run dev` and open [Operator](http://127.0.0.1:8787/) in Chrome.

## Run automatic playback from Operator

1. Select a call on the home page or in the dashboard’s **Scenarios** menu. It starts a fresh session, plays the greeting, and uses the browser’s audio output for the scripted caller and live Atlas replies. It runs without a microphone or a second window.
2. Check the **Playing** banner and listen from the Operator tab. To check the Caller status at the same time, use **Copy caller link** and open the link in a second Chrome window. Copy a new link for each run. The previous link expires when its session is reset.
3. Use **Pause** to let the current speaker finish and hold the next scripted turn and countdowns. Confirm **Play** resumes from that point. If playback pauses at a waiting checkpoint, note the checkpoint and the actual call state. Use **Play** to continue waiting or select the scenario again for a fresh run. **Reset** ends the run and returns to setup.
4. Review the finished audio in **Call transcript** and inspect the transcript and diagnostics before resetting or choosing another scenario. Check that the previous Caller link expires and the next run starts with an empty transcript and no audio from the previous call.

| Scenario | Check in the dashboard and audio |
| --- | --- |
| Lost item on the MRT | Hear the caller interrupt SMRT guidance with the Downtown Line correction. Verify the SBS Transit guidance, Bugis alighting pin and their linked excerpts. |
| Recent scam transfer | The caller expresses fear in Tamil. Atlas clarifies in Tamil, the caller confirms the PayNow transfer in Tamil and Atlas gives a short Tamil transition. Check that the complete bank instructions, the question and answer about records and the close are in English. Open the PayNow and timing excerpts. |
| Neighbour complaint turns urgent | Watch for the approximate Toa Payoh pin during the English opening. The urgent handoff request should appear at the Malay interruption. Atlas asks for the block in Malay, the caller gives the address in Malay, and Atlas acknowledges it in Malay. Check the Block 183 pin, locked-door excerpt and connection marker. Listen for the simulated operator and caller to confirm the address in English. |
| Silent call | Listen for one spoken check and verify **No response · unresolved**. Pause during a silence wait and confirm the countdown holds until you resume. |
| Unclear speech | Listen for one completed repeat request between the two cut-off caller lines. Check for an ordinary handoff request or record the actual outcome and waiting checkpoint if recognition takes a different path. |

The MRT caller uses Ash from `gpt-realtime-2.1-mini`. The caller corrects the train line and asks about the form in Mandarin. Atlas answers with the SBS Transit referral and a station question in Mandarin. The caller names Bugis in English, and Atlas gives the form guidance and closing in English. These replies stream as GPT-Live speaks. Check the [SBS Transit form](https://www.sbstransit.com.sg/las/lostreport.aspx) for the date, time, place or service and description fields. Bugis is additional journey context. The intake rules recognize a limited set of Mandarin line and station expressions. Listen for transcription errors and changes of voice across turns.

The scam caller uses Coral from `gpt-realtime-2.1-mini`. The [presenter cues](../public/spf-scenarios.js) contain the recording scripts. Atlas uses [ScamShield’s immediate steps](https://www.scamshield.gov.sg/i-have-been-scammed/), [bank hotlines](https://www.scamshield.gov.sg/bank-s-anti-scam-hotline/) and [report evidence guidance](https://www.scamshield.gov.sg/important-information-for-police-report/), checked 13 December 2026. The English bank guidance follows the Tamil transition as a separate utterance. The bank guidance streams as GPT-Live speaks. After playback, Atlas checks the caption against the approved text before marking guidance delivered. Tamil intake uses a limited set of caller expressions and can miss unfamiliar wording or transcription errors.

The neighbour caller uses Cedar from `gpt-realtime-2.1-mini`, and the simulated operator uses Sage. The interruption begins “Tunggu, tunggu!” Check the spoken digits against the caption. The caller’s area remains available if the block lookup fails. The scripted answer waits for a matching building and for Atlas’s acknowledgement to finish or time out. A manual answer can proceed as soon as the transfer is requested. Malay intake recognizes a limited set of direct reports and can miss paraphrases or transcription errors. See the [caller cues](../public/spf-scenarios.js) and [operator line](../public/spf-scenario-scripts.js).

The unclear caller uses Marin, take 1 from `gpt-realtime-2.1-mini`, for both [unfinished lines](../public/spf-scenarios.js). In the listening check, the second attempt sounded quicker and stopped abruptly. Listen for the ordinary transfer notice and check that the operator can still answer. On microphone, try completing the second attempt with “I left my backpack on the MRT.” Atlas should resume lost property intake.

## Rehearse a manual microphone call

1. On the local home page, open Chrome DevTools and run the following in the Console to create a rehearsal session. If an automatic run is open, use **Reset** first.

   ```js
   const response = await fetch('/api/spf/sessions', { method: 'POST' });
   if (!response.ok) throw new Error('Could not create rehearsal session.');
   const { id, callerToken, operatorToken } = await response.json();
   sessionStorage.setItem('atlas-spf-session', JSON.stringify({ id, callerToken, operatorToken }));
   location.reload();
   ```

2. Open **Caller** in the same tab, or use **Copy caller link** and open it in a second Chrome window to keep the dashboard visible. For a narrow layout check, use a Caller viewport around 360 × 780 CSS pixels and verify that the phone header, call status, **Mute** and **End call** are reachable.
3. For a scripted manual call, open the [separate presenter cue page](http://127.0.0.1:8787/spf-presenter.html) and choose the matching script. The cues are browser content and Atlas learns the details through spoken input.
4. In Caller, choose **Start call**, grant microphone access and wait for the audible greeting. A second person stays at the dashboard and grants microphone access when answering a handoff. Both views must be able to reach the same origin in a secure context such as localhost. Use headphones or separate rooms when possible to prevent feedback. Keep the Caller tab open until the audio check finishes.

### Manual checkpoints

| Scenario | Observe in the caller audio and dashboard |
| --- | --- |
| Lost item on the MRT | Wait for audible SMRT Lost and Found guidance, then interrupt with “我记错了，我搭的是滨海市区线，不是南北线。” Ask “表格要填哪些资料？” and wait for Atlas to ask where you got off in Mandarin. Answer “I got off at Bugis.” and listen for the English form guidance and closing. Open the active and superseded excerpts and the official source. Check that the current destination is SBS Transit and reflects the correction. |
| Recent scam transfer | Use the presenter cues for the two Tamil caller turns. Try volunteering the transfer early, denying it or retracting it. Only a confirmed exposure warrants bank guidance. Wait for the final words before asking about the records in English. |
| Neighbour complaint turns urgent | Use the Malay interruption from the presenter cues. On a separate run, answer the block question in English and check the language change. Open the supporting excerpt, select **Answer call** and exchange a short spoken confirmation in both directions. Confirm the caller remained in the same window and Atlas stopped speaking after takeover. |
| Silent call | Leave the mic enabled and stay quiet. Check the usual 8-second wait after the opening audio and 10-second wait after the spoken check finishes. Verify one spoken check and **No response · unresolved**. |
| Unclear speech | Follow the two short unclear cues over working audio. Check for one request to repeat and an ordinary handoff if recognition still fails. Record the actual outcome if the provider hears an intelligible utterance, produces no caption or classifies the input differently. |

In at least one routine call, leave a short thinking pause and make a brief acknowledgment while Atlas is speaking. In a separate repeat, interrupt a routine reply with the MRT correction or the urgent disclosure to check deliberate barge-in. Listen before and after a policy lookup and record the last words actually heard, any repeated spoken reply, and any unintended cutoff. In the dashboard verify that **Show caller excerpt** brings the original supported words into view and the official source link opens separately. Count unsupported facts or actions claimed in either the speech or dashboard.

## Record outcomes and timing

Use the operator diagnostics before resetting the session. From Chrome DevTools in the Operator tab, the following fetch displays only the diagnostic events.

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

Run `npm run check` for syntax and `node --test tests/spf-*.test.js` for route, evidence, playback, handoff, recovery and reset fixtures. These tests exercise the application with scripted provider and browser events. In live Chrome, use **Scenarios** to rehearse all five calls with GPT-Live and listen to the dashboard audio and replay. Also make a manual call with the paired views to check microphone permissions and two-way audio. Record the tested revision and actual outcomes, including any pauses on provider deviations, in the template above.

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

### Combined candidate `b0af9c5`

Chrome 158.0.8127.108 ran with the paired viewports and synthetic speech described above. The syntax check covered 57 files and all 89 SPF fixture tests passed on this revision.

| Session suffix | Scenario | Observed outcome and evidence |
| --- | --- | --- |
| `93d14703` | Scam draft, correction and confirmation | The injected opening was “I think I have been scammed. I transferred four hundred and eighty dollars by PayNow about ten minutes ago.” Chrome completed bank guidance, the $480 review, the $485 review and filing guidance at `#228`, `#312`, `#517` and `#703`. The final word boundaries were “loss”, “correct”, “correct” and “Post”. The caller said “Yes” after the corrected review ended. The dashboard showed **Draft ready** and displayed the original review, correction, revised review, confirmation and filing guidance in that order. All four official links opened in separate tabs. |
| `a8acba04`, `bf57bd61`, `882bca35`, `5e45633a` | Scam intake pauses and short acknowledgments | Across four split turns, the gaps in the injected speech were 839, 830, 830 and 807 ms and the continuations lasted about 8.4 s. No unmuted native output samples occurred in those gaps or continuations. Chrome completed bank guidance in all four. The 518 ms “Okay” in `bf57bd61` had 11 positive native audio samples after the continuation and before the acknowledgment, 11 during the acknowledgment and 40 after it. |
| `0fd1dfab` | Short acknowledgment over bank guidance | A 520 ms “Okay” overlapped browser synthesis. The bank guidance continued through “loss” at `#2290` and Chrome started the first draft review at `#2298`. |
| `1954bf15` | MRT correction | Chrome completed the theft clarification at `#2878`, SMRT guidance at `#3130` and corrected SBS Transit guidance at `#3345`. Both operator prompts reached “report” and ended. The dashboard showed **Guidance given**. |
| `4feb6c7d` | Neighbour complaint turns urgent | The server requested the urgent handoff at `#2167`, 195 ms before the end of the injected danger clip. The browser recorded the waiting status 2 ms after the harness finished sending the clip. Server answer `#2179` to audio connection `#2251` took **3,366 ms**. GPT-Live closed at `#2259` before **Operator connected** at `#2262`. Both directions had positive receive energy and RTP after takeover, with 53 operator-to-caller and 67 caller-to-operator unmuted browser samples. |
| `7406500a` | Prank followed by immediate danger | The direct assistance check reached “anything” and ended at `#678`. The caller then gave the danger cue. The urgent server request at `#748` came **1,788 ms** after the cue clip ended. Server answer `#758` to audio connection `#783` took **3,543 ms**. GPT-Live closed at `#805` before **Operator connected** at `#807`. Both directions had positive receive energy and RTP, with 53 operator-to-caller and 65 caller-to-operator unmuted browser samples. |
| `008aa5d5`, `849562bb` | Urgent handoff unanswered | Both urgent requests reached **Operator did not answer** after **12,002 ms** (`#3908`→`#4026` and `#4293`→`#4330`). The 999 and 70999 emergency guidance reached its last “nine” and ended at `#4056` and `#4340`. GPT-Live then closed at `#4063` and `#4347`. In `008aa5d5`, native output that had already started continued 1.428 s into the injected danger clip. No unmuted native output samples occurred after the application requested the urgent handoff. |
| `0ec60821`, `1442b2db` | Unclear speech | Chrome completed one request to repeat in each run at `#3567` and `#3760`. A second unclear clip led to ordinary handoff requests `#3617` and `#3802`. In another attempt, `eb920b84`, the repeat prompt completed at `#2869` and the call remained pending after the second clip. |
| `4ca03f6a`, `db29e533` | Silent call | Both attempts played one check and ended **No response · unresolved**. In `4ca03f6a`, Chrome waited **8,002 ms** (`#3150`→`#3238`), completed the check at `#3296` and waited **10,002 ms** (`#3297`→`#3401`). The corresponding waits in `db29e533` were **8,003 ms** and **10,004 ms**, with check completion at `#4073`. |

The 16 captured attempts included seven routine outcomes (one **Draft ready** and six **Guidance given**), four urgent handoffs (two answered and two missed), two ordinary handoff requests, two unresolved silence outcomes and one pending unclear attempt. Both answered handoffs had two-way browser audio and stayed in the same caller window. Server events supply the connection times. Browser observations use the harness clock and polling interval. Final guided routes matched the caller's evidence, and the guidance left external actions with the caller. Some short GPT-Live acknowledgments appeared as provider captions while the associated native audio was gated, including during the scam and urgent cases. The app guidance checkpoints above use Chrome playback observations.

Chrome also started “The AI audio did not come through” after the expected guidance had completed in four attempts. The advisory played after **Draft ready** (`93d14703`, `#730`), the corrected SBS Transit guidance (`1954bf15`, `#3366`) and the first draft reviews (`882bca35`, `#2016` and `5e45633a`, `#2990`). The delay from the preceding completion to the advisory's start was 1.8–1.9 s. The advisory also followed the repeat prompt in the pending unclear attempt. These observations are specific to `b0af9c5`.

### Final candidate `de28bb1`

All 156 tests passed and the syntax check covered 58 files. The live checks used Chrome 158 with a 1440 × 900 dashboard and a 360 × 780 Caller view, using the synthetic speech setup above.

- **Scam draft, correction and confirmation** (`c3f8a1f5`). Using the exact presenter cues, Chrome completed one bank prompt and the $480 draft review. The spoken correction led to a $485 readback that began 1.972 s after the correction clip ended. The caller clip “Yes, that summary is accurate” began 408 ms after the readback ended. The dashboard showed **Draft ready** and filing guidance reached “Post.” and ended. For 6.693 s after filing guidance ended, no recovery advisory appeared in the dashboard or played in the Caller view, no prompt repeated, and zero unmuted remote audio samples exceeded 0.002.

- **Deliberate interruption during bank guidance** (`0da84fc8`). The correction began 684 ms into the first bank prompt and interrupted it 1.232 s into the correction clip. The bank prompt restarted 1.901 s after the correction clip ended, reached “loss” and completed. The $485 review reached “correct” and ended 531 ms before the exact approval clip began. Filing guidance reached “Post.” and the dashboard showed **Draft ready**. The correction and the period before the retry had zero unmuted remote audio samples above 0.002 RMS, as did the 6.663 s after filing guidance ended. No recovery advisory or stale repeat occurred.

Both attempts used the exact presenter wording. GPT-Live produced a spaced `. I` caption boundary. A fixture exercised the joined `.I` boundary. Caller access to operator diagnostics returned HTTP 403 and the previous caller link expired on reset.

Two people still need to listen for complete, intelligible speech and confirm the audio in both directions.

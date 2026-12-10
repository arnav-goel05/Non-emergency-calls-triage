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

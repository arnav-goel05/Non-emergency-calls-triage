# Atlas — Singapore Police Force (SPF) intake demo

## SPF non-emergency intake on GPT-Live

Run `npm ci`, set `OPENAI_API_KEY` in the ignored `.env.local` with access to `gpt-live-1.1`, and start the server with `npm run dev`. Open [Atlas](http://127.0.0.1:8787/) in Chrome. Use fictional details for all calls.

- For automatic playback, choose one of the five calls in **Scenarios**. The call starts on the **Operator** dashboard and plays the AI-generated caller clips and Atlas’s live replies through the browser’s audio output. The caller clips use OpenAI’s `gpt-realtime-2.1-mini` with Marin. No microphone is needed. Use **Pause** and **Play** to hold and resume the run. Select the scenario again for a fresh call. To see the scenario status in a second window, use **Copy caller link** and open the link there.
- For a manual call, choose **Start demo session** on the setup screen, then open **Caller** or use **Copy caller link** for a second window. In Caller, click **Start call**, grant microphone access and wait for the spoken greeting. For a scripted manual rehearsal, open the [separate presenter cue page](http://127.0.0.1:8787/spf-presenter.html).

The **Operator** view displays speaker-separated excerpts during the call. After a completed intake, **Call transcript** can replay the recording and seek to recorded statements. The recording requires operator access. **Reset** on the scenario banner or a new selection in **Scenarios** discards the temporary recording.

GPT-Live 1.1 speaks every Atlas line. The server uses caller evidence and the triage rules to supply the next question, an official referral, or a verified answer. GPT-Live phrases routine replies naturally. The browser checks and buffers the greeting, any manual scam draft readbacks, and emergency fallback before releasing their Live audio. If verification or the voice connection fails, the app reports the failure and shows any available guidance in the dashboard. The recording includes the caller, Atlas audio played to the caller, and the simulated operator after takeover.

New intake paths use the same speech flow. Keep evidence, urgency, mandatory steps, and official referrals in the server policy. Send a brief intake objective or the verified answer through the policy's speech queue. Add source-backed answers for recurring follow-ups in [the guidance catalogue](server/spf-voice-guidance.js). Atlas can explain a lookup gap or offer the demo operator.

WebRTC carries audio between the caller and OpenAI. The server connects to GPT-Live for transcript events with session storage disabled. Atlas keeps call transcripts in memory. Its SQLite diagnostics record identifiers, statuses and timings. The session's operator token is required to read them at `/api/spf/sessions/<sessionId>/diagnostics`. Atlas resolves confirmed map locations from local Singapore data when it can. Specific addresses or MRT stations that require an external lookup may be sent to OpenStreetMap Nominatim. SPF lookup results are kept in the current session projection.

Use the [SPF rehearsal guide](docs/spf-rehearsal.md) to check automatic playback, rehearse a manual call and record live outcomes. Run `node --test tests/spf-*.test.js` for scripted provider and application checks.

The dashboard shows a Singapore basemap for orientation. In **Lost item on the MRT**, Bugis appears as the caller’s alighting station and the pin links to their transcript. In **Neighbour complaint turns urgent**, watch the incident marker move from an approximate area to a building pin. Select the captured address to highlight what the caller said, then listen for the simulated operator to read the plotted address back after handoff. Set `CARTO_BASEMAP_KEY` in `.env.local` and restart Atlas to use labeled Voyager. Use a [CARTO Basemaps key](https://carto.com/basemaps/apikey) restricted to the dashboard's host because the operator's browser sends it directly to CARTO. Linked Git worktrees also use the primary checkout’s key when they have no local or process setting. Atlas shows OneMap GreyLite when the key is absent.

## Verification

Use Node.js 22.13 or later.

```bash
npm run check
npm test
curl http://127.0.0.1:8787/api/health
```

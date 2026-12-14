# Atlas · Voice intake for Singapore police enquiries

Atlas is a simulated Singapore Police Force (SPF) non-emergency intake desk. A caller speaks with Atlas while a separate operator dashboard shows the live transcript, captured details, next steps, and relevant locations.

> **Simulation only.** Use fictional details. Atlas does not contact police, file reports, or dispatch responders.

## Atlas pitch video

[Watch the Atlas pitch (4:14, English captions)](https://raw.githubusercontent.com/arnav-goel05/Non-emergency-calls-triage/main/docs/demo/atlas-pitch-final.mp4)

Watch the caller switch to Mandarin and correct the MRT line, then see how an operator takes over an urgent call.

[Download the final MP4](docs/demo/atlas-pitch-final.mp4?raw=true).

[Desktop walkthrough](#desktop-walkthrough) · [Run locally](#run-locally) · [Demo scenarios](#demo-scenarios) · [How it works](#how-it-works)

![Atlas desktop operator dashboard showing the MRT scenario, the Bugis alighting pin, call replay, and the corrected train line](docs/screenshots/desktop-operator.png)

*Operator view after the MRT call. The map shows Bugis as the caller’s alighting station, and the captured details preserve the original train line alongside the correction.*

## Desktop walkthrough

### Live voice and corrections

Atlas replies in GPT-Live 1.1. Callers can interrupt an answer, correct a detail, or ask a follow-up. In the MRT scenario, correcting the train line from North South to Downtown changes the referral from SMRT to SBS Transit. The operator can open the original and corrected excerpts from **Captured details**.

For a microphone call, switch to **Caller** or open a separate window with **Copy caller link**. The operator dashboard follows the same call.

![Atlas Caller view on desktop with the simulation disclosure and Start call button](docs/screenshots/desktop-caller.png)

### Evidence, next steps, and replay

**Captured details** links key facts to the words that support them. **Next steps** shows guidance, whether it was played, and numbered links to official references. In the scam scenario, Atlas confirms the transfer, gives bank-first guidance, and answers the caller’s question about the records they should keep.

After a call, the operator can play the recording, seek with the waveform, and jump to audio from timestamped transcript entries when matching audio is available.

![Atlas desktop scam review showing PayNow evidence, source-linked next steps, and the call replay waveform](docs/screenshots/desktop-scam-guidance.png)

### Map updates and urgent handoff

When a routine complaint becomes urgent, the operator can take over on the same call. In the neighbour scenario, the map narrows from an approximate Toa Payoh area to Block 183. Select the pin to highlight the caller’s address in the transcript. After both audio receivers connect, the simulated operator reads back the address in Malay.

![Atlas desktop urgent call showing the confirmed Block 183 map pin, linked caller evidence, and the handoff outcome](docs/screenshots/desktop-handoff.png)

## Demo scenarios

Pick a scenario from the home page or the dashboard’s **Scenarios** menu. The prerecorded caller uses OpenAI’s `gpt-realtime-2.1-mini` with Ash for the MRT call, Coral for the scam call, Cedar for the neighbour and Marin for the unclear call. Sage voices the simulated operator. Atlas generates its replies live. The replays run without a microphone.

![Atlas desktop scenario picker showing all five built-in calls](docs/screenshots/desktop-scenarios.png)

| Scenario | What to watch for |
| --- | --- |
| **Lost item on the MRT** | The caller interrupts SMRT guidance in Mandarin. Atlas switches to Mandarin, refers the caller to SBS Transit and asks where he got off. Bugis appears as an alighting station. |
| **Recent scam transfer** | Atlas clarifies in Tamil, records the PayNow timing, introduces the verified English bank instructions and answers the records question in Tamil. |
| **Neighbour complaint turns urgent** | The call opens in English. The caller reports danger and gives the block in Malay. Atlas requests an urgent handoff, asks for the block and acknowledges the address in Malay. The simulated operator and caller confirm the address in English. |
| **Silent call** | Atlas checks whether the caller is still there, then records the call as unresolved if silence continues. |
| **Unclear speech** | Atlas asks the caller to repeat and can request ordinary operator assistance if speech remains unclear. |

## Run locally

Use Node.js 22.13 or later and Chrome.

1. Run `npm ci`.
2. Copy `.env.example` to `.env.local` and set `OPENAI_API_KEY` using a project with access to `gpt-live-1.1`.
3. Run `npm run dev` and open [Atlas](http://127.0.0.1:8787/).
4. Choose a scenario on the home page.

Set `CARTO_BASEMAP_KEY` for labeled Voyager tiles. Atlas uses OneMap GreyLite by default. Restrict any [CARTO Basemaps key](https://carto.com/basemaps/apikey) to the dashboard host because the browser sends it directly to CARTO. For presenter cues and manual checks, see the [rehearsal guide](docs/spf-rehearsal.md).

## Deploy to Render

Use the [Render deployment link](https://render.com/deploy?repo=https%3A%2F%2Fgithub.com%2Farnav-goel05%2FNon-emergency-calls-triage) to create a free Node.js web service in Singapore from [the Blueprint](render.yaml). Enter `OPENAI_API_KEY` when Render prompts for it. When the deployment is live, open the service's HTTPS URL and pick a scenario on the home page.

The free service sleeps after 15 minutes of inactivity and can take about a minute to wake. Calls, recordings, and local diagnostics are temporary and are cleared on restart. [Render free tier](https://render.com/docs/free)

## How it works

- **Voice.** WebRTC connects the caller to GPT-Live. The server supplies the next intake objective or verified guidance. GPT-Live phrases the reply and speaks it. The browser streams replies as GPT-Live speaks. For readouts with fixed wording, it checks the final caption against the approved text before marking the guidance as delivered.
- **Triage.** Server policy tracks caller evidence, corrections, missing details, and urgency. See the [triage guide](docs/spf-triage-guide.md) and [guidance catalogue](server/spf-voice-guidance.js) for the rules and sourced answers used by the app.
- **Locations.** The dashboard resolves Singapore locations from local data when possible. Some address or MRT lookups use OpenStreetMap Nominatim.
- **Session data.** The app keeps transcripts and recordings in memory. SQLite diagnostics record event identifiers, statuses, and timings. OpenAI session storage is disabled for GPT-Live. Only the operator can access the call recording and diagnostics. Starting another scenario or resetting discards the current recording.

## Verification

```bash
npm run check
npm test
curl http://127.0.0.1:8787/api/health
```

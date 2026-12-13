# Atlas multilingual voice acceptance · 13–14 December 2026 SGT

**Partial local acceptance through `c1d7ef4`.** All five scenarios reached their intended outcome at least once across multiple revisions. Duration targets were optional. The quality assessment focuses on what callers heard and how Atlas responded. Long mid-conversation silences, inconsistent delivery and missed replies to unfamiliar wording remain concerns. The final revision passed offline checks only. No single build has full live sign-off.

## Ticket results

Pass applies only to the stated check. Partial indicates a defect or missing observation.

| Ticket | Result | Evidence and limit |
| --- | --- | --- |
| 01 · English delivery | Partial | At `faaa125` the interrupted offer stopped and only the evidence answer followed. “I hear you” repeated and one admission of fear drew silence. A consistent local accent was hard to hear. |
| 02 · English equivalents | Partial | Original and English turns, evidence, focus and delayed updates worked in the checked views. Live translations sometimes changed tense or meaning. |
| 03 · Speech observations | Partial | A caller pause appeared in live use. Both speakers passed controlled gap tests. No spontaneous Atlas pause was verified. Only **Long pause** has sufficient support. |
| 04 · Tamil transfer | Partial | Completed on retry with verified English bank wording. An unfamiliar Tamil admission failed on the microphone path. |
| 05 · Mandarin MRT | Partial | The corrected destination, evidence and Bugis pin worked in the scenario. A microphone referral was interrupted before playback. |
| 06 · Malay interruption | Partial | Urgent request, block pin and simulated readback worked. One recheck missed the locked-door fact. |
| 07 · Handoff context | Pass in controlled Chrome | Language and supported Speech rows linked to caller evidence. Answer stayed usable with analysis unavailable. Synthetic peers exercised connection, failure and reset. Physical two-way audio remains unverified. |
| 08 · Recovery | Pass in the two live scenarios | One patient check or repeat, then the expected outcome. No invented facts or urgency. |
| 09 · Combined acceptance | Partial | Automated checks and controlled layout checks passed. Live follow-ups, microphone hardware and independent language review remain incomplete. |

## What was heard

Scenario runs used headless Chrome 158.0.8127.109 on macOS at 1440 × 1000 and Node 24.22.3. GPT-Live 1.1 generated Atlas speech over WebRTC with the default voice. Other voices were prerecorded synthetic takes from `gpt-realtime-2.1-mini`. Durations are replay lengths. AI listening to replay and excerpts cannot certify speaker output, accent or fluency.

| Scenario and revision | Seconds and voices | Listening and operator findings |
| --- | --- | --- |
| Recent scam transfer · `1a7ab15` | 111.925 · Coral 1 | The first attempt stalled after the system logged playback of a captioned Tamil clarification. No replay was available to confirm what was audible. On retry the caller sounded hesitant, frightened, then steadier. Atlas acknowledged softly and clarified once. Fear left transfer unknown. Tamil confirmation supplied PayNow and about ten minutes ago. A 17.5 s quiet gap preceded the Tamil transition and exact English readout. Records guidance followed another 13.4 s gap, then the call closed in English. Claimed bank identity was blank. |
| Lost item on the MRT · `1a7ab15`, then `2fc8434` | 173.488, 165.584 · Ash 1, 2, 3 | Distracted opening, emphatic correction and relieved English close. Timbre shifted. “等一下” cut off Atlas at “SMRT”. The caption continued beyond the audio with a cutoff warning. A rejected generation and retry left 47.2 s quiet. On recheck the Mandarin lines passed first try, still with 24.5 s quiet after correction. SBS Transit replaced SMRT, with no claim of filing. The old and new lines linked separately. Bugis was the sole alighting pin. Boarding stayed unknown. |
| Neighbour turns urgent · `1a7ab15`, then `3323557` | 54.565, 56.027 · Cedar 2, 7, 5 and operator Sage 1 | Irritation turned to lower, urgent Malay before a subdued confirmation. “Wait, wait” cut off the question. Request at 27.599 s in the first run preceded the block. The area pin became Block 183 before connection. Atlas gave the Malay notice and one block question. Both receivers unmuted before the simulated operator read the digits back. No further Atlas speech. The recheck restored both “Wait” words on translation seek at 24.660 s but missed the locked-door detail. |
| Silent · `1a7ab15` | 37.312 · Atlas only | Policy timers ran for 8.003 s before queuing one gentle check and 10.003 s after playback. The replay had about 15.04 s of quiet before the check, including provider delay, and 10.63 s after it. No filler, language inference, tag, transfer or facts. Review remained unresolved. |
| Unclear · `1a7ab15` | 30.389 · Marin 1 | Tentative “sorry ah”, one repeat request, then a breath and faster frustrated cutoff. Awkward sigh caption. Ordinary transfer notice and Answer available. Manual connection at 36.479 s left replay bytes unchanged four seconds later. |

A second AI listening pass covered all five completed replays end to end at normal speed, using the later MRT and neighbour runs. The interruptions sounded intentional. No recurring missing first syllable or stale continuation was audible. Similar voices sometimes made speaker changes hard to distinguish, especially in Tamil and during takeover. The MRT close sounded compressed. The 24.5 s wait after the correction sounded like a dropped call. Server events show 7.72 s from queue to speech request and 14.24 s from request to playback, including generation and verification. The cause remains unresolved.

The completed scam readout matched “Call your bank immediately using its official fraud hotline. Ask them to secure your account and stop any further loss.” Delivery followed playout. No approved all-Tamil version was available. The two visible ScamShield links covered response and hotlines. The [rehearsal guide](spf-rehearsal.md) lists the records source. MRT linked SBS Transit and LTA. The urgent request carried SPF Contact-Us metadata without a final dashboard link. Checks used project guidance and link destinations without independently revalidating websites.

## Microphone path and follow-ups

Prepared fictional lines from macOS Samantha, Vani, Tingting and Amira entered the live microphone path through Chrome Web Audio, with a separate operator page. No caption injection, spontaneous human conversations or physical microphones.

- **English and Tamil, `1a7ab15`.** “Er, sorry ah” led to an operator offer. A clear backpack report resumed intake and a later English rail correction superseded the old line. A Tamil transfer appeared correctly in English but triggered no bank step. Switching back to English for the admission produced the facts and audible guidance, losing “about” in the timing. Reset during pending translation left the replacement empty and the prior session and replay inaccessible.
- **Mandarin and Malay, `1a7ab15` and `3005679`.** Initial switches stalled for over 39 s. The Mandarin rerun retained no theft, Downtown Line and Bugis. A subsequent English question cut off the pending referral at 84.905 s and received English form guidance. Malay complaint wording joined to a language request still stalled.
- **Malay, `20f1a4e`.** The next run asked about safety and audibly gave routine mediation options in Malay and English after explicit denial of danger. Both replies showed temporary verification warnings. The captioned goodbye was silent through the harness timeout.
- **Malay farewell, `87b2920`.** After switching back to English, the caller thanked Atlas. A 7.706 s silence preceded one audible “You’re welcome. Take care.” Raw captions showed two farewells, review showed one. The earlier temporary verification warnings persisted during intake and advice. Tests at `c8341d1` also cover duplicate farewells in lost property and scam calls and callers declining an operator.
- **Offline rechecks, `9a20e40`.** Eight captured inputs retained expected evidence, including the Tamil payment and locked-door statement. All 30 checked excerpts occurred in caller turns. Six Malay qualification cases now withheld safety and mediation, and four uncertain Mandarin denials prompted clarification. Withholding a decision alone does not prove an audible reply. The Mandarin retry guard rejected the wrong prefix and accepted valid prefixes in fixtures. Its live retry latency after the change remains unknown.
- **Operator requests, `c1d7ef4`.** At `c8341d1`, six additional phrases including “I don’t, um, need an operator” and “He told me to speak to an operator” incorrectly requested an operator. Independent offline checks verified the fix for all six at `c1d7ef4`. Across 12 probes, ten nonrequests caused no handoff, a genuine correction entered ordinary waiting and an urgent disclosure after a refusal entered urgent waiting. These checks cover routing decisions only.

## Operator view and replay

Live reviews showed English under six Tamil or mixed turns, six Mandarin turns and five Malay turns including the simulated operator. English-only turns remained single. Original caller spans supported highlights, including superseded values and map pins. The live MRT translation asked which station the caller **was getting off at** instead of **got off at**. Three follow-up samples and the `4503711` instruction test supported the correction. They cannot establish consistent live accuracy.

The [projection test](../tests/spf-translations.test.js) uses a mock glossary for all speakers, details, excerpts, prior values, location labels, notes, instructions, source titles, summaries and quotes. It verifies preservation of original text, offsets, IDs and URLs. This is fixture coverage, without a fluent audit of every state. Routing used original evidence independently of translations and [speech tags](spf-voice-observations.md).

At `9a20e40`, actual components at DPR 1 used a frozen shell, map, fonts and clock. Tamil and Mandarin matched the native PNGs. Desktop handoff and 390 px phone differed by 131,648 and 41,997 pixels, all inside the transcript. The extra **Operator requested** marker shifted later rows. Accounting for that marker alone produced zero differences on all four targets. The app retained it. One phone capture needed a retry to settle.

At 1440 and 320 px, Enter, translated click and Space sought to 40 → 46 → 40 s. Ordinary and rapid playback advanced after the seek queue fix. Synthetic audio checked controls only. Focus held, late translation shifted the reader at most 0.5 CSS px and long text wrapped. Simulated active dashboards also covered 390 px, connection failure at 320 px and Answer with unavailable analysis. The Bugis snapshot test centered and linked the pin at 1440 and 390 px with intercepted tiles.

## Timing, isolation and retention

Across 16 replies at `1a7ab15`, caller speech end to first logged playback ranged from 2.162 to 46.739 s. The first sound can be a filler. Tamil microphone translations appeared about 1.80–2.19 s after the complete source appeared. A Mandarin translation arrived after a later acknowledgement. Some live calls ran concurrently. These samples cannot predict typical latency.

A separate local HTTP test at `1a7ab15` used a fake speech provider and synthetic activity. Values below are milliseconds from complete transcript injection, one sample per condition.

| Enrichment | Scam speech instruction | Urgent instruction | Translation state | Pause tag |
| --- | ---: | ---: | --- | --- |
| Delayed | 927 | 7 | Ready at 2356 / 2352 | 2280 / 2260 |
| Failed | 861 | 4 | Unavailable at 652 / 653 | Absent |
| Disabled | 854 | 1 | Unavailable at 1 / 1 | Absent |

Both decisions were unchanged and preceded delayed enrichment. Only the operator saw annotations. This measures instruction issuance. Audible onset with forced live failures remains unmeasured.

A second operator token could not fetch the first call’s in-memory replay. Reset aborted pending work, invalidated old requests and freed partial upload capacity. Late results and a stale danger fragment left the other call unchanged. Real takeover stops recording before operator audio. The simulated exchange intentionally remains in replay. These checks cannot establish immediate heap erasure or provider deletion.

## Repeat locally

Run in each clean checkout, starting with `d84ec86`. No live credentials are needed for these checks.

```sh
npm ci
npm run check
npm test
node scripts/spf-triage-eval.mjs
git diff --check d84ec86
git diff --check d84ec86 HEAD
```

At `c1d7ef4`, all 68 files passed syntax checks and all 514 tests passed, up from 56 files and 337 tests at `d84ec86`. Both working tree and committed diff checks against the baseline passed. Coverage includes stale events, retry limits, disconnect, cancellation, pause and resume, scenario changes and reset. Offline results differed only by revision and timings. Both matched 17/17 flows, four urgent alerts and 39 fields with zero false, missed, unsupported or disputed results. Fourteen citations remained unavailable. No candidate model ran.

For live checks use `ATLAS_DB_PATH=:memory: npm run dev` with local provider credentials and follow the [five scenarios and paired microphone steps](spf-rehearsal.md). Live calls incur usage. Use fictional data only. Record revision, input, actual audible words, timestamps and failure paths before reset. Keep tokens and temporary captures out of version control. Reset sessions, stop test servers and remove temporary recordings and conversions after review. The local scratch harnesses and frozen image targets are outside the tracked repository. A clean checkout supports the automated checks and manual rehearsal above.

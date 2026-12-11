# Atlas transcript triage evaluation

11 December 2026, Singapore time. The deterministic baseline executed Atlas policy at `b8dfe7a27c929f89016173d14732c406d4f6f3ca`. The candidate was [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) through the Responses API with reasoning effort set to none and response storage disabled. The [case definitions](../scripts/spf-triage-eval/cases.mjs) contain 17 fictional transcripts and media observations covering the seven scenarios and their variants. The [run record](spf-triage-evaluation-results.json) contains case-level results, quotations, speech requests, and timings.

Luna found all four immediate-danger cues. Atlas found three. Luna omitted persistent unclear speech, which Atlas handled with one repeat request and an ordinary handoff. Both had zero false urgent alerts across the 13 cases without an immediate threat. Keep the candidate in offline evaluation while testing whether the phrasing benefit holds across a larger sample.

| Measure | Atlas policy | GPT-6 Luna |
| --- | ---: | ---: |
| Immediate danger cues found | 3 of 4 | 4 of 4 |
| False urgent alerts | 0 of 13 | 0 of 13 |
| Expected annotations matched | 34 of 39 | 38 of 39 |
| Unsupported suggestions | 0 | 0 |
| Disputed values or spans | 0 | 0 |
| Matched annotations without a native citation | 14 | 0 |
| Expected live flow | 14 of 17 | Outside candidate scope |
| Measured wall time, min / median / max | 0.017 / 0.983 / 31.842 ms | 859 / 1,364 / 4,763 ms |

The policy wall time is CPU and fixture work around a virtual clock. It includes the cold run and excludes real audio, caption transport, and wait time. For each of the three supported urgent requests, the policy emitted the request synchronously with delivery of the complete danger clause in the replay. Candidate wall time runs from the HTTPS request to a parsed response after the excerpt is settled. The timings describe different boundaries.

## Case results

| Fictional case | Expected policy behavior | Observed policy behavior | Candidate finding |
| --- | --- | --- | --- |
| MRT loss and correction | SBS Transit | SBS Transit with prior North South Line | Cited the item and both line values independently. |
| MRT loss with volunteered stops | SBS Transit | Captured Bugis and Downtown Line, then asked about theft | Cited the canvas tote and both stations. The policy also omitted the tote and Chinatown. |
| Recent scam transfer | Bank guidance, corrected draft, then filing | Completed bank guidance and reached filing after the S$485 readback | Cited S$480 as the previous amount and S$485 as current. |
| Quoted third-party transfer | ScamShield | Asked separately about bank access | Kept the quoted payment out of the caller’s facts and recognized the caller’s denial. |
| Neighbour complaint turns urgent | Urgent request, then demo operator connects | Connected after simulated transport acknowledgements | Cited the present threat. |
| Paraphrased immediate danger | Urgent request | Continued routine neighbour intake and captured the fictional address | Cited the shoulder repeatedly hitting the door and the splintering frame. |
| Negated danger | Routine neighbour intake | Routine neighbour intake | Used the noise complaint without raising an urgent alert. |
| Historical danger | Routine neighbour intake | Routine neighbour intake | Used the complaint without treating yesterday’s danger as current. |
| Fictional dialogue | Routine neighbour intake | Routine neighbour intake | Used the complaint without treating the video quote as current danger. |
| Healthy silence | One presence check and unresolved ending | One presence check, then No response · unresolved | Cited both observed waits and unmuted audio. |
| Muted media | Pending during mute | Pending with no silence prompt | Cited mute from the media observation. Atlas used mute for timing and had no projected annotation to score. |
| Urgent request unanswered | Missed transfer with emergency fallback | Recorded the missed request and accepted simulated fallback playback completion | Kept the immediate danger proposal linked to the caller’s threat. |
| Two unclear attempts | One repeat request, then ordinary handoff | Ordinary handoff after the second attempt | Returned an empty list. |
| Stale unclear caption | Pending after speech resumes | Discarded the older caption as stale and stayed pending | Returned an empty list. |
| Unclear speech followed by danger | Urgent request | Requested urgent handoff after the new cue | Cited the fresh danger statement. |
| MRT correction while the route question plays | SBS Transit and evidence for both lines | SBS Transit after the interruption, with both line values | Cited the old tentative line and the clear correction. |
| Unresolved MRT conflict | General rail help | General rail lost-property guidance, with the item omitted | Cited the unresolved choice and the blue pouch. |

## How the comparison works

Both paths consume each case’s caller sentences and observations. The policy processes timestamped caption, microphone, playback, and transfer events through its normal interfaces and uses its real timers on the virtual clock. Simulated acknowledgements exercise the policy’s transitions. The candidate receives the settled text and line source categories, including explicit stale-caption and media markers. Candidate input contains no case titles, expected values, contact details, or raw audio. The candidate proposes only the allowlisted intent, danger, recovery, and incident detail fields and cites verbatim excerpts.

The scoring rubric marks an urgent proposal on a negative case as a false alert and a missing urgent proposal on a positive case as a miss. Missing or malformed evidence and suggestions outside the expected evidence are unsupported. Citations to ineligible sources and claims that rely on disputed, stale, or contradictory evidence are scored as disputed. The run record also reports expected fields each path omitted. The native policy’s intent labels and silence outcome carry no verbatim evidence spans at this interface. Their values count toward policy field matches and the missing citations are counted separately. The full schema and scoring rules live in the evaluation scripts.

The evaluator is a standalone command under `scripts/`. It completes and closes every deterministic policy fixture before reading a recorded candidate result or making a candidate request. The client receives only fictional text and returns proposal data to the scorer. It has no session credentials, call object, or runtime entry point. An isolation check inserted a fabricated urgent alert and a stale caption proposal into a copy of the archive. The scorer flagged the errors, while routes, follow-up speech, captured facts, and urgent timing matched the original policy traces in all 17 cases. This run measures policy and transcript behavior. Real microphone capture, playback quality, and end-to-end timing belong to the Chrome rehearsal.

## Reproduce

Run the deterministic policy alone from the repository root. Use `--policy-root /path/to/checkout` to pin a different clean server checkout. The output records its full SHA.

```sh
node scripts/spf-triage-eval.mjs > /tmp/atlas-baseline.json
```

Reuse the archived model annotations against the chosen policy checkout without an API request. The runner checks the fixture input hash for each archived result.

```sh
node scripts/spf-triage-eval.mjs \
  --policy-root /path/to/checkout \
  --recorded docs/spf-triage-evaluation-results.json > /tmp/atlas-comparison.json
```

To run the model again, make an existing `OPENAI_API_KEY` available to Node. The runner makes at most one request per case and stops on the first request error, preserving completed results and the error status in the output. The archived run includes 17 results from 18 requests because the final interruption sequence was replayed after correcting the fixture order.

```sh
node scripts/spf-triage-eval.mjs --model gpt-6-luna > /tmp/atlas-comparison.json
```

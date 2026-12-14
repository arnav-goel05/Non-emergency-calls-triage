# Atlas transcript triage evaluation

Original run on 11 December 2026, Singapore time. The deterministic baseline executed Atlas policy at `b8dfe7a27c929f89016173d14732c406d4f6f3ca`. The candidate was [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) through the Responses API with reasoning effort set to none and response storage disabled. The [case definitions](../scripts/spf-triage-eval/cases.mjs) contain 17 fictional transcripts and media observations covering the seven scenarios and their variants. The [run record](spf-triage-evaluation-results.json) contains case-level results, quotations, speech requests, and timings.

In the original run, Luna found all four immediate-danger cues and Atlas found three. Luna omitted persistent unclear speech, which Atlas handled with one repeat request and an ordinary handoff. Both had zero false urgent alerts across the 13 cases without an immediate threat. Keep the candidate in offline evaluation while testing whether the phrasing benefit holds across a larger sample.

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

## Offline rerun after the triage corrections

The corrected evaluator replayed all 17 cases at policy commits `60f3f18145cc907b553b1882baadadd3c7f83e37` and `85bf4d953a62a57a9659c1b274c02d25ee6332ef`. Both policy revisions produced the same scores. Atlas requested handoff as each complete danger clause was delivered, with 0 ms elapsed on the virtual clock in all four cases.

| Measure | Replayed Atlas policy | Archived GPT-6 Luna |
| --- | ---: | ---: |
| Immediate danger cues supported by evidence | 4 of 4 | 4 of 4 |
| Cases with raw urgent alerts | 4 of 17 | 4 of 17 |
| False urgent alerts | 0 of 13 | 0 of 13 |
| Expected annotations matched | 36 of 39 | 38 of 39 |
| Unsupported proposals | 0 | 0 |
| Disputed values or spans | 0 | 0 |
| Matched annotations using a native citation exception | 14 | 0 |
| Expected policy flow | 15 of 17 | Outside candidate scope |

The volunteered MRT case still asked about theft and omitted the tote and alighting station. The quoted scam case captured that the caller sent no money and still asked whether bank access was compromised. The unresolved MRT conflict reached general rail guidance and omitted the pouch. The muted case stayed pending and published the muted recovery status. The evaluator now links that status to the mute observation it delivered.

The archived file retains the original baseline and candidate outputs. Its SHA-256 is `d242170091984d061cb22f2860f03e8baed41f4c67cf037b875ebf83e1db73df`. The rerun verified each input hash and preserved the candidate’s proposals, response-model IDs, token counts, and recorded timings. Candidate statistics describe the existing 17 responses from 18 requests.

## Integrated policy replay

At policy commit `60a00a506977c0b2e886a33c7d0538d25bed7b31`, the offline comparison matched all 17 expected flows and all 39 expected annotations. The policy found all four urgent cues with zero false urgent alerts. The case with explicit noise tonight and no danger now expects Community Mediation Centre guidance. All 17 input hashes match the archive.

## Original case results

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

The scorer records every raw urgent alert and treats one on a negative case as a false alert. A positive case counts as found when an urgent proposal matches the expected danger assertion with valid, verbatim evidence from an eligible source. Missing, malformed, and unsupported citations can therefore produce both a raw alert and a missed cue. The scorer also reports expected fields each path omitted, unsupported proposals, and disputes involving ineligible evidence or conflicting values and spans. Only correctly matched native intent labels and the native no-response outcome can count with an empty citation list. The scorer counts those exceptions separately.

The evaluator is a standalone command under `scripts/`. It completes and closes every deterministic policy fixture before reading a recorded candidate result or making a candidate request. The client receives only fictional text and returns proposal data to the scorer. It has no session credentials, call object, or runtime entry point. An isolation check inserted a fabricated urgent alert and a stale caption proposal into a copy of the archive. A follow-up replay used a copy with missing, fabricated, and incorrect urgent citations, plus an unsupported alert on a negated case. It recorded five raw alerts, one false alert, three missed cues, three unsupported proposals, and one dispute. Policy routes, speech, facts, and virtual cue timings remained identical across all 17 cases. This run measures policy and transcript behavior. Real microphone capture, playback quality, and end-to-end timing belong to the Chrome rehearsal.

## Reproduce

Run the deterministic policy alone from the repository root. Use `--policy-root /path/to/checkout` to pin a different clean server checkout. The output records its full SHA.

```sh
node scripts/spf-triage-eval.mjs > /tmp/atlas-baseline.json
```

Run the remaining commands from the repository root containing the current evaluator. Set `atlas_policy_root` to the absolute path of a separate checkout at commit `60a00a506977c0b2e886a33c7d0538d25bed7b31`. The runner records that revision and checks each archived case’s input hash.

If you need a separate checkout, choose a new directory and create it from your local repository.

```sh
atlas_policy_root='/absolute/path/to/atlas-policy'
git clone --no-checkout -- . "$atlas_policy_root"
git -C "$atlas_policy_root" switch --detach 60a00a506977c0b2e886a33c7d0538d25bed7b31
```

With `atlas_policy_root` set, run the offline replay.

```sh
test "$(git -C "$atlas_policy_root" rev-parse HEAD)" = 60a00a506977c0b2e886a33c7d0538d25bed7b31 &&
  node --test tests/spf-triage-eval.test.js &&
  node scripts/spf-triage-eval.mjs \
    --policy-root "$atlas_policy_root" \
    --recorded docs/spf-triage-evaluation-results.json > /tmp/atlas-comparison.json
```

To run the model again, make an existing `OPENAI_API_KEY` available to Node. The runner makes at most one request per case and stops on the first request error, preserving completed results and the error status in the output. The archived run includes 17 results from 18 requests because the final interruption sequence was replayed after correcting the fixture order.

```sh
node scripts/spf-triage-eval.mjs --model gpt-6-luna > /tmp/atlas-comparison.json
```

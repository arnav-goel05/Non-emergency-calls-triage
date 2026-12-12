# Lost item on the MRT, GPT-Live voice trial

This local experiment uses Atlas's GPT-Live WebRTC provider, evidence ledger, and triage policy alongside a separate Chrome runner. The scripted caller speaks through the WebRTC input. All Atlas audio comes from GPT-Live 1.1. The runner checks the opening caption against the supplied wording before releasing the captured Live opener. It measures browser audio activity and retains the transcript, audio, and triage state.

The test covers a lost backpack, the North-South Line referral, a correction to Downtown Line, a caller question about the Lost & Found form, and goodbye. The answer uses the existing MRT directory and a verified extract from the [SBS Transit form](https://www.sbstransit.com.sg/las/lostreport.aspx).

Run from the project root with Node.js, Google Chrome, macOS `say`, FFmpeg, Playwright Core, and a configured GPT-Live API key in `.env.local`. When Playwright Core is installed outside this repo, provide the package path.

```sh
ATLAS_TRIAL_PLAYWRIGHT=/path/to/node_modules/playwright-core \
  node .scratch/spf-live-mrt-trial/run.mjs
```

The runner writes a WebM recording and JSON measurements under `results/`. Set `ATLAS_TRIAL_RESULTS` to choose a different output directory in the trial folder.

## Observed in the completed trial

The opening matched after removing case, spacing and punctuation. The first generated audio arrived after 1.38 seconds and the last detected opening audio arrived at 12.21 seconds. The gate then waited for about 1.2 seconds of quiet before releasing the buffered opener. This path uses captions as a content check and has no separate word-by-word audio transcription.

All five subsequent checks matched. Atlas asked about possible theft, referred the caller to SMRT, changed the referral to SBS Transit after the correction, explained what the official form needs, and said goodbye. The policy ended at **Guidance given**, with the SBS Transit step marked **played**. First browser-detected response audio arrived 1.72–2.19 seconds after the caller cue ended. This includes acknowledgments. The form reply's last detected audio was 17.14 seconds after the caller cue ended. Two turns began with a brief acknowledgment just before the server sent its update.

This is one completed Chrome run with a synthetic caller and a scenario-specific sourced lookup. It does not measure human listening preferences or guarantee performance with a manual caller. The experiment uses a separate browser runner.

[Call audio](verified/call.m4a) · [Measurements and transcript](verified/run.json)

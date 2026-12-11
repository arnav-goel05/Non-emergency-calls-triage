# 04: Silence and unclear speech

**What to build** Give the Operator distinct visible outcomes for a silent call and a caller whose speech remains unclear. Keep the displayed evidence and Atlas's recovery questions grounded in observed call activity.

**Blocked by** [01: MRT overview and captured details](01-mrt-overview-and-captured-details.md).

**Status** ready-for-agent

- [ ] Healthy, unmuted silence after the opening gets one audible presence check and, after the configured second wait, an unresolved ending. Show this in Call status or the transcript. Leave unsupported incident details and locations blank.
- [ ] Two genuinely unintelligible attempts with a completed repeat prompt between them lead to ordinary human assistance. A fresh intelligible answer resumes triage. Credible danger initiates the urgent flow immediately.
- [ ] Distinguish mute, lost media, late captions, pure silence, and observed speech without captions. Count a new reply against the relevant playback boundary and suppress duplicate recovery prompts.
- [ ] Keep a missed ordinary handoff distinct from an unanswered urgent transfer. Verify the two picker scenarios in Chrome, with mute and media variants in fixtures and a clean reset between runs.

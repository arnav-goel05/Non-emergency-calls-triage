# 06: AI-assisted triage evaluation

**What to build** Evaluate whether a transcript-based AI helper recognizes varied phrasing that Atlas's existing triage rules miss. Keep candidate suggestions outside the live decision path.

**Blocked by** [02: Scam triage and action delivery](02-scam-triage-and-action-delivery.md), [03: Urgent handoff and fallback](03-urgent-handoff-and-fallback.md), [04: Silence and unclear speech](04-silence-and-unclear-speech.md), and [05: MRT interruption rehearsal and conflict variant](05-mrt-interruption-rehearsal.md).

**Status** ready-for-agent

- [ ] Run an evaluation on the seven scenarios and variants with the same settled transcript evidence and allowed fields. Each candidate names an intent or detail and cites the supporting span.
- [ ] Include varied phrasing, negated and historical danger, quoted statements, unclear audio, contradictory values, stale captions, and volunteered facts. Compare with expected outcomes and the current deterministic result.
- [ ] Report false alerts, missed urgent cues, unsupported details, disputed spans, and latency. Verify that candidate processing cannot change the live route, questions, displayed facts, or urgent response timing.
- [ ] Record the evaluation results for a separate decision about future use.

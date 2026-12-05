# 03: Structured Fact Extraction, Person SVG, Caller Feeling & Acoustic Cue

**What to build:** Enable Gemini 4 Live mid-call structured function calling to extract incident facts, locations, clothing descriptions, stated caller feelings, and suggested police actions from natural live speech, enforced by Atlas's deterministic backend for source-turn attribution and combined with the browser-side RMS voice-level meter for tentative quiet-voice cues.

**Blocked by:** 02 · Gemini 4 Live Full-Duplex Voice Call & Live Transcript

**Status:** done

- [x] Gemini 4 Live is configured with structured function declarations for updating incident facts (summary, incident location, caller location, uncertainty, ongoing threat, injuries, incident-specific details), recording person clothing (`other` and `caller`), recording caller-stated feelings with exact quotes, and proposing SPF police actions (`urgent-dispatch`, `priority-patrol`, `routine-guidance`).
- [x] The server intercepts every `toolCall`, validates and normalizes its arguments deterministically, attaches source-turn attribution pointing to the caller's latest transcript turn and timestamp, persists the updated projection in SQLite, broadcasts immediately over SSE, and returns the `toolResponse` so Gemini continues speaking naturally.
- [x] The Operator's **Incident report** card updates live across Ongoing threat and Injuries tabs (keeping card height stable), showing clear source links and preserving uncertainty whenever the caller is unsure.
- [x] The **Person description** card updates the **Other person** and **Caller** tabs independently, dynamically coloring and toggling garments on the SVG figure as clothing details arrive.
- [x] The **Caller feeling** card renders caller-stated feelings (quote + matching portrait) separately from the ported browser-side **RMS voice-level meter** tentative cue (*"Voice became quieter"*), and clicking **Show in transcript** focuses and scrolls to the linked source turn.
- [x] Session diagnostics log every tool call, validation result, and extracted state delta; automated server-boundary tests verify tool-call ingestion, source-turn attribution, separate caller/other descriptions, separate stated feeling vs. acoustic cue, and reload persistence.

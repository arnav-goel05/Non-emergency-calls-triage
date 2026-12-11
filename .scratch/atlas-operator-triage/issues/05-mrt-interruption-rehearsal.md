# 05: MRT interruption rehearsal and conflict variant

**What to build** Add **MRT line correction during interruption** to the SPF picker and demonstrate how Atlas uses a correction given while a routine question is in progress.

**Blocked by** [01: MRT overview and captured details](01-mrt-overview-and-captured-details.md).

**Status** ready-for-agent

- [ ] Selecting the new scenario creates a fresh session and prepares the presenter cues. Atlas hears a tentative North South Line and a later clear Downtown Line correction from the caller.
- [ ] Test the correction while the old question is queued, playing, and just finished. The application arbitrates playback, the superseded question yields, and the latest supported correction wins. An unheard, still-needed prompt falls back once to approved wording. Short replies bind only to the relevant delivered prompt.
- [ ] The Operator sees the two independently inspectable values, and the active action routes to SBS Transit. Use the existing transcript timeline to verify the spoken portion of any interruption and confirm that stale guidance is suppressed.
- [ ] In a conflict variant, the caller remains unsure between lines. Ask once, keep the route unresolved when the caller still does not know, preserve evidence without inferring a correction, and give general lost-property guidance.
- [ ] Exercise both paths in Chrome and verify that the picker shows the new scenario alongside the original six.

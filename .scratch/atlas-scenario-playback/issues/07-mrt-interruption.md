# 07: Play the MRT correction during an audible reply

**What to build** Choosing **MRT line correction during interruption** demonstrates a caller interrupting an audible Atlas reply to correct the route.

**Blocked by** [02 · Pause, resume and recover a running demo](02-pause-resume-and-recover.md).

**Status** ready-for-agent

- [ ] Send the correction only after the relevant Atlas reply starts playing. A scheduled interruption is held if the presenter pauses first.
- [ ] The real call processes the interruption and updates the guidance to Downtown Line. The dashboard preserves both pieces of evidence and the recording includes the audio actually heard.
- [ ] Verify interruption timing in Chrome and exercise pause, late events and off-script recovery at the app boundary.

# 04: Run the silent call with pausable countdowns

**What to build** Choosing **Silent call** shows how Atlas handles sustained silence, with countdowns the presenter can pause and resume.

**Blocked by** [02 · Pause, resume and recover a running demo](02-pause-resume-and-recover.md).

**Status** ready-for-agent

- [ ] After the disclosure and opening, the caller stays silent on the active session. Atlas speaks one check and reaches **No response · unresolved** after the second wait.
- [ ] Pause freezes either silence wait. If Pause is pressed while Atlas speaks, the prompt finishes and the next wait is held. Play resumes the remaining time.
- [ ] The transcript and recording remain available. Verify both timer transitions and the audible check in Chrome.

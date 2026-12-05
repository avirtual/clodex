# skill-roster.js

## readSkillRoster

A full pass, not the tail: the `isInitial` listing is written at session start, so on a long-lived seat it lies hundreds of MB before the end of the transcript.
A later listing replaces an earlier one (`isInitial` roster: last wins; a scoped dir: its set is restated), so the cache keeps the fold state, not the result, and an appended file resumes that fold from the cached offset after `appendedSince` checks the fingerprint; the result then equals a full pass.

## ROSTER_CACHE_MAX

64, chosen, not measured: one entry per seat whose skills popover is opened, like `TURN_CACHE_MAX` in transcript.js.

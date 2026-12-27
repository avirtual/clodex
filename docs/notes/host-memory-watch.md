# docs/notes/host-memory-watch.md

## LIMITS

Calibrated on one measured trace: a 48 GB laptop where a system daemon grew
from 0.5 GB to over 33 GB in about 28 hours, 1.3 GB per hour (108 MB per
sample), beside a virtual machine flat at 17 GB. Replayed, the leak is noted at
sample 23 (115 minutes after the first sample) at 2.9 GB, and at the same
sample when the watch first sees it at 20 GB.

- `PERIOD_MS` 5 min, `FIRST_SAMPLE_MS` 60 s: a read of 860
  processes takes about 50 ms; the delay keeps it off the start-up path.
- `GAP_PERIODS` 3: a longer interval is sleep or a stalled host. What grew
  across it is not evidence, so `growthOf` leaves it out of the gain and counts
  the interval as not growing.
- `MIN_RSS` 256 MB: below it nothing can reach R1 or R2 on a machine of 6 GB or
  more, and most processes are dropped before any history is kept.
- `MAX_SAMPLES` 72 (6 hours) and `MAX_TRACKED` 64 bound the state to 4,608 pairs
  of numbers.
- `GROWTH_SHARE` 0.8: a leak has flat samples too; a cache that breathes falls
  in more than one interval of five.
- `R1_LIMIT_SHARE` 10%, `R1_MIN_SAMPLES` 12, `R1_FACTOR` 2: a process that
  doubled within the history held. The hour of samples keeps a build out.
- `R2_SAMPLES` 24, `R2_GAIN_SHARE` 2%, `R2_LIMIT_SHARE` 5%: the absolute rule. A
  1.3 GB per hour leak adds 7.8 GB in six hours, so above that size it no longer
  doubles within the history and only this rule sees it.
- `WARN_SAMPLES` 2: one `warn` sample is common under a build and passes.
- `REARM_SAMPLES` 6: half an hour of healthy samples ends an episode.
- `TREND_MIN_BYTES` 128 MB: less change than that is `steady`. A process that
  shrank by more has no trend, since neither word is true of it.
- `NAME_MAX` 48.

## detect

Pure. One episode writes at most two notes: `early` marks the first, `escalated`
the critical one. An unavailable sample leaves everything but `missed` as it
was; `missed` widens the interval allowed before the next good sample, so a
failed read is not taken for sleep.

## topRows

The process that keeps growing takes the third row when three others are larger,
or the note would not show what it warns about. Its trend covers the samples that
met the rule (`runawayWindow`): over the whole history, an earlier drop would hide
the growth.

## READ_ENV

`ps` prints `lstart` in the host's locale and time zone. A fixed locale keeps
the columns parsable; a fixed zone keeps pid + start the same identity when the
machine changes zone. A `PATH` of its own finds `sysctl` under `/usr/sbin`,
which an app started from the Dock may not have.

## createMemoryReader

The platform seam: null means no reader, and `createHostMemoryWatch` then starts
no timer. A reader resolves to the sample `detect` takes or to `{ ok: false }`.
An empty process table is a failed read, not a machine without processes.

## sampleOnce

The episode marks are taken over only after the note is stored, so a note the
store refused is written at the next sample that still meets the rule.

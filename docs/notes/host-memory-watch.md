# host-memory-watch.js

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
  doubles within the history and only this rule sees it. The gain is never less
  than `TREND_MIN_BYTES`, or a small limit would warn about a row marked `steady`.
  The floors are not scaled down: in a group under about 2.5 GB the growth check
  rarely applies (a process must hold 256 MB), and the fill level warns there.
- `WARN_SAMPLES` 2: one `warn` sample is common under a build and passes.
- `REARM_SAMPLES` 6: half an hour of healthy samples ends an episode.
- `TREND_MIN_BYTES` 128 MB: less change than that is `steady`. A process that
  shrank by more has no trend, since neither word is true of it.
- `NAME_MAX` 48.
- `FILL_WARN` 0.75, `FILL_CRITICAL` 0.95: `anon` / `memory.max`. Measured fill:
  healthy 0.44, squeezed 0.874 to 0.890, last sample before a kill 0.980 to
  0.989. One container, 256 MB, no swap, six runs: provisional.

## detect

Pure. One episode writes at most three notes: `early` marks the first,
`escalated` the critical one, `killNoted` the kill. A missed sample (no level, no
table, no kill counter) leaves everything but `missed` as it was; `missed` widens
the interval allowed before the next good sample, so a failed read is not taken
for sleep. A sample with one reading missing never counts as healthy. A Linux
node without a limit (`noLevel`) has no level to miss, so its table alone counts
towards `healthy`: waiting for a level there would never re-arm. A change of
`limitKind` restarts both counts.

`killFree` counts healthy samples with a kill counter since the last kill, apart
from `healthy`. With one count for both, a child group killed at every sample
would either write a note each time or hold back the re-arm of the critical
note.

## killsSince

A first sample, another scope or a lower total is a new baseline: an inherited
count is not a new kill. At five minutes a sample mostly learns of a fast leak
from this counter: at 2 MB/s, fill 0.95 was crossed 3 to 5 s before the kill. A
container that dies whole cannot report it; that needs an observer outside.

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
no timer. A reader resolves to the sample `detect` takes, each reading null when
it could not be had. An empty process table is a failed read, not a machine
without processes.

## createLinuxReader

- Stall time (PSI) is not used: a leak was killed with every stall figure at
  0.00. `/proc/pressure/memory` and `/proc/meminfo` are not read: inside a
  container both are the whole virtual machine's.
- A node without a finite limit gets the growth check and the kill notice only.
- A read past the deadline cannot be cancelled in the kernel. While one is still
  open, `inFlight` makes the next sample a missed one, so hung files never add up.

## findScope

`anon` leaves out tmpfs and shared memory, so the real use is higher than the
fill. The tightest level counts, not the nearest: an 8 GB limit under a 4 GB
parent is bound by the parent.

## readKills

`memory.events` counts child groups too; `memory.events.local` does not. Its
`high` and `max` are not used: `max` rises 1,200 to 2,400 per second in a healthy
group whose page cache is full.

## SYSTEM_DAEMONS

Linux cuts a process name to 15 bytes, so journald reads `systemd-journal`.

## sampleOnce

The episode marks are taken over only after the note is stored, so a note the
store refused is written at the next sample that still meets the rule. The kill
baseline waits with them, or the refused kill would not be seen as a rise again.

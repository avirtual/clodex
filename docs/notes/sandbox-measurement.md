# sandbox-measurement.js

## compareInstalled

The packaged app has no `scripts/sandbox-verify/`, so this repeats the part of
`checkRecord` (scripts/sandbox-verify/record.js) that needs no measuring code.
`harness`, `launch-failed` and `launch` are absent on purpose: a release holds
those. `test/sandbox-measurement.test.js` holds the two to the same verdicts.

## verdictLine

The same texts `lineOf` (scripts/sandbox-verify/record.js) prints; the parity
test compares them.

## hashFile

The Claude CLI's executable is about 340 MB, hence a stream and never
`readFileSync`.

## cached

One entry, holding the hash as a promise: two team checks that overlap read the
file once. A failed read drops the entry, so the next check tries again.

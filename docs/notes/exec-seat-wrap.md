# exec-seat-wrap

Notes for `exec-seat-wrap.js`: facts the code cannot state. Provable ones are tests instead.

## seatProfile

Measured on macOS 27.3: a `sandbox-exec` path filter matches the resolved path only (`/tmp/x` never matches a file
reached as `/private/tmp/x`), so every rule is emitted at the given spelling and at the realpath of its deepest existing
ancestor. A `(regex #"...")` literal gets no escape processing — `\\.` is a backslash then any char — while
`(literal "...")` reads `\\` and `\"` as Scheme does; the two quoting paths differ for that reason.

## seatWrapFor

Measured on macOS 27.3: `sandbox-exec` inside a `sandbox-exec` whose profile holds any deny rule fails with
`sandbox_apply: Operation not permitted`; only a pure `(allow default)` outer profile nests. The scripts that apply the
wrapper strip `CLODEX_SEAT_WRAP` from the wrapped child so nothing downstream tries to wrap again.

Measured on macOS 27.3: under any `sandbox-exec` profile holding a deny rule, `execvp` of `/bin/ps` fails with
`Operation not permitted` while `pgrep`, `lsof`, `sample`, `launchctl`, `git` and `node` run; a test that walks the
process tree with `ps` cannot pass under the wrapper.

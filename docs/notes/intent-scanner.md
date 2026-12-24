# intent-scanner.js

## FENCE_LEAD
A fence opens after the same decorators cleanLine strips plus any run of list
markers (`- `, `* `, `+ `, `1. `, `1) `), and the closer tolerates the same
lead; `-```` (no space) is text, as in CommonMark. An intent line behind a list
marker still never fires: FENCE_LEAD widens what quotes, never what dispatches.

## HEAD_FENCE_RE
`[agent:dm bob] ```js` opens a fence whose opener is the head line: the head
stays unfenced so the dm fires with the fence as its body, and the closer below
is matched as a closer instead of being read as a new opener that would swallow
the rest of the turn (observed live: a second dm to another seat vanished).
FILED_TAIL_RE exempts the spill tee's stub (`[agent:dm bob] ```js — 1.2 KB filed
at …/spill/<seat>/<id>.md`): a fence there would hide every later stub and
receipt from `_expandReceipts` and nag the seat about a fence it never wrote.

## openFenceAt
scanIntentLines calls it only when the last line is fenced and emits one
`unclosed-fence` segment carrying the first intent-shaped hidden line and the
count, skipped when the opener sits inside a body already left open (that is
the unclosed-body nag's case); session-manager bounces it as an `unknown` with `fenceAt` so the type
set stays RESERVED_TYPES and the seat is told once per turn.

## shadowIntentKey
Past 200 characters the key keeps the head of the body and appends a sha1 of
the whole, so two long dms to one seat that share an opening are two keys while
the key stays readable and short; an exact duplicate is still one key.

# selection-arm.js

## regFor

A register belongs to one seat incarnation, which comes from `_armCtx` and never
from a page. A call for another incarnation starts an empty register and takes a
live peek of the old one off the proxy, since the new seat can have the same route.
The register is taken when a call is made, not when its turn on the chain comes:
an arm still queued for the earlier seat then finds itself replaced and stops,
where a lookup inside the chain would drop the new seat's register.

## ownerId

The peek records the sender that armed it. Another sender may not release it or
replace it while it is live and its holder is not `gone`. A taken-over peek is
posted again even for the same text, so that the new holder can release it. Copy
(`handOver`) has no owner rule: it only appends.

The memo cannot see the proxy hand the peek to a request, so another sender stays
refused until the holder releases, closes, or the 120 s pass.

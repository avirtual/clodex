# wire/proxy notes

## spillEligible

Read once per request from `spillEnabled()`, which returns three flags: `tickets` (task add/respec/reject/done), `messages` (dm, shout, sub) and `prose` (text after the last intent). The tee is armed when any flag is on; the verbs it spills are the seat's granted verbs filtered through `SPILL_CATEGORY_OF`, and `prose` is the only flag that also needs an injected turn (`turnInjected`).

## requestClass

`turn.started` and `turn.completed` carry `requestClass`, the `x-claude-code-request-class` header verbatim (CLI 2.1.286+), only when the header is present; `auxiliary` alone marks a side-call, with `sideKind` falling back to `auxiliary` when no body detector names it.

## _relays

A `relay` agent is not a session. Each Assistant process has its own session id and answers one turn, so observing it as a seat would keep one whole request body per turn in the hold keeper and publish its text to the plugin feed. It is forwarded untouched and emits only `request`, `response` and `proxy-error`. The value kept per agent is the mark put on the last two; it is read once per request, since the entry can be given up while an answer is still on its way.

## newBlock

A response's text blocks arrive with no line break between them, and the intent scan only sees a line-start intent, so `_buildTee` adds one before the first text of a later block. It is set on every `content_block_start`, so tool_use and thinking blocks count as a boundary.

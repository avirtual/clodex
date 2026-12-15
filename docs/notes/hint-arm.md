# hint-arm.js

## rank

Each await in `rank` is followed by a generation check (`stale`), because `onDraft`, `disarm` and `forget` bump the key's generation while a rank is parked on `semantic.rank` or the `setImmediate` yield. Dropping a post-await check lets a discarded draft arm its hint, a forgotten seat re-create its `armed`/`offered` state, or an older draft that finishes last overwrite the newer hint on the same id.

## fire

Releases the hold only when `holdGen` matches the pass's generation: a stale pre-arm pass that finds nothing must not release the hold a newer `onDraft` opened, or an injected turn spends the newer pre-armed hint before the operator's own Enter.

## onSubmit

Does not bump the generation: `_armSubmit` in session-manager.js calls the final `onDraft` and then `onSubmit` synchronously, so a bump here cancels the Enter pass it follows. That final `onDraft` has already bumped past any older rank.

## lastIds

Holds only a draft's own arm. On a `pop_at: "turn_end"` proxy the Enter pass leaves it null, because that pass settles after `onSubmit` and the next draft's `clearArmed`/`disarm` would DELETE a hint the proxy is still riding for the turn. On the first-pop shape the Enter pass still sets it: the hint has popped on request 1, so the next draft's DELETE finds nothing unless it beats that request. When the Enter pass replaces the draft's own pre-arm (`replaces`), it posts under that pre-arm's id. `onSubmit` has already recorded that id as `turnId`, so flipping to the other id would leave the superseded pre-arm riding the turn alongside the Enter arm.

## lapse

The proxy latches a `turn_start_only` hint on the first request of whatever turn is next (with `pop_at: "turn_end"` it then rides that whole turn; on a proxy without `capabilities.hints.pop_at` it pops on that first 200), so a POST that lands after its Enter was released must be DELETEd, not left to its TTL: 4 of 9 measured late arms rode an unrelated later turn, two of them injected.

## onContextReset

Withdraws only when given a ctx: the clear branch passes the seat's, the compact branch passes none. After a compaction the proxy finds the latched boundary message gone and detaches the latch, which then rides nothing, per wirescope v0.6.88's continuation rule.

## turnEndPops

Sync and never awaited: `rank` reads it on the Enter path, so a lookup that waits on a probe would hold up the operator's message. engine.js answers it from `ProxyPoller.hintsPopAtTurnEnd`'s cache.

## disarm

A Ctrl-C that interrupts a `turn_end` turn sends no DELETE. The proxy has already latched the hint on the turn's first request, and wirescope's `_turn_verdict` drops a latched hint as `turn_changed` on the first request that carries a newer user message. So the arm never reaches the next message.

## NEXT_HINT_ID

On a `turn_end` proxy, a draft arms under the id that the last submitted turn's arm (`turnId`) did not use. wirescope v0.6.88 `set_hints` unlatches only the ids it is given, and `clear_hints` with an id drops only that id. Its `effective` keeps a `turn_start_only` hint that has not latched out of every request after the turn start, so the draft's hint neither replaces the running turn's latched hint nor rides that turn's tool loop. Posting both arms under one id made the draft's POST drop the running turn's latch, which stripped the attachment from the rest of that turn.

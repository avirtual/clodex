# hint-arm.js

## rank

Each await in `rank` is followed by a generation check (`stale`), because `onDraft`, `disarm` and `forget` bump the key's generation while a rank is parked on `semantic.rank` or the `setImmediate` yield. Dropping a post-await check lets a discarded draft arm its hint, a forgotten seat re-create its `armed`/`offered` state, or an older draft that finishes last overwrite the newer hint on the fixed `HINT_ID`.

## fire

Releases the hold only when `holdGen` matches the pass's generation: a stale pre-arm pass that finds nothing must not release the hold a newer `onDraft` opened, or an injected turn spends the newer pre-armed hint before the operator's own Enter.

## onSubmit

Does not bump the generation: `_armSubmit` in session-manager.js calls the final `onDraft` and then `onSubmit` synchronously, so a bump here cancels the Enter pass it follows. That final `onDraft` has already bumped past any older rank.

## lapse

The proxy latches a `turn_start_only` hint on the first request of whatever turn is next (with `pop_at: "turn_end"` it then rides that whole turn; on a proxy without `capabilities.hints.pop_at` it pops on that first 200), so a POST that lands after its Enter was released must be DELETEd, not left to its TTL: 4 of 9 measured late arms rode an unrelated later turn, two of them injected.

## onContextReset

Withdraws only when given a ctx: the clear branch passes the seat's, the compact branch passes none. After a compaction the proxy finds the latched boundary message gone and detaches the latch, which then rides nothing, per wirescope v0.6.88's continuation rule.

## turnEndPops

Sync and never awaited: `rank` reads it on the Enter path, so a lookup that waits on a probe would hold up the operator's message. engine.js answers it from `ProxyPoller.hintsPopAtTurnEnd`'s cache.

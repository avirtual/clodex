# wire/billing.js

## PRICES

`claude-opus-5-5` sits above `claude-opus-5` because `priceFor` resolves by longest prefix and `claude-opus-5` is a prefix of `claude-opus-5-5`; the row order is for reading, the match is by length. Its cache_read is 0.05x of `in` ($0.20), not the universal 0.1x — copied from the vendor's table (vendor/wirescope/proxylab/billing.py), not derived.

## PRICES_SPEED_FAST

The `claude-opus-5-5` fast row's cache columns (10.0/16.0 writes, 0.40 read on $8/$40) are DERIVED by wirescope — the pricing page prints only $8/$40 — and are kept byte-for-byte with the vendor's row. To be verified on the first real fast receipt.
The `claude-fable-5-2` and `claude-mythos-5-2` fast rows' cache columns (20.0/32.0 writes, 0.40 read on $16/$80) are derived from the 5.2 standard row's ratios (writes 1.25x/2x, read 0.025x); the pricing announcement gives only $16/$80 for fast mode.

## priceFor

The `PRICES_LONG_PROMPT` tier is per REQUEST: prompt tokens = input + cache_read + cache_creation of that one request (the CLI's own rule, read off its binary by wirescope), so a mostly-cached long request crosses `LONG_PROMPT_TOKENS`.
Over the boundary every category bills at the long row for the whole request, not only the tokens past 100k.
Nothing sums usage across requests before pricing today; any future aggregation must price each request before summing.
A prefix matches only when the next character of the model id is not a digit: `claude-fable-5-2` is a string prefix of the dated 5.0 id `claude-fable-5-20260601`, and a plain longest-prefix walk prices that 5.0 traffic at the 5.2 row.

## newerThanTable
Warns only for a version above every row of its family, not for any `<major>-<minor>` without its own row: older ids such as `claude-haiku-4-5` and `claude-sonnet-4-6` are correctly priced by their bare-major row and would otherwise warn on every seat.
The `claude-opus-5-6` / `claude-sonnet-5-6` rows were read off the pricing page on 2026-12-21; the vendored billing.py does not carry them yet.

## WEB_SEARCH_USD
Anthropic bills server-side web search at $10 per 1,000 searches, counted in `usage.server_tool_use.web_search_requests`; `web_fetch_requests` has no per-call charge, only the tokens of the fetched content.

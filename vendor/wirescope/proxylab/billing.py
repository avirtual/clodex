import collections
import json
import time

from proxylab import core as core_mod
from proxylab import writer as writer_mod

def _json_message(raw_bytes):
    """The response body as a plain JSON message object, or None if it isn't one.

    A `"stream": false` request answers with ONE bare JSON object, not an SSE
    event stream — no `data:` prefixes, so an SSE-only line-walk reads nothing
    out of it and every usage field comes back None. That is not cosmetic: a
    None `cache_read_input_tokens` trips `warmth._record_warmth`'s receipt
    guard (`created <= 0 and read <= 0` -> don't stamp), so a non-streaming
    turn that genuinely READ the cache never refreshes the ledger and the
    session reads 'cold' on /_admin while its prefix is demonstrably warm.
    It also prices the turn at est_usd 0.0.

    Found 2026-08-16 on clodex session d48e988f: an external keep-warm pinger
    sends `stream:false, max_tokens:1`; 190 such pings over 12 days, 173 with
    a real `cache_read > 0` upstream, and NOT ONE stamped the ledger (0 of 190
    wrote a .warmth.json, vs 14,521 of 14,717 streaming turns). Detect the
    shape, don't assume the wire dialect."""
    try:
        obj = json.loads(raw_bytes.decode("utf-8", "replace"))
    except Exception:
        return None
    # only the terminal shapes: a completed message, or an error envelope
    if isinstance(obj, dict) and obj.get("type") in ("message", "error"):
        return obj
    return None


def _parse_usage_from_sse(raw_bytes):
    """Pull usage out of a captured response — an SSE stream (message_start +
    message_delta) or a non-streaming JSON message (see `_json_message`)."""
    usage = {"input_tokens": None, "output_tokens": None,
             "cache_creation_input_tokens": None, "cache_read_input_tokens": None,
             "stop_reason": None}
    whole = _json_message(raw_bytes)
    if whole is not None:
        u = whole.get("usage") or {}
        for k in ("input_tokens", "output_tokens",
                  "cache_creation_input_tokens", "cache_read_input_tokens"):
            if u.get(k) is not None:
                usage[k] = u[k]
        usage["stop_reason"] = whole.get("stop_reason")
        return usage
    try:
        text = raw_bytes.decode("utf-8", "replace")
    except Exception:
        return usage
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if not payload or payload == "[DONE]":
            continue
        try:
            ev = json.loads(payload)
        except Exception:
            continue
        t = ev.get("type")
        if t == "message_start":
            u = (ev.get("message") or {}).get("usage") or {}
            for k in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"):
                if u.get(k) is not None:
                    usage[k] = u[k]
            if u.get("output_tokens") is not None:
                usage["output_tokens"] = u["output_tokens"]
        elif t == "message_delta":
            u = ev.get("usage") or {}
            if u.get("output_tokens") is not None:
                usage["output_tokens"] = u["output_tokens"]
            d = ev.get("delta") or {}
            if d.get("stop_reason"):
                usage["stop_reason"] = d["stop_reason"]
    return usage


# response text kept in meta: was 500 (title harvest needs ~60); raised so the
# /_session view can show the LAST ANSWER — the reply to the final user message
# exists only in the response until the next turn re-ships it as input, so a
# request-only view always lagged one answer (user-reported 2026-06-10).
_META_TEXT_CAP = 4000


def _parse_response_meta(raw_bytes):
    """Capture the FULL metadata Anthropic returns, beyond the flat token counts.

    The flat `_parse_usage_from_sse` collapses cache tiers and drops everything
    else. This keeps the raw usage objects (cache_creation 5m/1h split,
    service_tier, inference_geo, output_tokens_details.thinking_tokens,
    iterations[]) plus message id, resolved model, stop details, content shape,
    and any error body. This is the "extra info from the Anthropic servers" the
    response carries that we were previously discarding.
    """
    meta = {"message_id": None, "resolved_model": None, "role": None,
            "stop_reason": None, "stop_sequence": None, "stop_details": None,
            "usage_start": None, "usage_final": None,
            "content_block_types": [], "tool_uses": [], "error": None,
            "text": ""}     # leading text, capped — enough for the title call
    whole = _json_message(raw_bytes)
    if whole is not None:
        if whole.get("type") == "error":
            meta["error"] = whole.get("error") or whole
            return meta
        meta["message_id"] = whole.get("id")
        meta["resolved_model"] = whole.get("model")
        meta["role"] = whole.get("role")
        meta["stop_reason"] = whole.get("stop_reason")
        meta["stop_sequence"] = whole.get("stop_sequence")
        meta["stop_details"] = whole.get("stop_details")
        # ONE usage object here, carrying both what message_start and
        # message_delta split across a stream — report it as both so the
        # `usage_final or usage_start` readers downstream see the same facts.
        meta["usage_start"] = meta["usage_final"] = whole.get("usage")
        for cb in whole.get("content") or []:
            if not isinstance(cb, dict):
                continue
            meta["content_block_types"].append(cb.get("type"))
            if cb.get("type") == "tool_use":
                meta["tool_uses"].append(cb.get("name"))
            elif cb.get("type") == "text" and len(meta["text"]) < _META_TEXT_CAP:
                meta["text"] += cb.get("text") or ""
        meta["text"] = meta["text"][:_META_TEXT_CAP]
        return meta
    try:
        text = raw_bytes.decode("utf-8", "replace")
    except Exception:
        return meta
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith("data:"):
            continue
        payload = line[5:].strip()
        if not payload or payload == "[DONE]":
            continue
        try:
            ev = json.loads(payload)
        except Exception:
            continue
        t = ev.get("type")
        if t == "message_start":
            m = ev.get("message") or {}
            meta["message_id"] = m.get("id")
            meta["resolved_model"] = m.get("model")
            meta["role"] = m.get("role")
            meta["usage_start"] = m.get("usage")          # full obj (cache TTL split, service_tier, geo)
        elif t == "content_block_start":
            cb = ev.get("content_block") or {}
            meta["content_block_types"].append(cb.get("type"))
            if cb.get("type") == "tool_use":
                meta["tool_uses"].append(cb.get("name"))
        elif t == "content_block_delta":
            d = ev.get("delta") or {}
            if d.get("type") == "text_delta" and len(meta["text"]) < _META_TEXT_CAP:
                meta["text"] += d.get("text", "")
        elif t == "message_delta":
            if ev.get("usage") is not None:
                meta["usage_final"] = ev.get("usage")     # full obj (output_tokens_details, iterations[])
            d = ev.get("delta") or {}
            meta["stop_reason"] = d.get("stop_reason") or meta["stop_reason"]
            if d.get("stop_sequence") is not None:
                meta["stop_sequence"] = d.get("stop_sequence")
            meta["stop_details"] = d.get("stop_details") or meta["stop_details"]
        elif t in ("error", "rate_limit_error"):
            meta["error"] = ev.get("error") or ev
    return meta


# --- billing -----------------------------------------------------------------
# Approximate public list prices, USD per 1M tokens. EDIT as rates change.
# Matched by LONGEST model-name prefix (so "claude-opus-4-8" beats the legacy
# bare "claude-opus-4" entry) not followed by a digit, so "claude-fable-5-2"
# never claims dated "claude-fable-5-20260601". est_usd is a DERIVED estimate;
# the authoritative billing signal is the token breakdown itself. Write
# premiums: 5m=1.25x, 1h=2x; reads=0.10x of input EXCEPT fable/mythos-5.1 and
# 5.2 (0.025x) and opus/sonnet 5.5 and 5.6 (0.05x) — a read rate is a per-row
# fact now, never derive it from `in`.
# Verified against the API reference 2026-06-09; opus-5.5 rows 2026-09-22.
# NOTE: opus REPRICED at 4.5 — $15/$75 is 4.0/4.1 ONLY; 4.5+ is $5/$25. Until
# this split, all opus-4.5+ captures (logs_opus) were over-priced ~3x.
PRICES = {
    # fable/mythos 5.1 (2026-09-01) BREAK THE UNIVERSAL 0.1x READ MULTIPLIER:
    # reads are 0.025x base ($0.25/MTok), everything else identical to 5.0.
    # These rows MUST come before/alongside the bare "claude-fable-5" entry and
    # are matched by LONGEST prefix — "claude-fable-5" IS a prefix of
    # "claude-fable-5-1", so without these lines 5.1 traffic silently prices at
    # the 5.0 read rate (4x over) with NO unpriced warning to catch it. The
    # inverse of the opus-5 trap above: there the legacy row was too short to
    # match, here the legacy row matches too much.
    "claude-fable-5-1":  {"in": 10.0, "out": 50.0, "cache_write_5m": 12.5,  "cache_write_1h": 20.0, "cache_read": 0.25},
    "claude-mythos-5-1": {"in": 10.0, "out": 50.0, "cache_write_5m": 12.5,  "cache_write_1h": 20.0, "cache_read": 0.25},
    # fable/mythos 5.2 (2026-11-09, ids `claude-fable-5-2` / `claude-mythos-5-2`):
    # read 0.025x base ($0.20/MTok); no prompt-length tier.
    # Read off the Anthropic pricing page + fable-5-2 overview, 2026-11-09. SAME
    # TRAP AS 5.1: "claude-fable-5" IS a prefix of "claude-fable-5-2", so without
    # these rows 5.2 traffic silently prices at fable-5's $10/$50/$1.00 (reads 5x
    # over, everything else 1.25x) with no unpriced warning.
    "claude-fable-5-2":  {"in": 8.0,  "out": 40.0, "cache_write_5m": 10.0,  "cache_write_1h": 16.0, "cache_read": 0.20},
    "claude-mythos-5-2": {"in": 8.0,  "out": 40.0, "cache_write_5m": 10.0,  "cache_write_1h": 16.0, "cache_read": 0.20},
    "claude-mythos-5": {"in": 10.0, "out": 50.0, "cache_write_5m": 12.5,  "cache_write_1h": 20.0, "cache_read": 1.00},
    "claude-fable-5":  {"in": 10.0, "out": 50.0, "cache_write_5m": 12.5,  "cache_write_1h": 20.0, "cache_read": 1.00},
    # opus-5.5 (2026-09-22, id `claude-opus-5-5`): $4/$20, and the read is
    # 0.05x base ($0.20/MTok) — the second model to break the universal 0.1x,
    # after fable-5.1's 0.025x. SAME TRAP AS FABLE: "claude-opus-5" IS a prefix
    # of "claude-opus-5-5", so without this row 5.5 traffic silently prices at
    # opus-5's $5/$25/$0.50 (1.25x in/out, 2.5x on reads) with no unpriced
    # warning. Read off platform.claude.com/docs/en/about-claude/pricing +
    # models/overview (id), not inferred.
    "claude-opus-5-5": {"in": 4.0,  "out": 20.0, "cache_write_5m": 5.0,   "cache_write_1h": 8.0,  "cache_read": 0.20},
    # opus/sonnet 5.6 (released 2026-12-21, ids `claude-opus-5-6` /
    # `claude-sonnet-5-6`): same rates as 5.5. Source: platform.claude.com
    # pricing + models/overview, read 2026-12-21. Without these rows the 5.0
    # row claims the id (the 5.5 prefix trap).
    "claude-opus-5-6":   {"in": 4.0, "out": 20.0, "cache_write_5m": 5.0,  "cache_write_1h": 8.0, "cache_read": 0.20},
    "claude-sonnet-5-6": {"in": 2.0, "out": 10.0, "cache_write_5m": 2.50, "cache_write_1h": 4.0, "cache_read": 0.10},
    # opus-5 (2026-07-24): SAME rates as 4.8, but it needs its OWN entry —
    # longest-PREFIX matching means "claude-opus-5" does NOT match the legacy
    # "claude-opus-4" row (the "-4" is in the prefix), so without this line it
    # falls through to UNPRICED (est_usd=None, totals become a floor).
    "claude-opus-5":   {"in": 5.0,  "out": 25.0, "cache_write_5m": 6.25,  "cache_write_1h": 10.0, "cache_read": 0.50},
    "claude-opus-4-5": {"in": 5.0,  "out": 25.0, "cache_write_5m": 6.25,  "cache_write_1h": 10.0, "cache_read": 0.50},
    "claude-opus-4-6": {"in": 5.0,  "out": 25.0, "cache_write_5m": 6.25,  "cache_write_1h": 10.0, "cache_read": 0.50},
    "claude-opus-4-7": {"in": 5.0,  "out": 25.0, "cache_write_5m": 6.25,  "cache_write_1h": 10.0, "cache_read": 0.50},
    "claude-opus-4-8": {"in": 5.0,  "out": 25.0, "cache_write_5m": 6.25,  "cache_write_1h": 10.0, "cache_read": 0.50},
    # legacy opus 4.0 / 4.1 (also catches their dated full ids)
    "claude-opus-4":   {"in": 15.0, "out": 75.0, "cache_write_5m": 18.75, "cache_write_1h": 30.0, "cache_read": 1.50},
    "claude-sonnet-4": {"in": 3.0,  "out": 15.0, "cache_write_5m": 3.75,  "cache_write_1h": 6.0,  "cache_read": 0.30},
    # sonnet-5: distinct model id (newer tokenizer, ~30% more tokens; wire
    # counts already reflect it, so no per-token adjustment — only the $/token
    # rate differs).
    # sonnet-5.5 (2026-09-28, id `claude-sonnet-5-5`): $2/$10 and writes
    # 2.50/4 like sonnet-5, but the read is 0.05x base ($0.10/MTok), not
    # sonnet-5's 0.1x. SAME TRAP AS OPUS-5.5: "claude-sonnet-5" IS a prefix of
    # it, so without this row 5.5 reads silently price 2x high. Source: CLI
    # 2.1.296 changelog (/cost repriced to $0.10) + the pricing page's
    # prompt-caching section; the page's model table still lists $0.20.
    "claude-sonnet-5-5": {"in": 2.0, "out": 10.0, "cache_write_5m": 2.50,  "cache_write_1h": 4.0,  "cache_read": 0.10},
    "claude-sonnet-5": {"in": 2.0,  "out": 10.0, "cache_write_5m": 2.50,  "cache_write_1h": 4.0,  "cache_read": 0.20},
    # haiku-5.5 (2026-10-07, id `claude-haiku-5-5`): short-prompt rates; over
    # 100k prompt tokens see PRICES_PROMPT_TIER. Read off
    # platform.claude.com/docs/en/about-claude/pricing (== CLI 2.1.293 `haiku_55`).
    "claude-haiku-5-5": {"in": 0.10, "out": 0.50, "cache_write_5m": 0.125, "cache_write_1h": 0.20, "cache_read": 0.01},
    "claude-haiku-4":  {"in": 1.0,  "out": 5.0,  "cache_write_5m": 1.25,  "cache_write_1h": 2.0,  "cache_read": 0.10},
}

# OpenAI side (codex routes), same longest-prefix matching on their axes:
# no client cache writes (caching is server-side), cached input bills at 10%
# of input. developers.openai.com/api/docs/pricing, fetched 2026-06-12.
# NOTE: codex traffic rides a ChatGPT plan and is never dollar-billed —
# est_usd is the API-EQUIVALENT price of the same tokens, so codex carriage
# is comparable with the anthropic numbers in the same ledger.
PRICES_OPENAI = {
    "gpt-5.5":       {"in": 5.0,  "cached_in": 0.50,  "out": 30.0},
    "gpt-5.4":       {"in": 2.5,  "cached_in": 0.25,  "out": 15.0},
    "gpt-5.4-mini":  {"in": 0.75, "cached_in": 0.075, "out": 4.5},
    "gpt-5.3-codex": {"in": 1.75, "cached_in": 0.175, "out": 14.0},
}

def _new_totals():
    return {"requests": 0, "billed_requests": 0, "count_tokens_requests": 0,
            "input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0,
            "cache_write_tokens": 0, "est_usd": 0.0,
            # PRICING-BLINDNESS guard (open item f): est_usd EXCLUDES these.
            # A nonzero unpriced_requests means the cumulative $ is a floor,
            # not a total — the mission is to price waste, so say so loudly.
            "unpriced_requests": 0, "unpriced_models": [],
            # SERVER-SIDE refusal classifier hits (stop_reason:"refusal" —
            # zero content blocks, the model never ran; fable 2026-06-10).
            # Count + evidence -> a false-positive RATE and request_ids for
            # /feedback instead of anecdotes. The CLI hides all of this.
            "refusals": 0,
            # Completed user turns, RECEIPT-counted (2026-06-10): one terminal
            # response (stop_reason != tool_use) = one turn; tool-loop hops,
            # title side-calls and subagent traffic excluded at the call site
            # (stop["is_turn"]). CLI retries dedupe for free — a failed
            # request never produces a terminal response.
            "turns": 0,
            # Keep-warm pings, priced apart (they are INSIDE requests/est_usd
            # above; this is a decomposition, never a second count). A ping is
            # a full cache read with no write; `write_tokens` here should stay
            # 0 and a nonzero value means a ping re-wrote a prefix (dirty).
            "keepwarm": {"requests": 0, "est_usd": 0.0, "cache_read_tokens": 0,
                         "input_tokens": 0, "write_tokens": 0},
            # The auto-mode permission classifier's side-calls, priced apart the
            # same way (INSIDE requests/est_usd). A seat that skips permissions
            # never pays this line; one that grades every tool call pays it on
            # a cheaper model, ~1 call per tool call.
            "classifier": {"requests": 0, "est_usd": 0.0, "cache_read_tokens": 0,
                           "input_tokens": 0, "write_tokens": 0}}


_TOTALS = _new_totals()              # LOG_DIR-lifetime (reloaded at startup)
_SESSION_TOTALS = collections.defaultdict(_new_totals)    # per-session running totals
# Snapshot of _TOTALS right after the startup reload — /_status derives a
# "since_start" delta from it, so LOG_DIR-lifetime and this-process views both
# survive the restart-amnesia fix (item h: reload instead of zeroing).
_TOTALS_AT_START = {}


def _since_start():
    out = {}
    for k, v in _TOTALS.items():
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            base = _TOTALS_AT_START.get(k)
            out[k] = round(v - (base if isinstance(base, (int, float)) else 0), 6)
    return out


_UNPRICED_WARNED = set()

# Scheduled repricings, applied automatically by _price_for: prefix -> list of
# (effective_from "YYYY-MM-DD", price dict), later dates last. Live traffic is
# priced at receipt time (= time of traffic), so no manual flip is needed —
# but note captures store billing at write time: for a receipt priced under the
# old rate, stored est_usd/totals are not retro-repriced (that's correct — it
# reflects what was billed).
# FAST MODE (research preview, beta `fast-mode-2026-02-01`): opus-5 / opus-4-8
# run at a PREMIUM — $10/$50 vs $5/$25 — across the full context window. The
# universal cache multipliers still apply on top. Detected from `usage.speed` on the
# RESPONSE, which is authoritative for BILLING (the request's `speed:"fast"` is
# only an ASK: opus-4-6 silently downgrades and a 429/529 can refuse it — in
# both cases usage.speed says "standard" and standard rates are what's charged).
# Absent field (every non-beta request) => standard, the base PRICES row.
PRICES_SPEED_FAST = {
    # opus-5.5 fast = $8/$40 published; the cache columns are DERIVED from the
    # documented stacking rule ("prompt caching multipliers apply on top of
    # fast mode pricing") with 5.5's own 0.05x read — the page prints no fast
    # cache figures, so verify against a fast-mode receipt when one lands.
    # Same prefix trap: without this row a fast 5.5 turn prices at opus-5's
    # fast row ($10/$50/$1.00).
    "claude-opus-5-5": {"in": 8.0,  "out": 40.0, "cache_write_5m": 10.0, "cache_write_1h": 16.0, "cache_read": 0.40},
    # opus-5.6 fast = $8/$40 published; cache columns derived like 5.5's.
    "claude-opus-5-6": {"in": 8.0,  "out": 40.0, "cache_write_5m": 10.0, "cache_write_1h": 16.0, "cache_read": 0.40},
    "claude-opus-5":   {"in": 10.0, "out": 50.0, "cache_write_5m": 12.5, "cache_write_1h": 20.0, "cache_read": 1.00},
    "claude-opus-4-8": {"in": 10.0, "out": 50.0, "cache_write_5m": 12.5, "cache_write_1h": 20.0, "cache_read": 1.00},
    # fable/mythos-5.2 fast = $16/$80 published; the cache columns are DERIVED
    # the same way as opus-5.5's (5m 1.25x, 1h 2x, read 0.025x on the fast base)
    # — the page prints no fast cache figures. Without these rows a fast 5.2 turn
    # keeps standard 5.2 rates (half price). Fable 5.0/5.1 have no fast mode.
    "claude-fable-5-2":  {"in": 16.0, "out": 80.0, "cache_write_5m": 20.0, "cache_write_1h": 32.0, "cache_read": 0.40},
    "claude-mythos-5-2": {"in": 16.0, "out": 80.0, "cache_write_5m": 20.0, "cache_write_1h": 32.0, "cache_read": 0.40},
}

PRICES_DATED = {
    # WITHDRAWN 2026-09-01: the scheduled sonnet-5 increase to $3/$15 on
    # 2026-09-01 WILL NOT OCCUR — Anthropic made the $2/$10 "introductory"
    # rate the standard price (docs pricing page, note
    # #claude-sonnet-5-introductory-pricing). This entry had already fired
    # (today IS the effective date), so every sonnet-5 receipt priced from
    # here on would have been 1.5x over. Kept as an empty registry rather
    # than deleted: the mechanism is still wanted for the next real
    # repricing, and the withdrawal is worth recording where the next
    # session looks. The base PRICES row ($2/$10) is now simply correct.
}

PRICES_PROMPT_TIER = {
    "claude-haiku-5-5": {"above_prompt_tokens": 100_000,
                         "rates": {"in": 0.50, "out": 2.50, "cache_write_5m": 0.625, "cache_write_1h": 1.00, "cache_read": 0.05}},
}


def _prompt_tokens(tokens):
    t = tokens or {}
    writes = (((t.get("cache_write_5m_tokens") or 0) + (t.get("cache_write_1h_tokens") or 0))
              or (t.get("cache_write_flat_tokens") or 0))
    return (t.get("input_tokens") or 0) + (t.get("cache_read_input_tokens") or 0) + writes


def _price_for(model, table=None, now=None, speed=None, *, prompt_tokens=None):
    """Longest-prefix match (the old first-dict-hit walk silently shadowed
    "claude-opus-4-8" with the legacy "claude-opus-4" entry). A key matches only
    where `model` ends or continues with a non-digit, so a minor-version key never
    claims a dated id of its parent ("claude-fable-5-2" vs "claude-fable-5-20260601")
    — the rule clodex's wire/billing.js priceFor uses. None = unpriced.
    Scheduled repricings (PRICES_DATED) overlay the base PRICES table once
    their effective date is reached; `now` is injectable for tests.
    `speed="fast"` (from the response's usage.speed) overlays the fast-mode
    premium row for the models that support it — matched on the SAME winning
    prefix, so a fast-mode model without an entry just keeps standard rates."""
    if not model:
        return None
    best = None
    for pfx, p in (PRICES if table is None else table).items():
        if (model.startswith(pfx) and not model[len(pfx):len(pfx) + 1].isdigit()
                and (best is None or len(pfx) > len(best[0]))):
            best = (pfx, p)
    if best is None:
        return None
    pfx, p = best
    if table is None and pfx in PRICES_DATED:
        today = time.strftime("%Y-%m-%d", time.localtime(now))
        for eff, dated in PRICES_DATED[pfx]:
            if today >= eff:
                p = dated
    if table is None and speed == "fast" and pfx in PRICES_SPEED_FAST:
        p = PRICES_SPEED_FAST[pfx]
    tier = PRICES_PROMPT_TIER.get(pfx) if table is None else None
    if tier and prompt_tokens is not None and prompt_tokens > tier["above_prompt_tokens"]:
        p = tier["rates"]
    return p


def _warn_unpriced(model, table_name):
    if model not in _UNPRICED_WARNED:
        _UNPRICED_WARNED.add(model)
        print(f"[pricing] WARNING: no {table_name} entry matches {model!r} — "
              "est_usd=None for its traffic; cumulative est_usd is now a FLOOR. "
              "Tracked in totals.unpriced_requests/unpriced_models; add rates "
              f"to {table_name}.", flush=True)


def _usd(tokens, rate_per_m):
    return round((tokens or 0) * rate_per_m / 1_000_000, 6)


def _billing(kind, model_resolved=None, usage_final=None, usage_start=None, count_tokens=None):
    """Formatted per-request billing. count_tokens is NOT billed for tokens
    (returns only an input count) — it spends request-rate-limit budget only."""
    if kind == "count_tokens":
        ct = count_tokens or {}
        return {"endpoint": "count_tokens", "billable": False,
                "note": "count_tokens not billed for tokens; consumes request-rate-limit only",
                "counted_input_tokens": ct.get("input_tokens"), "est_usd": 0.0}
    uf = usage_final or {}
    us = usage_start or {}
    cc = uf.get("cache_creation") or us.get("cache_creation") or {}
    tokens = {
        "input_tokens": uf.get("input_tokens", us.get("input_tokens")),
        "output_tokens": uf.get("output_tokens"),
        "cache_read_input_tokens": uf.get("cache_read_input_tokens", us.get("cache_read_input_tokens")),
        "cache_write_5m_tokens": cc.get("ephemeral_5m_input_tokens"),
        "cache_write_1h_tokens": cc.get("ephemeral_1h_input_tokens"),
        # flat total — fallback when the 5m/1h split is absent from the response
        "cache_write_flat_tokens": uf.get("cache_creation_input_tokens",
                                          us.get("cache_creation_input_tokens")),
        "thinking_tokens": (uf.get("output_tokens_details") or {}).get("thinking_tokens"),
        "service_tier": us.get("service_tier"),
        # fast mode (premium rates); final wins, absent => standard
        "speed": uf.get("speed", us.get("speed")),
    }
    p = _price_for(model_resolved, speed=tokens["speed"],
                   prompt_tokens=_prompt_tokens(tokens))
    est = None
    unpriced = False
    basis = "approx public list USD/1M; edit PRICES"
    if p:
        w5, w1 = tokens["cache_write_5m_tokens"], tokens["cache_write_1h_tokens"]
        if w5 is None and w1 is None and tokens["cache_write_flat_tokens"]:
            # no TTL split returned: don't silently drop the write cost — price
            # the flat total at the cheaper 5m premium and say so in the basis.
            w5 = tokens["cache_write_flat_tokens"]
            basis += "; cache_creation split absent, flat total priced at 5m rate"
        if tokens["speed"] == "fast" and p is not _price_for(
                model_resolved, prompt_tokens=_prompt_tokens(tokens)):
            basis += "; FAST MODE premium rates (usage.speed=fast)"
        est = round(_usd(tokens["input_tokens"], p["in"])
                    + _usd(tokens["output_tokens"], p["out"])
                    + _usd(tokens["cache_read_input_tokens"], p["cache_read"])
                    + _usd(w5, p["cache_write_5m"])
                    + _usd(w1, p["cache_write_1h"]), 6)
    elif model_resolved:
        # PRICING BLINDNESS guard: an unmatched model must be LOUD, not a silent
        # None that lets _totals.json keep reporting a confident under-count.
        unpriced = True
        _warn_unpriced(model_resolved, "PRICES")
    return {"endpoint": "messages", "billable": True, "model": model_resolved,
            "tokens": tokens, "est_usd": est, "unpriced": unpriced,
            "price_basis": basis}


def _billing_openai(model_resolved, usage, provider="openai"):
    """Bill an openai /responses receipt in the same shape _bump consumes.
    OpenAI's input_tokens INCLUDES the cached portion — split it out so the
    shared totals keep anthropic semantics (input = uncached at full rate,
    cache_read = cached at the discounted rate). reasoning_tokens are part of
    output_tokens on their wire, surfaced as thinking_tokens.

    provider="meta" prices the same wire shape off muse's PRICES_META (learned
    from the /muse-code/models catalog, seed = published list price)."""
    u = usage or {}
    total_in = u.get("input_tokens") or 0
    cached = (u.get("input_tokens_details") or {}).get("cached_tokens") or 0
    tokens = {
        "input_tokens": max(total_in - cached, 0),
        "output_tokens": u.get("output_tokens"),
        "cache_read_input_tokens": cached,
        "cache_write_5m_tokens": None, "cache_write_1h_tokens": None,
        "cache_write_flat_tokens": None,
        "thinking_tokens": (u.get("output_tokens_details") or {}).get("reasoning_tokens"),
        "service_tier": None,
    }
    if provider == "meta":
        from proxylab import muse as muse_mod     # lazy: muse imports core only
        table, table_name = muse_mod.PRICES_META, "PRICES_META"
        basis = ("published Muse Spark list price USD/1M (the live catalog "
                 "carries no cost rows); a Meta plan seat is API-equivalent, "
                 "never dollar-billed; edit muse.PRICES_META")
    else:
        table, table_name = PRICES_OPENAI, "PRICES_OPENAI"
        basis = ("API-equivalent USD/1M (chatgpt-plan traffic is never "
                 "dollar-billed); edit PRICES_OPENAI")
    p = _price_for(model_resolved, table=table)
    est, unpriced = None, False
    if p:
        est = round(_usd(tokens["input_tokens"], p["in"])
                    + _usd(cached, p["cached_in"])
                    + _usd(tokens["output_tokens"], p["out"]), 6)
        if p.get("source") == "catalog":
            basis = "USD/1M as published by the /muse-code/models catalog"
    elif model_resolved:
        unpriced = True
        _warn_unpriced(model_resolved, table_name)
    return {"endpoint": "responses", "billable": True, "model": model_resolved,
            "tokens": tokens, "est_usd": est, "unpriced": unpriced,
            "price_basis": basis}


def _bump(totals, bill, stop=None):
    totals["requests"] += 1
    if stop and stop.get("is_turn"):
        totals["turns"] = totals.get("turns", 0) + 1
    if stop and stop.get("stop_reason") == "refusal":
        totals["refusals"] = totals.get("refusals", 0) + 1
        # keep the FULL stop_details: the category + ToS explanation are the
        # only non-generic facts (the CLI flattens this to a toast), and the
        # /_session refusal banner renders them. `at` (epoch) lets the view
        # tell whether the captured last request IS the blocked context.
        ev = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
              "at": round(time.time(), 3),
              "model": bill.get("model"),
              "category": (stop.get("stop_details") or {}).get("category"),
              "stop_details": stop.get("stop_details"),
              "request_id": stop.get("request_id")}
        totals.setdefault("refusal_events", []).append(ev)
        del totals["refusal_events"][:-20]      # keep the last 20
    if bill.get("endpoint") == "count_tokens":
        totals["count_tokens_requests"] += 1
    else:
        totals["billed_requests"] += 1
        t = bill.get("tokens") or {}
        totals["input_tokens"] += t.get("input_tokens") or 0
        totals["output_tokens"] += t.get("output_tokens") or 0
        totals["cache_read_tokens"] += t.get("cache_read_input_tokens") or 0
        w = (t.get("cache_write_5m_tokens") or 0) + (t.get("cache_write_1h_tokens") or 0)
        totals["cache_write_tokens"] += w or (t.get("cache_write_flat_tokens") or 0)
        totals["est_usd"] = round(totals["est_usd"] + (bill.get("est_usd") or 0), 6)
        if stop and stop.get("keepwarm"):
            # setdefault: totals restored from a pre-feature _session.json lack it
            kw = totals.setdefault("keepwarm", _new_totals()["keepwarm"])
            kw["requests"] += 1
            kw["est_usd"] = round(kw["est_usd"] + (bill.get("est_usd") or 0), 6)
            kw["cache_read_tokens"] += t.get("cache_read_input_tokens") or 0
            kw["input_tokens"] += t.get("input_tokens") or 0
            kw["write_tokens"] += w or (t.get("cache_write_flat_tokens") or 0)
        if stop and stop.get("sidecall") == "classifier":
            cl = totals.setdefault("classifier", _new_totals()["classifier"])
            cl["requests"] += 1
            cl["est_usd"] = round(cl["est_usd"] + (bill.get("est_usd") or 0), 6)
            cl["cache_read_tokens"] += t.get("cache_read_input_tokens") or 0
            cl["input_tokens"] += t.get("input_tokens") or 0
            cl["write_tokens"] += w or (t.get("cache_write_flat_tokens") or 0)
        elif stop and stop.get("sidecall"):
            # any other named side-call kind (muse's goal-/skill-/verify-
            # reminder observers) is priced apart under `sidecalls.<kind>`,
            # same decomposition rule: INSIDE requests/est_usd, never a
            # second count.
            sc = totals.setdefault("sidecalls", {})
            b = sc.setdefault(stop["sidecall"], _new_totals()["classifier"])
            b["requests"] += 1
            b["est_usd"] = round(b["est_usd"] + (bill.get("est_usd") or 0), 6)
            b["cache_read_tokens"] += t.get("cache_read_input_tokens") or 0
            b["input_tokens"] += t.get("input_tokens") or 0
            b["write_tokens"] += w or (t.get("cache_write_flat_tokens") or 0)
        if bill.get("unpriced"):
            totals["unpriced_requests"] = totals.get("unpriced_requests", 0) + 1
            m = bill.get("model")
            models = totals.setdefault("unpriced_models", [])
            if m and m not in models:
                models.append(m)


def _accumulate(bill, session_key, stop=None, line=None):
    """Update the global + per-session running totals (the API never returns
    one) and enqueue both snapshots. Math runs on the event loop (cheap dict
    ops); the disk writes are handed to the background writer.

    `line` = the agent-line key (same vocabulary as report._line_key: "main"
    for the routed parent line, else the subagent instance's agent-id, role as
    fallback). When present, the same bill ALSO bumps a per-line sub-bucket
    under the session totals ("by_line"), so /_status / /_admin can answer
    "where did this session's money go" per subagent without a disk scan.
    The bucket rides INSIDE _SESSION_TOTALS -> persists in _session.json and
    restores through the existing restore path for free. Whole-session totals
    stay the top-level numbers; by_line is a decomposition, never a second
    count."""
    _bump(_TOTALS, bill, stop)
    sess = _SESSION_TOTALS[session_key]
    _bump(sess, bill, stop)
    if line:
        by = sess.setdefault("by_line", {})
        b = by.get(line)
        if b is None:
            b = by[line] = _new_totals()
        _bump(b, bill, stop)
    snap = dict(_TOTALS)
    writer_mod._enqueue_json(core_mod.LOG_DIR / "_totals.json", snap)
    # deep-copy the session snapshot: by_line nests dicts, and the writer
    # thread serializes AFTER we return — a shallow dict() would let the next
    # turn's bump race the json.dumps (dict-changed-during-iteration).
    writer_mod._enqueue_json(core_mod._session_dir(session_key) / "_session.json",
                             json.loads(json.dumps(sess)))
    return snap


def mark_compact_boundary(session_key, new_turns, prev_turns, now=None):
    """Stamp the 'since-compact' baseline for a session on the REQUEST path.

    A window's `turns_in_context` is monotonic non-decreasing (each real user
    turn adds one; tool-loop hops don't) — only a /compact shrinks it. So a
    DECREASE vs the previous main-line request is a compact boundary. We record
    the cumulative counters AT the boundary; /_status reports the delta from
    them as `since_compact`. The baseline rides INSIDE _SESSION_TOTALS ->
    persists in _session.json and restores for free (same path as by_line), so
    a proxy restart does NOT re-stamp: `prev_turns` is None after a restart
    (in-memory _CONTEXT_STATS is gone), but a base already exists -> we leave it.
    Only a genuine turns-decrease, or the true first window (no base yet),
    stamps. main-line only (subagent histories never reach here).

    new_turns/prev_turns = turns_in_context for this request and the previous
    one (prev None on the first request of this process for the session)."""
    if not session_key:
        return
    sess = _SESSION_TOTALS[session_key]
    base = sess.get("_compact_base")
    is_compact = prev_turns is not None and new_turns < prev_turns
    if base is not None and not is_compact:
        return
    sess["_compact_base"] = {"turns": sess.get("turns", 0),
                             "requests": sess.get("requests", 0),
                             "est_usd": sess.get("est_usd", 0.0),
                             "boundary_ts": now if now is not None else time.time(),
                             "compacted": bool(is_compact)}


def since_compact(tot):
    """The /_status `since_compact` object from a session-totals dict: cumulative
    counters minus the boundary baseline. None when there's no baseline yet
    (pre-feature / no traffic). Deltas clamped >=0 (float noise / restart skew)."""
    if not tot:
        return None
    base = tot.get("_compact_base")
    if not base:
        return None
    return {"turns": max(0, tot.get("turns", 0) - base.get("turns", 0)),
            "requests": max(0, tot.get("requests", 0) - base.get("requests", 0)),
            "est_usd": round(max(0.0, tot.get("est_usd", 0.0)
                                 - base.get("est_usd", 0.0)), 6),
            "boundary_ts": base.get("boundary_ts"),
            "compacted": bool(base.get("compacted"))}

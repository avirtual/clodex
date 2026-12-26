import asyncio
import contextlib
import json
import os
import re
import threading
import time
import urllib.parse

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import Response, StreamingResponse
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket

from proxylab import accounts as accounts_mod
from proxylab import billing as billing_mod
from proxylab import canary as canary_mod
from proxylab import codex as codex_mod
from proxylab import core as core_mod
from proxylab import costs as costs_mod
from proxylab import fold as fold_mod
from proxylab import hints as hints_mod
from proxylab import hints_native as hints_native_mod
from proxylab import hold as hold_mod
from proxylab import meta as meta_mod
from proxylab import muse as muse_mod
from proxylab import pinger as pinger_mod
from proxylab import prune as prune_mod
from proxylab import receipts as receipts_mod
from proxylab import report as report_mod
from proxylab import restore as restore_mod
from proxylab import spill as spill_mod
from proxylab import status as status_mod
from proxylab import subs as subs_mod
from proxylab import transforms as transforms_mod
from proxylab import views as views_mod
from proxylab import warmth as warmth_mod
from proxylab import writer as writer_mod

# (agent, marker_count) pairs already announced on console — the client-at-
# marker-budget notice prints once per layout, not per request (the per-request
# fact lives in the capture record as `client_markers_at_budget`).
_CLIENT_MARKER_SEEN = set()


class _SkipMeta(Exception):
    """Control-flow sentinel: parse failed, so the summary/meta try below has
    nothing to do — distinct from a real crash, which is counted + printed."""


def _openai_item_texts(item):
    """Text of one Responses-API input item, either content dialect."""
    return codex_mod._item_texts(item)


def _record_openai_context(obj, *, session_id, base_path, upstream_path,
                           agent, model, provider="openai"):
    """Record Codex request metadata used by /_status, /_admin, and /_session.

    Shared by the HTTP/SSE and WebSocket transports so the provider-specific
    session behavior stays identical whichever wire Codex chooses.
    """
    if not (session_id and isinstance(obj, dict)
            and base_path.rstrip("/").endswith(("/responses",
                                                "/chat/completions"))):
        return
    pinger_mod._clear_session_ended(session_id)   # live turn = resume
    # /_session context view (NOT replayable — pinger declines openai)
    pinger_mod._cache_last_request_openai(session_id, obj, upstream_path,
                                          provider=provider)
    fields = {"model": model, "agent": agent}
    try:
        inp = obj.get("input") or []
        # codex ships content as a list of blocks, muse as a bare string
        texts = [tx for it in inp if isinstance(it, dict)
                 for tx in _openai_item_texts(it)]
        joined = "\n".join(texts)
        mcwd = (re.search(r"<cwd>([^<]+)</cwd>", joined)
                or re.search(r"(?m)^Workspace root: (\S+)", joined))
        if mcwd:
            fields["cwd"] = mcwd.group(1)
        prompts = [tx for it in inp if isinstance(it, dict)
                   and it.get("role") == "user"
                   for tx in _openai_item_texts(it)
                   if tx and not tx.lstrip().startswith("<")]
        if prompts:
            fields["title"] = prompts[0].strip().splitlines()[0][:80]
    except Exception:
        pass
    writer_mod._enqueue_meta(session_id, **fields)


async def _handle_openai(request: Request, n, raw, agent, upstream_path, ts,
                         provider="openai"):
    """The /agent/<name>/openai/... path: forward to UPSTREAM_OPENAI with the
    chatgpt-backend rewrite, capture request+response, tee subscribers, price
    the receipts (API-equivalent). Deliberately NO transform/warmth/canary
    machinery — see the OPENAI/CODEX PROVIDER block up top.

    provider="meta" is the same Responses-API wire spoken by Meta's muse CLI
    (/agent/<name>/meta/...): different upstream, price table, session-id
    header and stem tag, no chatgpt rewrite/models stub, plus the CLI's
    reminder-observer side-calls filed under their parent session — see
    proxylab/muse.py. One handler, a provider switch: the wire IS the same."""
    base_path = upstream_path.split("?")[0]
    meta_wire = provider == "meta"
    upstream = muse_mod.UPSTREAM_META if meta_wire else codex_mod.UPSTREAM_OPENAI
    stats = muse_mod._MUSE_STATS if meta_wire else codex_mod._CODEX_STATS
    tag = "muse" if meta_wire else "codex"
    chatgpt_mode = (not meta_wire) and codex_mod._is_chatgpt_backend(upstream)
    stats["requests"] += 1

    # ---- observer-side decode + parse (forward the ORIGINAL bytes) ----
    body_bytes, dec_err = codex_mod._content_decode(
        raw, request.headers.get("content-encoding"))
    obj = None
    try:
        obj = json.loads(body_bytes) if body_bytes else {}
    except Exception:
        pass
    model = (obj or {}).get("model")
    # codex carries session identity in HEADERS (plus prompt_cache_key in-body)
    sidecall = parent_prefix = None
    if meta_wire:
        session_id, sidecall, parent_prefix = muse_mod._session_identity(
            request.headers, obj)
        if sidecall:
            stats["sidecalls"] += 1
    else:
        session_id = (request.headers.get("session-id")
                      or request.headers.get("thread-id")
                      or (obj or {}).get("prompt_cache_key"))
    session_key = session_id or writer_mod.NO_SESSION
    out_dir = core_mod._session_dir(session_key)
    stem = f"{n:03d}-{agent}-{tag}-{writer_mod._short_model(model)}-{ts}"

    client = request.client
    record = {"seq": n, "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
              "agent": agent, "provider": provider,
              "method": request.method, "path": upstream_path,
              "client": {"host": client.host, "port": client.port} if client else None,
              "request_headers": core_mod._safe_headers(request.headers)}
    if dec_err:
        record["decode_error"] = dec_err
    if isinstance(obj, dict):
        record["body"] = obj
        inp = obj.get("input") or []
        record["summary"] = {
            "model": model, "session_id": session_id,
            "instructions_chars": len(obj.get("instructions") or ""),
            "n_input": len(inp) if isinstance(inp, list) else None,
            "n_tools": len(obj.get("tools") or []),
            "tool_names": [t.get("name") or t.get("type")
                           for t in (obj.get("tools") or [])
                           if isinstance(t, dict)],
            "reasoning": obj.get("reasoning"),
            "prompt_cache_key": obj.get("prompt_cache_key"),
            "store": obj.get("store"), "stream": obj.get("stream"),
        }
        if meta_wire:
            record["summary"]["sidecall"] = sidecall
            record["summary"]["n_functions"] = len(
                muse_mod._flatten_namespace_tools(obj.get("tools")))
        # a side-call never owns the session's cwd/title/last-request view
        if not sidecall:
            _record_openai_context(obj, session_id=session_id, base_path=base_path,
                                   upstream_path=upstream_path, agent=agent,
                                   model=model, provider=provider)
    elif raw:
        record["body_raw"] = body_bytes.decode("utf-8", "replace")[:4000]
    # an orphan side-call (parent main call not seen YET — it fires before
    # the main call of the same prompt) files its request capture at receipt
    # time, once the parent has had the stream's duration to show up
    if parent_prefix is None:
        writer_mod._enqueue_json(out_dir / f"{stem}.request.json", record)

    # ---- /v1/models stub (chatgpt backend has no platform model list) ----
    if chatgpt_mode and base_path.rstrip("/").endswith("/models"):
        out = {"models": [{"id": mid, "object": "model",
                           "created": int(time.time()), "owned_by": "openai"}
                          for mid in codex_mod.CODEX_MODELS_STUB],
               "object": "list"}
        writer_mod._enqueue_json(out_dir / f"{stem}.response.json",
                      {"seq": n, "agent": agent, "provider": "openai",
                       "endpoint": "models", "status_code": 200,
                       "stub": True, "body": out})
        return Response(json.dumps(out), media_type="application/json")

    # ---- forward (original bytes; auth rewritten for the chatgpt backend) ----
    fwd_headers = {k: v for k, v in request.headers.items()
                   if k.lower() not in core_mod._HOP}
    fwd_headers["accept-encoding"] = "identity"   # readable SSE for the capture
    up_path = upstream_path
    if chatgpt_mode:
        up_path, fwd_headers = codex_mod._rewrite_chatgpt_request(up_path, fwd_headers)
    req = core_mod._client.build_request(request.method, upstream + up_path,
                                headers=fwd_headers, content=raw)
    up = await core_mod._client.send(req, stream=True)
    resp_headers = {k: v for k, v in up.headers.items()
                    if k.lower() not in {"connection", "transfer-encoding",
                                         "content-length", "keep-alive"}}
    # POST /responses|/chat/completions IS the model wire — capture + tee it
    # path-based, never content-type-based (success can ship with NO
    # content-type header at all on the chatgpt backend)
    is_model_call = (request.method == "POST"
                     and base_path.rstrip("/").endswith(("/responses",
                                                         "/chat/completions")))
    chunks = []
    # Generic subscriber tee (SUBSCRIBERS.md); every request here is /agent/-
    # routed by construction, so the agent identity gate is the route itself.
    sub_tee = (subs_mod._tee_for(agent, session_id, f"{n}-{ts}", wire=provider)
               if is_model_call else None)

    async def body_iter():
        try:
            async for chunk in up.aiter_raw():
                if is_model_call:
                    chunks.append(chunk)
                yield chunk
                if sub_tee is not None:  # after yield: client bytes come first
                    sub_tee.feed(chunk)
        finally:
            if sub_tee is not None:
                sub_tee.close()
            await up.aclose()
            sid, skey, odir = session_id, session_key, out_dir
            if parent_prefix is not None:
                parent = muse_mod._resolve_parent(parent_prefix)
                if parent:
                    sid, skey, odir = parent, parent, core_mod._session_dir(parent)
                    record["summary"]["session_id"] = parent
                    record["summary"]["deferred_parent"] = True
                    stats["sidecalls_deferred"] += 1
                writer_mod._enqueue_json(odir / f"{stem}.request.json", record)
            if is_model_call and chunks:
                blob = b"".join(chunks)
                writer_mod._enqueue_bytes(odir / f"{stem}.response.sse", blob)
                # everything derived from the finished response — billing,
                # view state, capture, subscriber receipt — lives in receipts
                receipts_mod.openai(
                    blob, n=n, ts=ts, agent=agent, model=model,
                    session_id=sid, session_key=skey,
                    out_dir=odir, stem=stem, status_code=up.status_code,
                    resp_headers=dict(up.headers),
                    tee_text=(sub_tee.text if sub_tee is not None else None),
                    provider=provider, sidecall=sidecall)

    return StreamingResponse(body_iter(), status_code=up.status_code,
                             headers=resp_headers,
                             media_type=up.headers.get("content-type"))


async def _handle_meta_product(request: Request, n, raw, ts):
    """Root /muse-code/* (model catalog, config, telemetry, feedback…): muse
    requests these at the ORIGIN with the --base-url path prefix dropped, and a
    4xx on the catalog aborts the run, so they pass through to the meta origin
    unrouted (agent "ext", no session). The catalog response is the price
    source: its per-model cost rows are learned into PRICES_META."""
    muse_mod._MUSE_STATS["product_requests"] += 1
    path = request.url.path
    if request.url.query:
        path += "?" + request.url.query
    fwd_headers = {k: v for k, v in request.headers.items()
                   if k.lower() not in core_mod._HOP}
    fwd_headers["accept-encoding"] = "identity"
    req = core_mod._client.build_request(request.method,
                                         muse_mod.UPSTREAM_META_ORIGIN + path,
                                         headers=fwd_headers, content=raw)
    up = await core_mod._client.send(req)
    body = up.content
    is_catalog = request.url.path.rstrip("/").endswith("/muse-code/models")
    if is_catalog:
        out_dir = core_mod._session_dir(writer_mod.NO_SESSION)
        rec = {"seq": n, "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
               "agent": "ext", "provider": "meta", "endpoint": "catalog",
               "method": request.method, "path": path,
               "status_code": up.status_code,
               "request_headers": core_mod._safe_headers(request.headers),
               "response_headers": core_mod._safe_headers(up.headers)}
        try:
            rec["body"] = json.loads(body)
        except Exception:
            rec["body_raw"] = body.decode("utf-8", "replace")[:4000]
        if up.status_code < 400:
            rec["catalog_learned"] = muse_mod.learn_catalog(rec.get("body"))
        writer_mod._enqueue_json(out_dir / f"{n:03d}-ext-muse-catalog-{ts}.response.json", rec)
        print(f"[muse] #{n} catalog -> {up.status_code} "
              f"learned={rec.get('catalog_learned')}", flush=True)
    resp_headers = {k: v for k, v in up.headers.items()
                    if k.lower() not in {"connection", "transfer-encoding",
                                         "content-length", "keep-alive",
                                         "content-encoding"}}
    return Response(body, status_code=up.status_code, headers=resp_headers)


def _upstream_websocket_url(base_url, upstream_path):
    """Convert an HTTP(S) upstream base + path to a WS(S) endpoint."""
    if base_url.startswith("https://"):
        return "wss://" + base_url[len("https://"):].rstrip("/") + upstream_path
    if base_url.startswith("http://"):
        return "ws://" + base_url[len("http://"):].rstrip("/") + upstream_path
    return base_url.rstrip("/") + upstream_path


def _websocket_forward_headers(headers):
    """Headers safe to pass as additional headers on a fresh WS handshake."""
    blocked = set(core_mod._HOP) | {
        "accept-encoding", "connection", "host", "sec-websocket-accept",
        "sec-websocket-extensions", "sec-websocket-key", "sec-websocket-protocol",
        "sec-websocket-version", "upgrade",
    }
    return {k: v for k, v in headers.items() if k.lower() not in blocked}


def _websocket_sendable_close_code(code, fallback=1000):
    """Return a WebSocket close code legal to send on the wire.

    ASGI/websockets can report synthetic close codes such as 1005/1006/1015.
    Those are diagnostic values only; sending them in a close frame raises
    ProtocolError and turns an otherwise successful tunnel into a noisy relay
    failure.
    """
    try:
        code = int(code)
    except (TypeError, ValueError):
        return fallback
    if code in {1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011,
                1012, 1013, 1014}:
        return code
    if 3000 <= code <= 4999:
        return code
    return fallback


def _websocket_close_reason(reason, fallback=""):
    """Return a close reason that fits the 123-byte WebSocket limit."""
    reason = fallback if reason is None else str(reason)
    raw = reason.encode("utf-8")
    if len(raw) <= 123:
        return reason
    return raw[:123].decode("utf-8", "ignore")


async def _websockets_connect(url, headers, subprotocols=None, user_agent=None):
    """websockets.connect compatibility shim across 10.x-15.x keyword names."""
    try:
        import websockets
    except Exception as e:  # pragma: no cover - dependency/runtime guard
        raise RuntimeError(
            "WebSocket proxy support requires the 'websockets' package; "
            "install from requirements.txt"
        ) from e
    kwargs = {"subprotocols": subprotocols or None, "open_timeout": 5,
              "ping_interval": None}
    if user_agent is not None:
        kwargs["user_agent_header"] = user_agent
    try:
        return await websockets.connect(url, additional_headers=headers, **kwargs)
    except TypeError:
        kwargs.pop("user_agent_header", None)  # websockets<14 used extra_headers only
        return await websockets.connect(url, extra_headers=headers, **kwargs)


# Connection-level frame-log chunk size. The log used to accumulate for the
# connection's whole life and write once at close — codex 0.141 keeps ONE WS up
# for the entire conversation, so a day-long session grew it unboundedly in RSS
# and a crash lost all of it. Chunked flushing bounds both (≤ ~2 MB per chunk at
# 1000-ch previews; crash loses at most the current chunk).
_WS_FRAMES_FLUSH = 2000


async def websocket_handler(websocket: WebSocket):
    """Tunnel Codex /responses WebSockets to the OpenAI/ChatGPT upstream.

    HTTP/SSE remains the canonical captured path. This WS path is deliberately a
    transparent tunnel with lightweight frame capture so Codex clients that try
    WS first do not fall through as HTTP GET /responses and produce noisy 405s.
    """
    path = websocket.url.path
    mo = codex_mod._ROUTE_OPENAI.match(path)
    if not mo:
        await websocket.close(code=1008)
        return

    n = next(core_mod._counter)
    ts = time.strftime("%H%M%S")
    agent = mo.group("name")
    upstream_path = mo.group("rest") or "/"
    if websocket.url.query:
        upstream_path += "?" + websocket.url.query
    base_path = upstream_path.split("?")[0]
    chatgpt_mode = codex_mod._is_chatgpt_backend(codex_mod.UPSTREAM_OPENAI)
    codex_mod._CODEX_STATS["requests"] += 1

    session_id = (websocket.headers.get("session-id")
                  or websocket.headers.get("thread-id"))
    session_key = session_id or writer_mod.NO_SESSION
    out_dir = core_mod._session_dir(session_key)
    stem = f"{n:03d}-{agent}-codex-ws-{ts}"
    client = websocket.client
    record = {"seq": n, "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
              "agent": agent, "provider": "openai", "transport": "websocket",
              "method": "WEBSOCKET", "path": upstream_path,
              "client": {"host": client.host, "port": client.port} if client else None,
              "request_headers": core_mod._safe_headers(websocket.headers)}
    writer_mod._enqueue_json(out_dir / f"{stem}.request.json", record)

    fwd_headers = _websocket_forward_headers(websocket.headers)
    user_agent = fwd_headers.pop("user-agent", None)
    requested_subprotocols = [p.strip() for p in
                              (websocket.headers.get("sec-websocket-protocol") or "").split(",")
                              if p.strip()]
    up_path = upstream_path
    if chatgpt_mode:
        up_path, fwd_headers = codex_mod._rewrite_chatgpt_request(up_path, fwd_headers)
    upstream_url = _upstream_websocket_url(codex_mod.UPSTREAM_OPENAI, up_path)

    frames = []
    frames_out = {"part": 0, "written": 0}

    def flush_frames():
        if not frames:
            return
        part = frames_out["part"]
        writer_mod._enqueue_json(
            out_dir / f"{stem}.frames-{part:03d}.json",
            {"seq": n, "agent": agent, "provider": "openai",
             "transport": "websocket", "part": part, "frames": list(frames)})
        frames_out["part"] += 1
        frames_out["written"] += len(frames)
        frames.clear()

    def log_frame(entry):
        frames.append(entry)
        if len(frames) >= _WS_FRAMES_FLUSH:
            flush_frames()

    close_status = {"client": None, "upstream": None, "error": None}

    try:
        up = await _websockets_connect(upstream_url, fwd_headers,
                                       subprotocols=requested_subprotocols,
                                       user_agent=user_agent)
    except Exception as e:
        codex_mod._CODEX_STATS["errors"] += 1
        close_status["error"] = f"connect: {type(e).__name__}: {e}"
        writer_mod._enqueue_json(out_dir / f"{stem}.transport.json",
                     {"seq": n, "agent": agent, "provider": "openai",
                      "transport": "websocket", "endpoint": base_path,
                      "status": "connect_failed", "upstream_url": upstream_url,
                      "error": close_status["error"]})
        await websocket.close(code=1011)
        return

    await websocket.accept(subprotocol=getattr(up, "subprotocol", None))
    client_gone = {"value": False}
    # PER-TURN capture state. Codex 0.141 multiplexes the WHOLE conversation over
    # ONE long-lived WS connection (a response.create / response.completed pair per
    # turn), so capture MUST be per-RESPONSE, not once-per-connection — the original
    # latched on the first turn (model_seen / receipt_done set once) and silently
    # dropped every turn after it, leaving an active session looking uncaptured.
    # Each response.create opens a fresh turn (own seq+stem, own frame buffer); each
    # terminal event finalizes THAT turn and resets for the next. The connection
    # stem/n stay reserved for the handshake .request.json + transport.json.
    turn = {"n": None, "stem": None, "model": None, "frames": [], "open": False,
            "count": 0, "ts": None}

    def maybe_record_request_obj(data):
        try:
            obj = json.loads(data)
        except Exception:
            return
        if not isinstance(obj, dict) or obj.get("type") != "response.create":
            return
        turn["n"] = next(core_mod._counter)
        turn["ts"] = time.strftime("%H%M%S")
        turn["stem"] = f"{turn['n']:03d}-{agent}-codex-ws-{turn['ts']}"
        turn["model"] = obj.get("model")
        turn["frames"] = []
        turn["open"] = True
        turn["count"] += 1
        _record_openai_context(obj, session_id=session_id, base_path=base_path,
                               upstream_path=upstream_path, agent=agent,
                               model=turn["model"])
        writer_mod._enqueue_json(out_dir / f"{turn['stem']}.request.body.json", obj)

    def maybe_finalize_ws_receipt(data):
        if not turn["open"]:
            return
        try:
            obj = json.loads(data)
        except Exception:
            return
        if not isinstance(obj, dict) or obj.get("type") not in (
                "response.completed", "response.incomplete",
                "response.failed", "error"):
            return
        blob = "".join(f"data: {frame}\n\n" for frame in turn["frames"])
        raw = blob.encode("utf-8")
        writer_mod._enqueue_bytes(out_dir / f"{turn['stem']}.response.sse", raw)
        # per-turn ts, not the connection-open one: all turns on a multiplexed
        # connection would otherwise share one stale receipt timestamp
        receipts_mod.openai(
            raw, n=turn["n"], ts=turn["ts"] or ts, agent=agent, model=turn["model"],
            session_id=session_id, session_key=session_key,
            out_dir=out_dir, stem=turn["stem"], status_code=200, resp_headers={})
        turn["open"] = False

    async def client_to_upstream():
        try:
            while True:
                msg = await websocket.receive()
                typ = msg.get("type")
                if typ == "websocket.disconnect":
                    client_gone["value"] = True
                    close_status["client"] = {"code": msg.get("code"),
                                               "reason": msg.get("reason")}
                    await up.close(
                        code=_websocket_sendable_close_code(msg.get("code"),
                                                            fallback=1001),
                        reason=_websocket_close_reason(
                            msg.get("reason"), fallback="client disconnected"),
                    )
                    break
                if "text" in msg:
                    data = msg["text"]
                    maybe_record_request_obj(data)
                    log_frame({"dir": "client", "type": "text",
                                   "bytes": len(data.encode("utf-8")),
                                   "preview": data[:1000]})
                    await up.send(data)
                elif "bytes" in msg:
                    data = msg["bytes"]
                    log_frame({"dir": "client", "type": "bytes",
                                   "bytes": len(data),
                                   "preview_hex": data[:128].hex()})
                    await up.send(data)
        except Exception as e:
            if not client_gone["value"]:
                close_status["error"] = close_status["error"] or f"client_to_upstream: {type(e).__name__}: {e}"
            with contextlib.suppress(Exception):
                await up.close(code=1011, reason="client relay failed")

    async def upstream_to_client():
        try:
            async for data in up:
                if isinstance(data, str):
                    if turn["open"]:
                        turn["frames"].append(data)
                    log_frame({"dir": "upstream", "type": "text",
                                   "bytes": len(data.encode("utf-8")),
                                   "preview": data[:1000]})
                    await websocket.send_text(data)
                    maybe_finalize_ws_receipt(data)
                else:
                    log_frame({"dir": "upstream", "type": "bytes",
                                   "bytes": len(data),
                                   "preview_hex": data[:128].hex()})
                    await websocket.send_bytes(data)
        except Exception as e:
            if not client_gone["value"]:
                close_status["error"] = close_status["error"] or f"upstream_to_client: {type(e).__name__}: {e}"
        finally:
            close_status["upstream"] = {"code": getattr(up, "close_code", None),
                                         "reason": getattr(up, "close_reason", None)}
            if not client_gone["value"]:
                with contextlib.suppress(Exception):
                    await websocket.close(
                        code=_websocket_sendable_close_code(
                            getattr(up, "close_code", None), fallback=1011),
                        reason=_websocket_close_reason(
                            getattr(up, "close_reason", None),
                            fallback="upstream closed"),
                    )

    try:
        tasks = [asyncio.create_task(client_to_upstream()),
                 asyncio.create_task(upstream_to_client())]
        done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        for task in pending:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        for task in done:
            task.result()
    except Exception as e:
        codex_mod._CODEX_STATS["errors"] += 1
        close_status["error"] = close_status["error"] or f"relay: {type(e).__name__}: {e}"
    finally:
        with contextlib.suppress(Exception):
            await up.close()
        flush_frames()
        writer_mod._enqueue_json(out_dir / f"{stem}.transport.json",
                     {"seq": n, "agent": agent, "provider": "openai",
                      "transport": "websocket", "endpoint": base_path,
                      "upstream_url": upstream_url, "status": "closed",
                      "close": close_status, "n_frames": frames_out["written"],
                      "frames_parts": frames_out["part"],
                      "turns_captured": turn["count"],
                      "turn_open_at_close": turn["open"]})


# /_compact's `path` param names a file the endpoint may REWRITE (backed up +
# atomic, but still a localhost write primitive). Confine it to the transcript
# tree(s): real consumers (clodex compactOnResume) always resolve under
# ~/.claude/projects. Colon-separated env override for non-standard homes; the
# offline CLI (python3 -m proxylab.bake_session) is intentionally unconfined —
# running it is an operator action, not a network surface.
COMPACT_PATH_ROOTS = [os.path.realpath(os.path.expanduser(p))
                      for p in os.environ.get("COMPACT_PATH_ROOTS",
                                              "~/.claude/projects").split(":")
                      if p.strip()]


def _compact_path_allowed(path):
    rp = os.path.realpath(os.path.expanduser(path))
    return rp, any(rp == root or rp.startswith(root.rstrip("/") + "/")
                   for root in COMPACT_PATH_ROOTS)


def _endpoint_auth_ok(auth_header, token_param):
    """Control-plane gate predicate (see the handler's gate block). Reads
    core_mod.ENDPOINT_TOKEN live so a scratch A/B can flip it on the module."""
    tok = core_mod.ENDPOINT_TOKEN
    if not tok:
        return True
    return auth_header == f"Bearer {tok}" or token_param == tok


def _session_filters(q):
    """Parse the shared session-list filters off a query string, for /_status
    and /_admin alike (one parser so the JSON and the HTML can never disagree
    about what `hide=brief-*` means). Repeatable and comma-separated both work;
    `ended=0` drops sessions that already reported SessionEnd. Empty/whitespace
    globs are discarded rather than matching everything."""
    def _globs(key):
        out = []
        for raw in q.getlist(key):
            out.extend(g.strip() for g in raw.split(",") if g.strip())
        return out
    return {"agent_globs": _globs("agent"),
            "hide_globs": _globs("hide"),
            "hide_ended": q.get("ended") in ("0", "no", "false")}


def _costs_error_html(params, err):
    return views_mod._render_costs_html(params, None, error=str(err),
                                        presets=costs_mod.presets())


async def _costs_error_page(params, err):
    return Response(await run_in_threadpool(_costs_error_html, params, err),
                    status_code=400, media_type="text/html; charset=utf-8")


async def handler(request: Request) -> Response:
    # ---- HEAD preflight (CLI >= Bun-1.4 builds, 2026-07-20) -------------------
    # Newer claude CLIs HEAD the ANTHROPIC_BASE_URL once at startup as a
    # reachability check and refuse to run ("issue with the selected model")
    # on a non-2xx. Answer locally: a HEAD carries no body to observe, and
    # forwarding it upstream with the agent prefix stripped would just 404.
    if request.method == "HEAD":
        return Response(status_code=200,
                        headers={"X-Wirescope-Version": core_mod.VERSION})

    # ---- identity: "is this our proxy?" handshake for subscribers -------------
    # GET /_identity — read-only, unauthenticated, spends nothing. Lets a
    # consumer confirm product == "wirescope" + read capabilities/protocols
    # before it registers / pulls stats / warms cache (see SUBSCRIBERS.md).
    if request.method == "GET" and request.url.path.rstrip("/") == "/_identity":
        res = status_mod._identity()
        return Response(json.dumps(res, indent=2),
                        media_type="application/json",
                        headers={"X-Wirescope-Version": core_mod.VERSION})

    # ---- control-plane auth gate (opt-in; open item (g)) ----------------------
    # ENDPOINT_TOKEN set → every /_ endpoint below this line requires it
    # (/_identity above stays open — it's the discovery handshake and spends
    # nothing). One rule for the whole surface instead of a per-endpoint
    # classification to get wrong; /_subscribe's own SUBSCRIBERS_TOKEN still
    # applies on top. Accepts Bearer header or ?token= (the HTML views are
    # browser-visited). Unset (default) = open, exactly as before.
    if request.url.path.rstrip("/").startswith("/_") and not _endpoint_auth_ok(
            request.headers.get("authorization", ""),
            request.query_params.get("token")):
        return Response(json.dumps({"error": "unauthorized"}),
                        status_code=401, media_type="application/json")

    # ---- status: what sessions are tracked + warmth/hold/identity/cost --------
    # GET /_status[?session=<id>][&all=1][&agent=<glob>][&hide=<glob>][&ended=0]
    # — read-only, spends nothing.
    if request.method == "GET" and request.url.path.rstrip("/") == "/_status":
        q = request.query_params
        res = status_mod._status_snapshot(
            session=q.get("session"),
            all_sessions=q.get("all") in ("1", "yes", "true"),
            **_session_filters(q))
        return Response(json.dumps(res, indent=2), media_type="application/json")

    # ---- context: tool rosters loaded for a session (main + each subagent) -----
    # GET /_context?session=<id> — read-only, spends nothing. Surfaces what
    # /_status deliberately omits: the actually-forwarded tool set per agent line
    # (post-transform, so wirescope trims show). In-memory only; cold/ended
    # sessions return agents=[] + note.
    if request.method == "GET" and request.url.path.rstrip("/") == "/_context":
        sess = request.query_params.get("session")
        if not sess:
            return Response(json.dumps({"error": "session required"}),
                            status_code=400, media_type="application/json")
        util = request.query_params.get("utilization") in ("1", "yes", "true")
        # `utilization=1` walks the session's capture dir. That is fast now, but
        # it is still unbounded disk work inside an async handler, and a
        # synchronous scan here stalls the EVENT LOOP — i.e. every seat's live
        # turn queues behind one human's popover click (measured before the fix:
        # a 23s scan held an otherwise 0.9ms /_identity for 21.9s). Off the loop.
        # The plain in-memory path stays inline; it is a dict lookup.
        res = (await run_in_threadpool(status_mod._context_snapshot, sess,
                                       utilization=True)
               if util else status_mod._context_snapshot(sess))
        return Response(json.dumps(res, indent=2), media_type="application/json")

    # GET /_subagents?session=<sid>&child=<key>[&detail=1][&maxlen=N] — on-demand
    # per-subagent detail for a popover: latest assistant text + tool from that
    # instance's last forwarded request body (one turn stale; never the in-flight
    # stream). `child` = the sub_agents[].key from /_status. Read-only, in-memory,
    # OFF the 5s poll path (transcripts are heavy). found:false + reason
    # (unknown_child|no_request_body|session_cold) for the absent cases — all 200,
    # 400 only on missing params (action-endpoint convention). `maxlen` clamps
    # string values in-place so a popover never pulls full file bodies.
    if request.method == "GET" and request.url.path.rstrip("/") == "/_subagents":
        q = request.query_params
        sess, child = q.get("session"), q.get("child")
        if not sess or not child:
            return Response(json.dumps({"error": "session and child required"}),
                            status_code=400, media_type="application/json")
        try:
            maxlen = int(q.get("maxlen")) if q.get("maxlen") else None
        except (TypeError, ValueError):
            maxlen = None
        res = status_mod._subagent_detail(sess, child, maxlen=maxlen)
        return Response(json.dumps(res, indent=2), media_type="application/json")

    # POST /_compact?session=<id>&path=<jsonl> — offline transcript compaction
    # (the bake): rewrite a parked session's JSONL on disk to the maximal SAFE-to-
    # drop set (today: thinking-only), preserving session_id so `--resume` still
    # resolves. Bakes ⊆ safe-to-drop (model-correctness, owned in-repo by
    # bake_session); the wire-delta it produces is a COST signal, not a safety gate
    # — reported in `wire_delta` so a consumer fires it on COLD resume (re-cache
    # unavoidable there) and warns on a warm "slim now". Integrity-gated + backed
    # up + atomic: on any problem returns {ok:false, reason} (200) so the caller
    # resumes the ORIGINAL untouched. `path` is required (the consumer resolves it;
    # we never guess and overwrite). 400 only on missing params.
    if request.method == "POST" and request.url.path.rstrip("/") == "/_compact":
        q = request.query_params
        sess, path = q.get("session"), q.get("path")
        if not sess or not path:
            return Response(json.dumps({"error": "session and path required"}),
                            status_code=400, media_type="application/json")
        # `level` = the consumer's intended bake DEPTH (at cold restore it holds
        # the intent; the proxy has no live override to read). v1 bakes THINKING
        # ONLY regardless of level — thinking is always model-safe (whole-block
        # delete, signature never touched) and it's the durable win whenever the
        # wire was carrying it. The L2 FOLD-bake (edit-ack/failed-call) is a
        # different risk class (durable content MUTATION in the transcript, not a
        # deletion) and stays a wire-only transform for now -> reported, not yet
        # applied. So `baked_families` is the authoritative "what actually changed".
        try:
            level = int(q.get("level")) if q.get("level") is not None else None
        except (TypeError, ValueError):
            level = None
        # confinement before any file I/O: outside the transcript roots ->
        # {ok:false} at 200 (action-endpoint convention: HTTP status = request
        # validity; the consumer keys on `ok` and resumes the original).
        rp, allowed = _compact_path_allowed(path)
        if not allowed:
            return Response(json.dumps({"ok": False, "reason": "path_outside_root",
                                        "path": path,
                                        "roots": COMPACT_PATH_ROOTS}),
                            media_type="application/json")
        from proxylab import bake_session
        res = bake_session.compact_file(rp, expect_session=sess)
        res["session"] = sess
        res["requested_level"] = level
        res["baked_families"] = ["thinking"]
        if level is not None and level >= 2:
            res["folds_deferred"] = True   # L2 folds stay wire-only in v1
        if "carriage_tokens_removed_est" in res:    # consumer-friendly alias
            res["tokens_removed"] = res["carriage_tokens_removed_est"]
        # warmth at compaction time + whether this session's wire was ALREADY
        # being thinking-stripped live -> the cost classification of what we
        # removed: already_live = bytes the wire dropped anyway (disk/CPU win,
        # free recycle); wire_carried = bytes the wire still shipped (durable
        # token win, but a one-time re-cache on the next forward).
        wq = warmth_mod.warmth_query(session=sess)
        res["warmth_state"] = ("warm" if wq.get("warm")
                               else "cold" if wq.get("found") else "absent")
        st = status_mod._strip_state(sess)
        stripped_live = (st["configured_level"] >= 1
                         and (st.get("guard") or {}).get("decision") == "strip")
        if res.get("ok") and not res.get("noop"):
            # pure-thinking turns are the ONE case bake diverges from live-strip
            # (live-strip's empty-content guard KEEPS an all-thinking turn it can't
            # empty; bake deletes it). So on a strip-ACTIVE session the bake is
            # byte-identical to the wire — hence pure cache RECYCLE — IFF
            # pure_thinking_turns == 0; each such turn re-caches once even when
            # strip is live (then permanently slimmer than live-strip can manage).
            pure = res.get("pure_thinking_turns", 0)
            res["wire_delta"] = {
                "thinking_stripped_live": stripped_live,
                "pure_thinking_turns": pure,
                "byte_identical_to_live_wire": bool(stripped_live and pure == 0),
                "classification": (
                    "already_live" if (stripped_live and pure == 0)
                    else "pure_thinking_recache" if stripped_live
                    else "wire_carried"),
                "note": (
                    "byte-identical to the live-stripped wire — pure cache recycle, "
                    "disk/CPU only" if (stripped_live and pure == 0) else
                    f"strip is live, but {pure} pure-thinking turn(s) bake out beyond "
                    "what live-strip can drop — one-time re-cache there, then slimmer "
                    "forever" if stripped_live else
                    "removed wire-carried bytes — durable token win, "
                    "one-time re-cache on next forward")}
        return Response(json.dumps(res, indent=2), media_type="application/json")

    # GET /_report?session=<id>[&detail=1] — read-only, spends nothing. The
    # per-session cost/efficiency report (where the tokens AND dollars went +
    # findings + verdict). DISK-based (works on ended/historical sessions),
    # heavy (scans the whole capture dir) -> on-demand only, off the poll path.
    if request.method == "GET" and request.url.path.rstrip("/") == "/_report":
        sess = request.query_params.get("session")
        if not sess:
            return Response(json.dumps({"error": "session required"}),
                            status_code=400, media_type="application/json")
        detail = request.query_params.get("detail") in ("1", "yes", "true")
        res = report_mod.session_report(sess, detail=detail)
        return Response(json.dumps(res, indent=2), media_type="application/json")

    # GET /_bust?session=<id> — read-only cache-divergence forensics. Per main-line
    # transition: WHERE the prefix first diverged (survived-prefix depth from the
    # receipt + the byte-change vs the previous turn) and HOW BIG the re-write was,
    # flagging the actionable static-prefix busts (a model swap, a date rollover)
    # apart from routine cold-resume history rewrites. DISK-based, on-demand.
    if request.method == "GET" and request.url.path.rstrip("/") == "/_bust":
        sess = request.query_params.get("session")
        if not sess:
            return Response(json.dumps({"error": "session required"}),
                            status_code=400, media_type="application/json")
        # `transitions` (one entry per turn) is the bulk of the payload and no
        # summary consumer reads it -> behind ?detail=1, like /_report's `series`.
        detail = request.query_params.get("detail") in ("1", "yes", "true")
        res = report_mod.bust_series(sess, detail=detail)
        return Response(json.dumps(res, indent=2), media_type="application/json")

    # ---- capture-dir retention -------------------------------------------------
    # GET /_prune — free size readout: where the disk went + what the default
    # cutoffs would reclaim (one fs walk, nothing deleted). POST /_prune?
    # older_than=30d[&tier=receipts|full][&scope=sessions|no-session|all]
    # [&dry_run=1] — execute a prune pass. older_than is REQUIRED (destructive
    # endpoint, no implicit default) and floored at 1h; warm/held sessions and
    # anything with recent activity are never touched (proxylab/prune.py).
    # Action-endpoint convention: 400 only for malformed input; outcome in body.
    if request.url.path.rstrip("/") == "/_prune":
        if request.method == "GET":
            # Sizing every session dir is unbounded disk work, so it goes off
            # the event loop for the same reason the /_context scan does: a
            # synchronous walk here stalls every seat's live turn behind one
            # readout. Memoized (prune.prune_scan), so the steady-state call is
            # ~0.13s — but the first call after a restart is the full cold walk,
            # which is exactly the case that must not block the loop.
            res = await run_in_threadpool(prune_mod.prune_scan)
            return Response(json.dumps(res, indent=2),
                            media_type="application/json")
        if request.method == "POST":
            q = request.query_params
            age = prune_mod._parse_age(q.get("older_than"))
            if age is None or age < prune_mod._MIN_AGE_S:
                return Response(json.dumps(
                    {"error": "older_than required (e.g. 30d / 12h), min 1h"}),
                    status_code=400, media_type="application/json")
            tier = q.get("tier") or "receipts"
            scope = q.get("scope") or "all"
            if tier not in ("receipts", "full") or scope not in (
                    "sessions", "no-session", "all"):
                return Response(json.dumps(
                    {"error": "tier in {receipts,full}; "
                              "scope in {sessions,no-session,all}"}),
                    status_code=400, media_type="application/json")
            dry = q.get("dry_run") in ("1", "yes", "true")
            # Off the loop for the same reason as the GET, and more so: this one
            # walks every dir AND unlinks, so it is the longest-running handler
            # in the proxy.
            res = await run_in_threadpool(prune_mod.prune, age, tier=tier,
                                          scope=scope, dry_run=dry)
            if not dry:
                print(f"[prune] tier={tier} scope={scope} "
                      f"older_than={q.get('older_than')} -> "
                      f"{res['files_deleted']} files / "
                      f"{res['bytes_reclaimed'] / 1e6:.1f} MB reclaimed "
                      f"({res['sessions_pruned']} sessions)", flush=True)
            return Response(json.dumps(res, indent=2),
                            media_type="application/json")

    if request.method == "GET" and request.url.path.rstrip("/") == "/_costs":
        params = dict(request.query_params)
        page = params.get("html") in ("1", "yes", "true")
        try:
            res = await run_in_threadpool(costs_mod.query, params)
        except ValueError as e:
            if page:
                return await _costs_error_page(params, e)
            return Response(json.dumps({"error": str(e)}), status_code=400,
                            media_type="application/json")
        if page:
            return Response(await run_in_threadpool(views_mod._render_costs_html,
                                                    params, res, res["presets"]),
                            media_type="text/html; charset=utf-8")
        return Response(json.dumps(res, indent=2), media_type="application/json")

    if (request.url.path.rstrip("/") == "/_costs/presets"
            and request.method in ("POST", "DELETE")):
        if request.method == "DELETE":
            try:
                removed = await run_in_threadpool(costs_mod.delete_preset,
                                                  request.query_params.get("name"))
            except ValueError as e:
                return Response(json.dumps({"error": str(e)}), status_code=400,
                                media_type="application/json")
            return Response(json.dumps({"ok": True, "removed": removed}),
                            media_type="application/json")
        raw = await request.body()
        try:
            body = json.loads(raw or b"null")
        except ValueError:
            body = None
        form = not isinstance(body, dict) and request.headers.get(
            "content-type", "").startswith("application/x-www-form-urlencoded")
        if form:
            body = dict(urllib.parse.parse_qsl(raw.decode("utf-8", "replace")))
        tok = request.query_params.get("token")
        try:
            if not isinstance(body, dict):
                raise ValueError('body: expected JSON {"name": ..., "params": ...}')
            row = await run_in_threadpool(costs_mod.save_preset, body.get("name"),
                                          body.get("params"))
        except ValueError as e:
            if form:
                echo = dict(urllib.parse.parse_qsl(str(body.get("params") or "")))
                if tok:
                    echo["token"] = tok
                return await _costs_error_page(echo, e)
            return Response(json.dumps({"error": str(e)}), status_code=400,
                            media_type="application/json")
        if form:
            return Response(status_code=303, headers={
                "location": views_mod._costs_page_href(row["params"],
                                                       {"token": tok})})
        return Response(json.dumps({"ok": True, "preset": row}),
                        media_type="application/json")

    # ---- timeline page: per-request cost evolution, for humans -----------------
    # GET /_timeline?session=<id> — read-only HTML render of the cost-over-time
    # dashboard (the visual companion to /_report?detail=1). DISK-based, heavy,
    # on-demand only (same cost profile as /_report).
    if request.method == "GET" and request.url.path.rstrip("/") == "/_timeline":
        sess = request.query_params.get("session")
        if not sess:
            return Response("missing ?session=", status_code=400,
                            media_type="text/plain")
        rep = report_mod.session_report(sess, detail=True)
        return Response(views_mod._render_timeline_html(sess, rep),
                        media_type="text/html; charset=utf-8")

    # ---- admin page: the same snapshot for humans ------------------------------
    # GET /_admin[?session=<id>][&all=1][&agent=][&hide=][&ended=0][&by=recent]
    # — read-only HTML view of /_status.
    if request.method == "GET" and request.url.path.rstrip("/") == "/_admin":
        q = request.query_params
        all_s = q.get("all") in ("1", "yes", "true")
        sess = q.get("session")
        try:
            show = int(q.get("show") or 60)
        except (TypeError, ValueError):
            show = 60
        show = max(10, min(show, 2000))
        res = status_mod._status_snapshot(
            session=sess, all_sessions=all_s,
            limit=(None if (all_s or sess) else show),
            **_session_filters(q))
        return Response(views_mod._render_admin_html(
                            res, host=request.headers.get("host", ""), show=show,
                            by=q.get("by") or "state"),
                        media_type="text/html; charset=utf-8")

    # ---- session context view: the replayable last request, for humans --------
    # GET /_session?session=<id> — read-only HTML rendering of the session's
    # captured context (body only, never headers).
    if request.method == "GET" and request.url.path.rstrip("/") == "/_session":
        sess = request.query_params.get("session")
        if not sess:
            return Response("missing ?session=", status_code=400,
                            media_type="text/plain")
        # ?sub=<instance-key> (or legacy ?role=<role>) -> the per-subagent view
        # (shares the parent's session_id; latest captured turn, never the
        # parent's pingable request nor the parent's response/usage receipts).
        # The key is the x-claude-code-agent-id when the spawn had one, else the
        # role — so concurrent same-role subagents each get their own page.
        # ?turn=<i> — the turn NAVIGATOR: render the i-th main-line captured
        # request (0-based, chronological) from disk, with prev/next arrows and a
        # 'vs previous turn' cache panel (this turn's read/write + the bust locus
        # from report.bust_series). Every request is captured, so turns are just
        # positions in the on-disk series. Disk-based + heavy, on-demand only.
        turn_q = request.query_params.get("turn")
        if turn_q is not None:
            try:
                ti = int(turn_q)
            except (TypeError, ValueError):
                return Response("turn must be an integer", status_code=400,
                                media_type="text/plain")
            entry, t_resp, t_usage, nav = views_mod._load_request_by_index(sess, ti)
            bust_t = None
            if nav.get("i") is not None:
                series = report_mod.bust_series(sess)
                by_stem = {t["stem"]: t for t in series["transitions"]}
                turns = views_mod._main_line_turns(sess)
                cur = turns[nav["i"]]
                bust_t = by_stem.get(cur["stem"])
                # Forensic jumps: nearest real cache-bust either side of this
                # turn (skips the warm-append turns a step-walk plods through).
                # bust_series filters p["ok"] while _main_line_turns doesn't, so
                # the two index spaces can diverge — map bust STEMS back to
                # turn-navigator indices (the space &turn= addresses).
                bi = views_mod._bust_turn_indices(turns, series["busts"])
                ci = nav["i"]
                nav["prev_bust"] = max((j for j in bi if j < ci), default=None)
                nav["next_bust"] = min((j for j in bi if j > ci), default=None)
                nav["n_busts"] = len(bi)
            return Response(views_mod._render_session_html(
                                sess, entry,
                                status_mod._status_snapshot(session=sess),
                                resp=t_resp, usage=t_usage, nav=nav, bust_t=bust_t),
                            media_type="text/html; charset=utf-8")
        subkey = request.query_params.get("sub") or request.query_params.get("role")
        if subkey:
            sub_entry = meta_mod._subagent_request(sess, subkey)
            if sub_entry is None:
                # cold fallback: swept subagent state, but the captures remain
                sub_entry, _, _ = views_mod._load_last_request_disk(sess,
                                                                    subkey=subkey)
            return Response(views_mod._render_session_html(
                                sess, sub_entry,
                                status_mod._status_snapshot(session=sess),
                                subrole=subkey),
                            media_type="text/html; charset=utf-8")
        with pinger_mod._LAST_REQUEST_LOCK:
            entry = pinger_mod._LAST_REQUEST.get(sess)
        if entry is None:
            entry = views_mod._load_last_request_row(sess)
        # Codex over WebSocket is a DELTA protocol: each turn's request carries
        # only the new delta (turns chain server-side), so the in-memory/SQLite
        # last-request entry is just the final chunk. Rebuild the whole thread
        # from the per-turn capture files. The reconstruction stitches the final
        # answer in as its last item, so don't also render the standalone resp.
        recon = report_mod.codex_ws_transcript(sess)
        # Cold-session VIEW fallback: the sweeper deletes the replayable entry
        # (memory + SQLite mirror) once the prefix is provably cold — right for
        # replay, wrong to blank the read-only view while the capture files are
        # still on disk. Rebuild view/answer/receipts from the captures instead.
        disk_resp = disk_usage = None
        if entry is None and recon is None:
            entry, disk_resp, disk_usage = views_mod._load_last_request_disk(sess)
        overview = await run_in_threadpool(views_mod._session_overview, sess)
        return Response(views_mod._render_session_html(
                            sess, recon or entry,
                            status_mod._status_snapshot(session=sess),
                            resp=None if recon else (meta_mod._LAST_RESPONSE.get(sess)
                                                     or disk_resp),
                            usage=meta_mod._LAST_USAGE.get(sess) or disk_usage,
                            overview=overview),
                        media_type="text/html; charset=utf-8")

    # ---- warmth read endpoint (local consumers: statusline / hook / pinger) ---
    # GET /_warm?h=<prefix-hash>  or  /_warm?session=<session_id>
    if request.method == "GET" and request.url.path.rstrip("/") == "/_warm":
        q = request.query_params
        res = warmth_mod.warmth_query(hash_hex=q.get("h"), session=q.get("session"))
        return Response(json.dumps(res), media_type="application/json")

    # ---- keep-warm HOLD: arm/disarm idle insurance for a session --------------
    # GET  /_hold?session=<id>                  -> current hold (read-only, free)
    # POST /_hold?session=<id>&hours=<n>        -> arm n hours of idle insurance
    # POST /_hold?session=<id>&hours=0  (|&action=off) -> disarm
    # The programmatic twin of the in-band `/warm-cache` command (which arms by
    # injecting a <proxy:warm-cache hours=N> sentinel into a forwarded turn).
    # Unlike that path this does NOT forward a turn, so the pinger can only keep
    # the cache warm if the session already has a replayable last request + live
    # auth (see `pingable`/`awaiting_auth` in the reply); otherwise the hold is
    # recorded and the session's next real turn re-anchors + donates them.
    if request.url.path.rstrip("/") == "/_hold":
        q = request.query_params
        sess = q.get("session")
        if not sess:
            return Response(json.dumps({"ok": False, "reason": "missing ?session="}),
                            status_code=400, media_type="application/json")
        if request.method == "GET":
            hold = hold_mod._hold_snapshot().get(sess)
            return Response(json.dumps({"ok": True, "session": sess, "hold": hold}),
                            media_type="application/json")
        raw_h, act = q.get("hours"), q.get("action")
        if act == "off" or raw_h in ("0", "off"):
            arm_action, hours = "off", None
        else:
            try:
                hours = float(raw_h)
            except (TypeError, ValueError):
                return Response(json.dumps({"ok": False, "reason": "missing/invalid ?hours="}),
                                status_code=400, media_type="application/json")
            if hours <= 0:
                arm_action, hours = "off", None
            else:
                # match the in-band path's clamp to the configured ceiling
                arm_action = "arm"
                hours = min(hours, hold_mod.WARMTH_HOLD_MAX_HOURS)
        # Same discipline as /_ping: we never warm a non-warm prefix. Arming
        # over HTTP does NOT forward a turn, so a hold on a cold/absent prefix
        # has nothing to keep warm — it would be a no-op until a real turn
        # re-establishes the cache. Decline it (force=1 to arm anyway, e.g. when
        # the caller knows a turn is imminent). Disarm is never gated.
        # Convention (matches /_ping): a deliberate decline is a SUCCESSFUL
        # request with a structured outcome (200, ok:true, armed:false,
        # skipped:<state>) — NOT an HTTP error. 4xx is reserved for malformed
        # requests (missing session / bad hours). Branch on `armed`, not status.
        if arm_action == "arm" and q.get("force") not in ("1", "yes", "on", "true"):
            wq = warmth_mod.warmth_query(session=sess)
            state = ("warm" if wq.get("warm")
                     else "cold" if wq.get("found") else "absent")
            if state != "warm":
                return Response(json.dumps(
                    {"ok": True, "armed": False, "skipped": state, "session": sess,
                     "warmth_state": state, "warmth": wq,
                     "reason": f"prefix is '{state}', not warm; arming over HTTP does "
                               "not forward a turn, so there is nothing to keep warm — "
                               "it would be a no-op until a real turn re-establishes "
                               "the cache. Declined (force=1 to arm anyway, or send a "
                               "turn through the proxy first)."}),
                    media_type="application/json")
        ack, rec = hold_mod._arm_hold(sess, arm_action, hours)
        print(f"[hold] session={sess[:12]}… HTTP {arm_action} -> "
              f"armed={rec.get('armed')} reason={rec.get('reason')}", flush=True)
        return Response(json.dumps({"ok": True, "ack": ack, **rec}),
                        media_type="application/json")

    # ---- credential stores (per-account seats) ---------------------------------
    # GET    /_accounts                          -> every known store + its account
    # POST   /_accounts?config_dir=<abs path>    -> register a CLAUDE_CONFIG_DIR
    # DELETE /_accounts?config_dir=<abs path>    -> forget it
    # The consumer that launches seats is the only thing on the box that knows
    # which config dir (= which subscription) a seat runs under; telling the
    # proxy lets the auth refresh keep THAT store's token alive too and lets
    # the bootstrap turn run under it. No registration = default store only,
    # exactly the pre-v0.6.67 behaviour. See proxylab/accounts.py.
    if request.url.path.rstrip("/") == "/_accounts":
        q = request.query_params
        if request.method == "GET":
            return Response(json.dumps({"ok": True, "stores": accounts_mod.stores()},
                                       indent=2), media_type="application/json")
        cd = q.get("config_dir")
        if not cd:
            return Response(json.dumps({"ok": False, "reason": "missing ?config_dir="}),
                            status_code=400, media_type="application/json")
        try:
            if request.method == "DELETE":
                res = accounts_mod.unregister(cd)
            else:
                res = accounts_mod.register(cd)
        except ValueError as e:
            return Response(json.dumps({"ok": False, "reason": str(e)}),
                            status_code=400, media_type="application/json")
        print(f"[accounts] {request.method} {cd} -> "
              f"{res.get('email') or res.get('account_uuid') or res.get('reason')}",
              flush=True)
        return Response(json.dumps(res), media_type="application/json")

    # ---- keep-warm pinger: replay a session's cached last request -------------
    # POST/GET /_ping?session=<id>[&force=1] — intercepted, never forwarded as a
    # normal turn. Locates the session's cached last request and replays it as a
    # thinking-off, max_tokens:1 cache-read to slide the TTL. (force=1 re-warms a
    # provably-cold prefix instead of declining.)
    if request.url.path.rstrip("/") == "/_ping":
        q = request.query_params
        sess = q.get("session")
        if not sess:
            return Response(json.dumps({"ok": False, "reason": "missing ?session="}),
                            status_code=400, media_type="application/json")
        force = q.get("force") in ("1", "yes", "on", "true")
        code, res = await pinger_mod._warm_session(sess, force=force)
        print(f"[ping] session={sess[:12]}… -> {res.get('warmed') and 'WARMED' or res.get('skipped') or 'FAIL'} "
              f"prior={res.get('prior_warmth')} read={res.get('cache_read_input_tokens')} "
              f"remaining={res.get('remaining_s')}", flush=True)
        return Response(json.dumps(res), status_code=code,
                        media_type="application/json")

    # ---- session teardown: stop caching a finished session --------------------
    # GET/POST /_end?session=<id>[&reason=clear] — wire to the CLI's SessionEnd
    # hook so a /clear or exit forgets the session's cached request immediately;
    # the background sweeper is the backstop for crashes/kills the hook misses.
    if request.url.path.rstrip("/") == "/_end":
        sess = request.query_params.get("session")
        if not sess:
            return Response(json.dumps({"ok": False, "reason": "missing ?session="}),
                            status_code=400, media_type="application/json")
        res = pinger_mod._end_session(sess, reason=request.query_params.get("reason", "unspecified"))
        subs_mod.emit_session_ended(sess, res["reason"])
        print(f"[end] session={sess[:12]}… reason={res['reason']} "
              f"ended={res['ended']} hold_disarmed={res['hold_disarmed']} "
              f"retained={res['retained']} (sweeper reaps later)", flush=True)
        return Response(json.dumps(res), media_type="application/json")

    # ---- per-session strip-prior-thinking toggle (consumer opt-in) ------------
    # GET  /_strip?session=<id>             -> current effective level (read-only)
    # POST /_strip?session=<id>&level=2     -> set the strip LEVEL (0 off / 1 L1
    #                                          thinking / 2 L2 = L1 + bust-riders)
    # POST /_strip?session=<id>&on=1|0      -> legacy bool twin (on=L1, off=level 0)
    # POST /_strip?session=<id>&action=clear -> drop the override (fall back global)
    # The programmatic twin of the `[wirescope:strip-thinking <off|on|l2>]`
    # directive, so a consumer (clodex) can flip an agent from its UI without a
    # forwarded turn. Body convention: HTTP status = request validity, outcome in
    # the JSON. `effective`/`override` are int levels; `enabled` mirrors level>=1.
    if request.url.path.rstrip("/") == "/_strip":
        q = request.query_params
        sess = q.get("session")
        if not sess:
            return Response(json.dumps({"ok": False, "reason": "missing ?session="}),
                            status_code=400, media_type="application/json")
        gdef = transforms_mod._global_strip_level()

        def _body(override):
            eff = override if override is not None else gdef
            return {"ok": True, "session": sess, "override": override,
                    "global_default": gdef, "effective": eff,
                    "enabled": eff >= 1, "l2": eff >= 2, "l3": eff >= 3}
        if request.method == "GET":
            return Response(json.dumps(_body(transforms_mod._STRIP_OVERRIDE.get(sess))),
                            media_type="application/json")
        action = (q.get("action") or "").lower()
        level_raw = q.get("level")
        on_raw = q.get("on")
        if action == "clear" or on_raw in ("clear", "none") or level_raw in ("clear", "none"):
            new = transforms_mod._strip_thinking_set_override(sess, None)
        elif level_raw is not None:
            lv = {"l1": 1, "l2": 2, "l3": 3}.get(level_raw.lower())
            if lv is None:
                try:
                    lv = int(level_raw)
                except ValueError:
                    return Response(json.dumps({"ok": False, "session": sess,
                                    "reason": f"bad level={level_raw!r} (0|1|2|3|l1|l2|l3)"}),
                                    status_code=400, media_type="application/json")
            new = transforms_mod._strip_thinking_set_override(sess, lv)
        elif on_raw is not None:
            on = on_raw in ("1", "yes", "on", "true")
            new = transforms_mod._strip_thinking_set_override(sess, 1 if on else 0)
        else:
            # A bare POST used to default to enabling L1 — a state-FLIPPING
            # default a mere probe could trigger. Require an explicit knob.
            return Response(json.dumps({"ok": False, "session": sess,
                            "reason": "missing on=/level=/action= (a bare POST "
                                      "no longer implies on=1)"}),
                            status_code=400, media_type="application/json")
        print(f"[strip] session={sess[:12]}… level={new} (global={gdef})", flush=True)
        return Response(json.dumps(_body(new)), media_type="application/json")

    # ---- per-agent spawner-hint toggle (A/B invisibility gate) ----------------
    # GET  /_hint?agent=<route-name>          -> current effective state (read-only)
    # POST /_hint?agent=<route-name>&on=1|0   -> set the per-agent override
    # POST /_hint?agent=<route-name>&action=clear -> drop it (fall back global)
    # Keyed by the AGENT ROUTE NAME (the <name> in /agent/<name>/…), NOT
    # session_id: the route exists BEFORE the first request (configure the arm
    # pre-launch) and survives /clear id-rotation. on=0 makes wirescope fully
    # invisible to that agent's model (the hint is the lone model-visible
    # proxy-authored text) while capture/billing/warmth still run — the
    # "clueless" control arm of an aware-vs-stock experiment. Persisted
    # owner-scoped (a restart must not flip an arm mid-experiment). Set BEFORE
    # the arm's first turn: flipping mid-session busts the marked system prefix.
    if request.url.path.rstrip("/") == "/_hint":
        q = request.query_params
        ag = q.get("agent")
        if not ag:
            return Response(json.dumps({"ok": False, "reason": "missing ?agent="}),
                            status_code=400, media_type="application/json")
        gdef = transforms_mod.WS_SPAWNER_HINT

        def _hbody(override):
            eff = bool(override) if override is not None else gdef
            return {"ok": True, "agent": ag, "override": override,
                    "global_default": gdef, "effective": eff}
        if request.method == "GET":
            return Response(json.dumps(_hbody(transforms_mod._HINT_OVERRIDE.get(ag))),
                            media_type="application/json")
        action = (q.get("action") or "").lower()
        on_raw = q.get("on")
        if action == "clear" or on_raw in ("clear", "none"):
            new = transforms_mod._hint_set_override(ag, None)
        else:
            if on_raw is None:
                return Response(json.dumps({"ok": False, "agent": ag,
                                "reason": "missing &on=1|0 (or action=clear)"}),
                                status_code=400, media_type="application/json")
            new = transforms_mod._hint_set_override(
                ag, on_raw in ("1", "yes", "on", "true"))
        print(f"[hint] agent={ag} override={new} (global={gdef})", flush=True)
        return Response(json.dumps(_hbody(new)), media_type="application/json")

    # ---- /_hints — the tail-hint registry (see proxylab/hints.py) -------------
    # GET    /_hints[?agent=<route>][&session=<id>]  -> resolved set + provenance
    # POST   /_hints?agent=<route>   {hints:[{id,text[,ttl_s]}], mode:merge|replace}
    # POST   /_hints?session=<id>    {hints:[{id,text,ttl_s}]}   ttl_s REQUIRED
    # POST   /_hints?session=<id>&native=upstream_health,context_pressure
    # DELETE /_hints?agent=|session=[&id=<hint-id>]  -> one hint, or the scope
    # Scope split is by WHO OWNS THE GROUND TRUTH: agent-scoped = constant
    # prohibitions (persisted, route-keyed, survives /clear); session-scoped =
    # transient facts (IN-MEMORY, never persisted — a fact that survives a restart
    # is lying about live state; ttl REQUIRED so nobody has to remember to
    # retract); native = facts the PROXY measures (consumer enables by name, the
    # proxy owns the text + freshness, single-sourced). Body convention: HTTP
    # status = request validity, outcome in the JSON. Oversized sets are DECLINED,
    # never truncated (a truncated hint reads as present and isn't).
    if request.url.path.rstrip("/") == "/_hints":
        q = request.query_params
        ag, sess = q.get("agent"), q.get("session")
        if request.method == "GET":
            if not ag and not sess:
                return Response(json.dumps({"ok": False,
                                "reason": "need ?agent= or ?session="}),
                                status_code=400, media_type="application/json")
            body = {"ok": True, **hints_mod.read_scope(agent=ag, session=sess)}
            if sess:
                body["effective"] = [
                    {k: v for k, v in h.items() if k != "set_at"}
                    for h in hints_mod.effective(sess, ag)]
                body["available_native"] = sorted(hints_native_mod.PROVIDERS)
                # placement tallies: makes "the system_tail fallback was never
                # exercised" distinguishable from "it was exercised and worked".
                # A clean run with fallback_exercised:false proves NOTHING about
                # that path, however healthy the session looks.
                body["placement"] = hints_mod.placement_report(sess)
            return Response(json.dumps(body, indent=2),
                            media_type="application/json")
        if request.method == "DELETE":
            if not ag and not sess:
                return Response(json.dumps({"ok": False,
                                "reason": "need ?agent= or ?session="}),
                                status_code=400, media_type="application/json")
            code, body = hints_mod.clear_hints(agent=ag, session=sess,
                                               hint_id=q.get("id"))
            return Response(json.dumps(body), status_code=code,
                            media_type="application/json")
        if request.method == "POST":
            native = q.get("native")
            if native is not None:
                if not sess:
                    return Response(json.dumps({"ok": False,
                                    "reason": "native hints need ?session="}),
                                    status_code=400, media_type="application/json")
                names = [x for x in re.split(r"[,\s]+", native) if x]
                code, body = hints_mod.set_native(sess, names)
                return Response(json.dumps(body), status_code=code,
                                media_type="application/json")
            try:
                payload = json.loads(await request.body() or b"{}")
            except Exception as e:
                return Response(json.dumps({"ok": False,
                                "reason": f"unparseable JSON body: {e}"}),
                                status_code=400, media_type="application/json")
            mode = (q.get("mode") or "merge").lower()
            if mode not in ("merge", "replace"):
                return Response(json.dumps({"ok": False,
                                "reason": "mode must be merge|replace"}),
                                status_code=400, media_type="application/json")
            code, body = hints_mod.set_hints(payload, agent=ag, session=sess,
                                             mode=mode)
            return Response(json.dumps(body, indent=2), status_code=code,
                            media_type="application/json")

    # ---- subscriber registry: app-agnostic push feed (see SUBSCRIBERS.md) -----
    # GET/POST/DELETE /_subscribe — consumers register an endpoint + agent globs
    # and receive text.delta / turn.completed / session.ended for their sessions.
    if request.url.path.rstrip("/") == "/_subscribe":
        return await subs_mod.handle_subscribe(request)

    n = next(core_mod._counter)
    raw = await request.body()
    ts = time.strftime("%H%M%S")

    # ---- route: strip /agent/<name>/<provider> prefix, capture agent name ----
    path = request.url.path
    m = core_mod._ROUTE.match(path)
    if m:
        agent = m.group("name")
        upstream_path = m.group("rest") or "/"
    else:
        mo = codex_mod._ROUTE_OPENAI.match(path)
        mm = None if mo else muse_mod._ROUTE_META.match(path)
        if mo or mm:
            hit = mo or mm
            up_rest = hit.group("rest") or "/"
            if request.url.query:
                up_rest += "?" + request.url.query
            return await _handle_openai(request, n, raw,
                                        hit.group("name"), up_rest, ts,
                                        provider="meta" if mm else "openai")
        if muse_mod._ROUTE_META_PRODUCT.match(path):
            return await _handle_meta_product(request, n, raw, ts)
        agent = "ext"
        upstream_path = path
    if request.url.query:
        upstream_path += "?" + request.url.query

    # ---- parse + summarize the request body ----
    role, model = "unknown", None
    session_id = account_uuid = None
    title_call = False
    side_call = False
    keepwarm = False    # a seat's own request replayed at max_tokens:1 (a ping)
    obj = None      # stays None on an unparseable body -> every transform/gate is
                    # skipped and the ORIGINAL bytes forward verbatim (fail-open:
                    # a parse failure must degrade to passthrough, never to a 500)
    client = request.client
    record = {"seq": n, "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
              "agent": agent, "method": request.method, "path": upstream_path,
              # inbound transport identity — the "who" behind no-session calls
              "client": {"host": client.host, "port": client.port} if client else None,
              "request_headers": core_mod._safe_headers(request.headers)}
    # PARSE try: failure here is genuine client-side garbage -> parse_error,
    # verbatim passthrough. Our OWN code (transform chain, summary/meta) runs
    # in separate trys below so a proxy bug is stamped/printed as OURS instead
    # of masquerading as a client parse error while silently degrading capture.
    try:
        obj = json.loads(raw) if raw else {}
        record["body"] = obj
    except Exception as e:
        record["parse_error"] = str(e)
        record["body_raw"] = raw.decode("utf-8", "replace")
        obj = None
    # Read pre-chain so a transform crash can't lose them: the per-instance
    # subagent key + the display-name slot the chain fills in.
    ws_display_name = None
    agent_id = request.headers.get("x-claude-code-agent-id")
    request_class = request.headers.get("x-claude-code-request-class")
    agent_type = request.headers.get("x-claude-code-agent-type")
    try:
        nudge_pre = transforms_mod._nudge_pre(obj, upstream_path, m is not None)
    except Exception as e:
        nudge_pre = None
        record["nudge_pre_error"] = repr(e)
    try:
        nudge = nudge_pre and transforms_mod._nudge_swallow_decision(
            nudge_pre, writer_mod._session_ids(obj)[0])
    except Exception as e:
        nudge = None
        record["nudge_decision_error"] = repr(e)
    try:
        nudge_seen = transforms_mod._nudge_seen(obj, upstream_path)
        nudge_streamed = nudge_seen and obj.get("stream") is True
    except Exception as e:
        nudge_seen = nudge_streamed = False
        record["nudge_seen_error"] = repr(e)
    nudge_strip = None
    try:
        # VERSION-DRIFT CANARY (read-only): fingerprint the ORIGINAL CLI request
        # shape BEFORE any of our transforms, so we detect CLI/wire changes (incl.
        # a new 4th cache_control marker), not our own mutations.
        if obj and upstream_path.split("?")[0].endswith("/v1/messages"):
            cres = canary_mod._canary_check(obj, request.headers, n)
            if cres is not None:
                record["canary"] = cres
            # CLIENT AT/OVER MARKER BUDGET (pre-transform): the org-route CLI
            # can ship 4 markers of its own (2 sys + 2 msg / a tools marker) —
            # the layout that made relocate's blind bundle-stamp a 5-marker
            # 400 on the vendored deploy (2026-07-19). Record every such
            # request; print once per (agent, count) so a new layout is LOUD
            # instead of discovered via someone's rejected turn.
            ncm = len(transforms_mod._cache_markers(obj))
            if ncm >= transforms_mod._CACHE_BREAKPOINT_BUDGET:
                record["client_markers_at_budget"] = ncm
                if (agent, ncm) not in _CLIENT_MARKER_SEEN:
                    _CLIENT_MARKER_SEEN.add((agent, ncm))
                    print(f"[markers] #{n} {agent} client ships {ncm} "
                          f"cache markers (budget {transforms_mod._CACHE_BREAKPOINT_BUDGET}) — "
                          f"proxy adders will migrate/skip, clamp armed", flush=True)
        # EXPERIMENTAL piggyback: mutate the outbound payload, forward modified bytes
        # (ws_display_name / agent_id are initialized above the try)
        # PASSTHROUGH (A/B control arm): skip the entire mutation chain so the
        # forwarded bytes equal the received bytes. Capture/billing/warmth below
        # still run (they only read obj). One guard instead of N per-feature 0s.
        if obj and not transforms_mod.PASSTHROUGH:
            changed = False
            try:
                nudge_strip = transforms_mod._strip_answered_nudges(
                    obj, upstream_path, routed=m is not None,
                    strip_trailing=nudge_pre is not None and not nudge,
                    main_line=lambda: (
                        meta_mod._transient_kind(obj, request_class=request_class) is None
                        and not agent_id and not writer_mod._billing_is_subagent(obj)
                        and not writer_mod._is_subagent_role(writer_mod._classify_role(obj))))
                if nudge_strip:
                    record["strip_answered_nudge"] = nudge_strip["counts"]
                    if nudge_strip["counts"].get("removed"):
                        changed = True
            except Exception as e:
                nudge_strip = None
                record["strip_answered_nudge_error"] = repr(e)
                print(f"[nudge-strip] #{n} {agent} failed: {e!r}; "
                      f"history forwarded unchanged", flush=True)
            # SIDE-CALL MODEL DOWNSHIFT: rewrite the model of one-shot
            # WebFetch-summarize / WebSearch utility calls (the CLI ships them
            # on the session's MAIN model — a fetched page as uncached input at
            # fable rates). Cache-safe: these bodies carry no cache_control.
            scd = transforms_mod._sidecall_downshift(obj)
            if scd:
                record["sidecall_downshift"] = scd
                changed = True
                print(f"[sidecall] #{n} {agent} {scd['kind']} downshift "
                      f"{scd['from_model']} -> {scd['to_model']}", flush=True)
            appended, reason = transforms_mod._decide_injection(obj)
            if appended:
                orig = transforms_mod._inject_into_last_user(obj, appended, transforms_mod.INJECT_SEP)
                if orig is not None:
                    record["injection"] = {"appended": appended, "reason": reason,
                                           "marker": transforms_mod.INJECT_MARKER,
                                           "original_last_user": orig,
                                           "final_last_user": transforms_mod._last_user_text(obj)}
                    changed = True
            # Invisible standing protocol instruction (UX): append to the user's
            # prompt on genuine prompt turns only (skip tool_result continuations).
            if transforms_mod.SHORTCIRCUIT_INSTRUCT and transforms_mod._last_user_text(obj):
                orig2 = transforms_mod._inject_into_last_user(obj, transforms_mod.SHORTCIRCUIT_INSTRUCT, "\n\n")
                if orig2 is not None:
                    record["injection_shortcircuit"] = {"appended": transforms_mod.SHORTCIRCUIT_INSTRUCT}
                    changed = True
            # Best placement: patch the terminal tools' own descriptions in tools[]
            patched = transforms_mod._patch_tool_descriptions(obj)
            if patched:
                record["toolpatch"] = {"tools": patched}
                changed = True
            # System-prompt delivery (stable-position, cache-riding, invisible).
            if transforms_mod._patch_system(obj):
                record["syspatch"] = True
                changed = True
            # Design-2: relocate env+date to a tail block, mark CLAUDE.md (model-visible).
            rel = transforms_mod._relocate_env_to_tail(obj, agent_id=agent_id)
            if rel:
                record["env_relocate"] = rel
                changed = True
            # System-section strip: drop configured `# Heading` sections (model-visible).
            strp = transforms_mod._strip_system_sections(obj)
            if strp:
                record["system_strip"] = strp
                changed = True
            # WIRESCOPE [wirescope:omit ...]: strip author-opted-out context
            # sections from messages[0]. Effective
            # targets merge body + spawn directives (per-agent + per-call opt-in).
            wso = transforms_mod._ws_omit(obj, agent_id=agent_id)
            if wso:
                record["ws_omit"] = wso
                if wso.get("omitted") or wso.get("replaced"):
                    changed = True
            try:
                wsi, wsl = transforms_mod._ws_directives_ignored(
                    obj, wso, agent_id=agent_id)
                if wsi:
                    record["ws_directives_ignored"] = wsi
                if wsl:
                    print(f"[wirescope] directive ignored #{n} {agent}: " + "; ".join(
                        f"{e['directive']} ({e['reason']})" for e in wsl), flush=True)
            except Exception as e:
                print(f"[wirescope] directive report failed #{n}: {e!r}", flush=True)
            # WIRESCOPE [wirescope:tools|strip-tools|keep-tools ...]: trim the
            # tool roster on the wire (allowlist/denylist), so a spawner can
            # customize a predefined subagent without editing its file. Must run
            # BEFORE the directive-strip below (it reads the same directives).
            wst = transforms_mod._ws_strip_tools(obj, agent_id=agent_id)
            if wst:
                record["ws_tools"] = wst
                if wst.get("removed"):
                    changed = True
            # STRIP_MCP_SERVERS: surgically drop a named MCP server's tool family
            # (mcp__<server>__*) from tools[] for every routed CLI — the targeted
            # alternative to --strict-mcp-config (real MCPs untouched). Default
            # off in code, on for the lab via start_proxy.sh. Per-agent re-admit:
            # [wirescope:keep-mcp <server>]. Runs before the directive-strip below.
            smcp = transforms_mod._strip_mcp_tools(obj, agent_id=agent_id)
            if smcp:
                record["strip_mcp"] = smcp
                if smcp.get("removed"):
                    changed = True
            # STRIP_TOOLS_GLOBAL: drop named tools[] entries by EXACT name for
            # every routed CLI (sibling of STRIP_MCP_SERVERS, keyed on name not
            # mcp prefix). For tools the CLI force-includes past --tools and
            # settings permissions.deny alike (EndConversation). Default off in
            # code; per-agent re-admit via [wirescope:keep-tools <name>].
            stg = transforms_mod._strip_tools_global(obj, agent_id=agent_id)
            if stg:
                record["strip_tools_global"] = stg
                if stg.get("removed"):
                    changed = True
            # WIRESCOPE [wirescope:strip-thinking ...]: resolve the strip decision
            # into the sticky per-session store NOW, BEFORE the directive-strip
            # below removes the line from the wire — otherwise a directive placed
            # in the (append-)system region is consumed before _strip_prior_thinking
            # (further down the chain) can read it, and turn 1 silently never
            # strips. Idempotent; endpoint-set overrides are untouched (no directive
            # -> no-op). Persists the directive opt-in so it survives restarts too.
            transforms_mod._strip_thinking_enabled(obj, agent_id=agent_id)
            # WIRESCOPE: capture the display name BEFORE removing the directives,
            # then strip every [wirescope:...] line from system so the model never
            # sees our control lines (and they cost no prefix tokens). Strip is
            # unconditional; the name is forwarded to meta below.
            ws_display_name = writer_mod._subagent_marker_name(obj)
            wstr = transforms_mod._ws_strip_directives(obj)
            if wstr:
                record["ws_strip"] = wstr
                changed = True
            # WIRESCOPE v1 spawn directives: strip the strict-head [wirescope:...]
            # lines from messages[0]'s prompt block (already read + acted on).
            wstrs = transforms_mod._ws_strip_spawn_directives(obj)
            if wstrs:
                record["ws_strip_spawn"] = wstrs
                changed = True
            # WIRESCOPE: optional spawner discovery hint (operator opt-in, the
            # one model-visible proxy-authored line; spawner-only, Agent/Task-gated).
            whint = transforms_mod._ws_spawner_hint(obj, agent=agent)
            if whint:
                record["ws_spawner_hint"] = whint
                changed = True
            # Tool sort: alphabetize tools[] for a byte-stable first cache segment.
            srt = transforms_mod._sort_tools(obj)
            if srt:
                record["tool_sort"] = srt
                changed = True
            # (The compact-cache strip used to run HERE, but its warmth check
            # hashes the message prefix and MUST see the same bytes the ledger
            # stamped — which are the FORWARDED, post-content-strip bytes. Moved
            # below every content-mutating strip so it hashes the forwarded body;
            # running it here read the UNSTRIPPED prefix on L1+ sessions, whose
            # hash never matched the stamped (stripped) one -> always 'absent' ->
            # stripped a WARM compact and re-shipped ~150k at 1.0x. See the
            # `scc = ...` block after the strips below.)
            # STRIP PRIOR-TURN THINKING (experimental): drop thinking blocks from
            # completed prior turns; current turn untouched. Busts message cache
            # from the strip point (recouped by cheaper reads). Monster guard may
            # decline (stripped:False) -> recorded for observability, no mutation.
            spt = transforms_mod._strip_prior_thinking(obj, agent_id=agent_id)
            if spt:
                record["strip_prior_thinking"] = spt
                if spt.get("removed_thinking_blocks"):
                    changed = True
            # MID-TURN THINKING STRIP (rides the per-session L-level, like the
            # settled strip above — no separate tier): deletes consumed
            # thinking INSIDE the current turn (everything but the last
            # assistant message). Paired with the marker gate below, which
            # keeps the doomed block out of cache so this deletion never
            # invalidates an entry. Kill switch STRIP_MIDTURN_THINKING=0.
            smt = transforms_mod._strip_midturn_thinking(obj, agent_id=agent_id)
            if smt:
                record["strip_midturn_thinking"] = smt
                changed = True
            # COLLAPSE CONSUMED EDIT/WRITE ACKS (CONSUMED-vs-LIVE model,
            # 2026-07-20): replace the success boilerplate with "ok" once the ack
            # has been CONSUMED (sits below the last assistant message = the model
            # already acted after it). The LIVE frontier ack keeps its "no need to
            # Read it back" nudge. Collapsed DETERMINISTICALLY every turn (no
            # busted_from, no rider latch): "ok" is a constant + consumed is
            # monotone, so the first prefix caches the collapsed span already-final
            # → never mutates-after-caching → never originates a bust. This
            # REPLACES the busted_from/rider-latch path, which under the mid-turn
            # strip rode a PHANTOM bust and self-inflicted one instead — wire-proven
            # in the AB3 multi-turn rerun (rider cold-latched at a task transition,
            # collapsed two already-cached acks, busting ~8.7k tok for 296 chars,
            # ~30:1). (The rider-latch machinery this replaced was removed
            # 2026-08-11 — see the retirement note in transforms.py.)
            sea = transforms_mod._strip_consumed_edit_acks(obj, agent_id=agent_id)
            if sea:
                record["strip_prior_edit_acks"] = sea
                if sea.get("collapsed_edit_acks"):
                    changed = True
            # STUB CONSUMED FAILED CALLS (CONSUMED-vs-LIVE model, 2026-07-20): a
            # failed Edit etc. re-rides as the fat tool_use input + its is_error
            # result; once the model has REACTED to it (a later assistant message
            # exists) both halves are deadweight. Stubbed DETERMINISTICALLY every
            # turn (no busted_from) so the stub is first cached already-final and
            # never mutates-after-caching → never originates a bust (the AB3 leak
            # fix). The LIVE frontier error (no reaction yet) is kept — it's the
            # model's retry signal, and the marker gate above keeps it out of
            # cache so its later stubbing is bust-free too.
            ste = transforms_mod._strip_consumed_tool_errors(obj, agent_id=agent_id)
            if ste:
                record["strip_prior_tool_errors"] = ste
                if ste.get("stubbed_error_results") or ste.get("stubbed_failed_calls"):
                    changed = True
            # FOLD same-turn Read+Edit chains (part of STRIP LEVEL 2): apply the
            # edit onto the Read body so downstream turns see the file's FINAL
            # shape directly, and stub the now-redundant Edit input + ack.
            # Deterministic + memoized -> byte-stable across turns (warm after the
            # transition turn). Gated by the L2 strip level
            # (`[wirescope:strip-thinking l2]` / /_strip?level=2 / STRIP_L2) — no
            # separate flag, runs alongside the other L2 optimizations. Settled
            # turns only (current turn's read+edit stay live until history). See
            # fold.py.
            fld = fold_mod.fold_read_edits(obj, agent_id=agent_id)
            if fld:
                record["fold_read_edits"] = fld
                if fld.get("folded_read_bodies") or fld.get("stubbed_edit_calls") or fld.get("stubbed_edit_acks"):
                    changed = True
            # TASK-REMINDER STRIP (part of STRIP LEVEL 2): drop the CLI's
            # accreting "task tools haven't been used" nags wherever they
            # appear in history. L2-gated inside the transform (rides
            # _strip_l2_enabled, so the level directive resolved above at
            # _strip_thinking_enabled is already in force); kill-switch
            # STRIP_TASK_REMINDERS can force it off. No busted_from — nags
            # arrive at the tail, so stripping them never originates a bust.
            trs = transforms_mod._strip_task_reminders(obj, agent_id=agent_id)
            if trs:
                record["task_reminder_strip"] = trs
                changed = True
            # FILE-MODIFIED DIFF STRIP (part of STRIP LEVEL 2): excise the
            # numbered-diff payload from the CLI's out-of-band "Note: <path> was
            # modified ..." blocks (median ~2k tok, 13% of requests, often a file
            # a SIBLING agent in the shared cwd touched), keeping the
            # notification. L2-gated inside the transform; kill-switch
            # STRIP_FILEMOD_DIFFS / size gate STRIP_FILEMOD_MIN_CHARS. No
            # busted_from — the note debuts at the tail, so stripping it never
            # originates a bust.
            fmd = transforms_mod._strip_filemod_diffs(obj, agent_id=agent_id)
            if fmd:
                record["filemod_diff_strip"] = fmd
                changed = True
            # STRIP THE DISCARDED HISTORY CACHE_CONTROL ON A (BUSTED) COMPACT REQ.
            # MUST run AFTER every content-mutating strip above: its warmth check
            # (`_compact_history_warmth`) hashes the message prefix and compares it
            # to the ledger, which stamps the FORWARDED (post-strip) bytes. On an
            # L1+ strip session, running this on the UNSTRIPPED body produced a hash
            # that never matched the stamped (stripped) one -> read 'absent' ->
            # stripped a WARM compact -> re-shipped ~150k history at 1.0x (the
            # month-latent bug, wire-diagnosed 2026-07-22 on clodex a68b0455).
            # Placed before PIN_SETTLED so the pin's "skip when the compact strip
            # just reclaimed the markers" interlock still sees scc.
            scc = transforms_mod._strip_compact_cache(obj)
            if scc:
                record["strip_compact_cache"] = scc
                if scc.get("removed_message_markers"):
                    changed = True
            # PIN SETTLED BREAKPOINT: anchor a cache_control marker on the last
            # SETTLED user boundary (one real-user turn before the current) so
            # a turn-boundary shed or a resume re-anchors at the still-warm
            # settled prefix — an exact match with the entry the previous
            # turn-start request cached — instead of collapsing to msg0
            # (marker placement only — cache_control is metadata, not
            # hashed content; never busts). Runs AFTER every message-mutating
            # transform (task-reminder strip DELETES messages -> indices shift)
            # so the boundary is computed on the final list. Skipped when the
            # cold-compact strip just reclaimed the message markers — re-adding
            # one would re-spend the write premium that strip exists to save.
            if not (scc and scc.get("removed_message_markers")):
                psb = transforms_mod._pin_settled_breakpoint(obj, agent_id=agent_id)
                if psb:
                    record["pin_settled_breakpoint"] = psb
                    if psb.get("pinned"):
                        changed = True
            # MID-TURN MARKER GATE (Bogdan's placement rule, replaces the
            # op-1 pin): when the last assistant message carries protected
            # thinking (doomed — stripped the moment it stops being last),
            # the CLI's rolling tail marker would cache it at premium one
            # round before deletion and the deletion would invalidate the
            # entry. Relocate the tail marker to the last stable message
            # instead (drop it on the turn's first round): doomed thinking is
            # read once at 1x, never written, never invalidated. Clean-tail
            # rounds are byte-stock. Predicate reads only the last assistant
            # message (which the strip never touches) -> order-safe by
            # construction. Runs AFTER the settled pin (anchor placed on the
            # final list), BEFORE scrap-tail (which then only sees a tail
            # marker on clean rounds).
            # OWN_MOBILE_MARKER (experimental, default off) REPLACES the reactive
            # gate: wirescope computes the mobile marker's position itself and
            # remembers it per session (persisted for restart / anti-flap). Needs
            # the session_id (resolved fully further down; derive it here cheaply).
            if transforms_mod.OWN_MOBILE_MARKER:
                _mm_sid = (writer_mod._session_ids(obj) or [None])[0]
                omm = transforms_mod._own_mobile_marker(
                    obj, agent_id=agent_id, session_id=_mm_sid)
                if omm:
                    record["own_mobile_marker"] = omm
                    if omm.get("mode") in ("placed", "floor_only"):
                        changed = True
            else:
                mmg = transforms_mod._midturn_marker_gate(obj, agent_id=agent_id)
                if mmg:
                    record["midturn_marker_gate"] = mmg
                    if mmg.get("acted"):
                        changed = True
            # (scrap-tail 5m downshift removed 2026-07-20: in-turn stripping
            # leaves the tail-covered span durable — the CLI's own ttl stands.)
            # MARKER-BUDGET INVARIANT (hard rule): never forward >4
            # cache_control markers — the API hard-400s a 5th and kills the
            # user's turn. Every adder is budget-aware upstream; this clamp
            # is the unconditional backstop (drops lowest-value markers,
            # placement metadata only — see transforms._enforce_marker_budget).
            # LAST among the marker-touching transforms so it sees the final
            # layout.
            emb = transforms_mod._enforce_marker_budget(obj, agent_id=agent_id)
            if emb:
                record["marker_budget_clamp"] = emb
                changed = True
                print(f"[markers] #{n} {agent} OVER BUDGET "
                      f"({emb['markers_before']} markers) — dropped "
                      f"{emb['dropped']} to honor the 4-marker invariant",
                      flush=True)
            # HOLD-WARM: /warm-cache sentinel turn -> arm/disarm + inject the
            # echo instruction; the turn then forwards like any other (the
            # model speaks the ack; this request becomes the replayable,
            # warm, auth-donating last request). LAST in the chain so the
            # instruction is the final text the model reads.
            if upstream_path.split("?")[0].endswith("/v1/messages"):
                he = hold_mod._hold_echo_transform(obj)
                if he:
                    record["hold_echo"] = he
                    changed = True
                    print(f"[hold] #{n} {he['action']} -> "
                          f"{'ARMED ' + str(he.get('hours') or '') if he.get('armed') else 'not armed'}"
                          f" (forwarding; model echoes the ack)", flush=True)
            # TAIL HINTS: append the effective hint set as a NEW trailing block
            # on the last user message. Runs after every marker-touching
            # transform (pin / own-mobile / the budget clamp) so it sees the
            # FINAL layout and can assert its safety invariant — the block must
            # land strictly deeper than every cache_control marker, else it'd sit
            # inside a cached segment and bust it every turn. Uncached by design
            # (that's what makes a hint editable without paying for the edit) and
            # never reaches the CLI transcript. Registry empty at rest -> no-op.
            # (session_id is resolved fully further down — derive it here the
            # same cheap way OWN_MOBILE_MARKER does.)
            if upstream_path.split("?")[0].endswith("/v1/messages"):
                th = hints_mod.inject(
                    obj, agent=agent,
                    session_id=(writer_mod._session_ids(obj) or [None])[0],
                    # agent_id + req_id carry the pop protocol: the raw subagent
                    # signal for the eligibility gate, and the key that lets
                    # receipts commit-or-roll-back this request's reservation.
                    agent_id=agent_id, req_id=n, client_body=raw)
                if th:
                    record["tail_hints"] = th
                    if th.get("hint_ids"):
                        changed = True
                        print(f"[hints] #{n} {agent} +{len(th['hint_ids'])} "
                              f"({th['chars']}ch, ~{th['est_tokens']} tok, "
                              f"uncached) {th['hint_ids']}", flush=True)
                    else:
                        print(f"[hints] #{n} {agent} DECLINED: "
                              f"{th.get('declined')}", flush=True)
            if changed:
                raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
    except Exception as e:
        # OUR bug, not the client's: forward the ORIGINAL bytes fail-open (raw
        # is only reassigned after the whole chain succeeds, so a mid-chain
        # partial mutation never reaches the wire) — but say so LOUDLY and
        # count it: a persistent crash here must not look like client garbage.
        record["transform_error"] = repr(e)
        core_mod.ERROR_COUNTS["transform_errors"] += 1
        # Fail-open has a CACHE cost the counter alone hides: on a session whose
        # cached lineage is latched STRIPPED, the verbatim (unstripped) bytes
        # diverge at the settled boundary → a full-depth cold write, potentially
        # the priciest single request of the session. Say so in the record so a
        # persistent crash on a long strip session prices as what it is. Read
        # the latch directly (no _strip_level call — that has sticky-store side
        # effects); annotation is best-effort, never allowed to break fail-open.
        try:
            sid = (writer_mod._session_ids(obj) or [None])[0] \
                if isinstance(obj, dict) else None
            if sid and transforms_mod._STRIP_GUARD_LATCH.get(sid):
                record["transform_error_likely_bust"] = True
                print(f"[transform-error] #{n} session {sid[:12]}… is "
                      "strip-latched — verbatim forward likely busts the "
                      "stripped lineage (full-depth cold write)", flush=True)
        except Exception:
            pass
        print(f"[transform-error] #{n} {agent} {type(e).__name__}: {e} — "
              "request forwarded verbatim (fail-open), transforms skipped",
              flush=True)
    # TWO CAPTURE-FORMAT INVARIANTS ARE READ BACK OFF THIS BLOCK — see
    # report._bust_scan, which makes /_bust and /_session?turn= fast by deciding
    # from receipts + sidecars instead of parsing every request BODY:
    #   1. `summary.n_messages == len(body["messages"])` — both are written from
    #      the same parsed `obj` below, so the sidecar substitutes for counting
    #      the array. It feeds prev/cur_messages, which pick the `compact` vs
    #      `conversation`/`lapse` bust class.
    #   2. **`summary` is present IFF `body` is a dict** — this try only reaches
    #      the assignment after `obj.get("messages")/("tools")` succeed, so an
    #      unparseable body (None -> _SkipMeta) and a parsed non-object body
    #      (raises on .get) both leave the record summary-less. That is how the
    #      scan reproduces the transition-chain BREAK on a bodiless capture
    #      without opening bodies.
    # Verified across the corpus when _bust_scan shipped (0 violations in 124,026
    # records). If summary ever moves out of this try, or is emitted on a path
    # that hasn't proven the body is a dict, invariant 2 breaks — and it breaks
    # SILENTLY, as a wrong bust count. Update report._bust_scan with it.
    try:
        if obj is None:
            raise _SkipMeta   # parse failed above — nothing to summarize
        role = writer_mod._classify_role(obj, agent_id=agent_id)
        model = obj.get("model")
        session_id, account_uuid, device_id = writer_mod._session_ids(obj)
        sysf = obj.get("system")
        sys_chars = len(writer_mod._sys_text(obj))
        msgs = obj.get("messages", []) or []
        msg_chars = len(json.dumps(msgs))
        keepwarm = meta_mod._is_keepwarm_ping(obj)
        sidecall_kind = meta_mod._transient_kind(obj, request_class=request_class)
        record["summary"] = {
            # a keep-warm ping (max_tokens:1 replay of a seat request): priced
            # like a request, excluded from turns / replay stash / hold anchor /
            # bust lineage; the offline tools read it off this cheap sidecar
            "keepwarm": keepwarm,
            "sidecall": sidecall_kind,
            "request_class": request_class,
            "agent_type": agent_type,
            "model": model,
            "session_id": session_id,
            "account_uuid": account_uuid,
            "device_id": device_id,
            "role": role,
            "system_chars": sys_chars,
            "system_blocks": len(sysf) if isinstance(sysf, list) else (1 if sysf else 0),
            "n_messages": len(msgs),      # == len(body["messages"]): report._bust_scan
                                          # reads this INSTEAD of parsing the body
            "messages_chars": msg_chars,
            "n_tools": len(obj.get("tools", []) or []),
            "tool_names": [t.get("name") for t in (obj.get("tools") or []) if isinstance(t, dict)],
            # per-instance key for the /_context utilization scan (present iff a
            # subagent turn; lets the disk tally attribute each sub line apart)
            "agent_id": agent_id,
        }
        # session identity for /_status: bump last_seen/model; hunt the cwd
        # until found; flag the title side-call so the response capture can
        # harvest the session title the CLI generates anyway.
        if upstream_path.split("?")[0].endswith("/v1/messages"):
            title_call = sidecall_kind == "title"
            side_call = sidecall_kind is not None
            # subagents (Task-spawned) share the parent's session_id; pass role
            # so a sub turn is logged distinctly and never overwrites the parent
            # agent's identity/model on the /_status row. The agent-id header
            # (present iff subagent, distinct per spawn) keys concurrent subs apart;
            # read once above the transform chain and reused here.
            meta_mod._capture_session_meta(session_id, obj, model,
                                           agent=(agent if m else None),
                                           role=role, side_call=side_call,
                                           sidecall=sidecall_kind,
                                           agent_id=agent_id,
                                           display_name=ws_display_name,
                                           agent_type=agent_type)
            # heaviness snapshot from the model-visible history (main line
            # only: a subagent's small history must not clobber the parent's;
            # a keep-warm ping carries the same history and changes nothing)
            if session_id and not side_call and not keepwarm and role in ("parent", "unknown"):
                _ts = meta_mod._turn_stats(obj)
                # since-compact baseline: turns_in_context is monotonic within a
                # window; a DECREASE = /compact boundary. Stamp BEFORE overwriting
                # _CONTEXT_STATS so we still have the previous window's turn count.
                _prev = meta_mod._CONTEXT_STATS.get(session_id)
                _new_tic = _ts.get("turns_in_context")
                _prev_tic = (_prev or {}).get("turns_in_context")
                billing_mod.mark_compact_boundary(session_id, _new_tic, _prev_tic)
                meta_mod._CONTEXT_STATS[session_id] = {**_ts, "ts": time.time()}
    except _SkipMeta:
        pass
    except Exception as e:
        # summary/meta crashed — attribution for this request degrades
        # (may land under NO_SESSION) but the forward is unaffected. Loud.
        record["meta_error"] = repr(e)
        core_mod.ERROR_COUNTS["meta_errors"] += 1
        print(f"[meta-error] #{n} {agent} {type(e).__name__}: {e} — "
              "summary/meta capture degraded for this request", flush=True)

    # one subdirectory per session; count_tokens/probes (no metadata) -> NO_SESSION
    session_key = session_id or writer_mod.NO_SESSION
    out_dir = core_mod._session_dir(session_key)
    stem = f"{n:03d}-{agent}-{role}-{writer_mod._short_model(model)}-{ts}"
    writer_mod._enqueue_json(out_dir / f"{stem}.request.json", record)

    # (HOLD-WARM arming now happens in the transform chain above — the
    # sentinel turn is forwarded with an injected echo instruction, so it
    # flows through the normal capture/billing/warmth path like any turn.)

    # ---- WARMTH: decline a provably-COLD keep-warm ping ----------------------
    # A keep-warm ping for a prefix the ledger knows is already busted has lost its
    # meaning: forwarding would only cold-WRITE the discarded prefix at the write
    # premium. Synthesize an end_turn here and skip upstream entirely (0 tokens).
    if isinstance(obj, dict) and upstream_path.split("?")[0].endswith("/v1/messages"):
        cp = warmth_mod._cold_ping_decision(obj)
        if cp:
            msg_id = f"msg_coldping_{n:06d}"
            ack = "Keep-warm ping declined: cache already expired."
            blob = transforms_mod._synth_end_turn_sse(model, ack, msg_id)
            writer_mod._enqueue_bytes(out_dir / f"{stem}.response.sse", blob)
            writer_mod._enqueue_json(out_dir / f"{stem}.response.json",
                {"seq": n, "agent": agent, "role": role, "model": model,
                 "session_id": session_id, "endpoint": "messages",
                 "status_code": 200, "billing": None, "usage": {}, "meta": {},
                 "cold_ping_block": {**cp, "upstream_called": False,
                                     "synthetic_message_id": msg_id,
                                     "ack": ack}})
            print(f"[warmth] #{n} {agent}/{role} declined COLD keep-warm ping "
                  f"({cp['hash'][:12]}…); upstream skipped, 0 tokens", flush=True)
            return StreamingResponse(iter([blob]), status_code=200,
                                     media_type="text/event-stream")

    # ---- SHORTCIRCUIT (experimental): answer the wrap-up turn locally --------
    # If this request is the tool_result continuation of a model-declared
    # terminal edit, synthesize "Done." here and SKIP the upstream call entirely:
    # the ~one-turn context carriage is never shipped, never billed. The file was
    # already modified by the CLI before it sent this request, so nothing about
    # the edit is lost — only the redundant round trip to hear the model stop.
    sc = None
    # not-PASSTHROUGH: the control arm must never answer locally — SC elides a
    # real upstream turn, the strongest possible deviation from byte-verbatim.
    if (isinstance(obj, dict) and not transforms_mod.PASSTHROUGH
            and upstream_path.split("?")[0].endswith("/v1/messages")):
        # RELAY (model's own prose, matched by tool_use_id) takes precedence; in
        # relay mode the sentinel is stripped from history so the canned path
        # won't fire. Without relay, fall back to the history-sentinel decision.
        sc = transforms_mod._shortcircuit_relay_decision(obj) or transforms_mod._shortcircuit_decision(obj)
    if sc:
        msg_id = f"msg_shortcircuit_{n:06d}"
        blob = transforms_mod._synth_end_turn_sse(model, sc["ack"], msg_id)
        writer_mod._enqueue_bytes(out_dir / f"{stem}.response.sse", blob)
        writer_mod._enqueue_json(out_dir / f"{stem}.response.json",
            {"seq": n, "agent": agent, "role": role, "model": model,
             "session_id": session_id, "endpoint": "messages",
             "status_code": 200, "billing": None, "usage": {}, "meta": {},
             "shortcircuit": {**sc, "upstream_called": False,
                              "synthetic_message_id": msg_id,
                              "note": "wrap-up turn answered locally; upstream "
                                      "NOT called; 0 tokens billed"}})
        _tools = sc.get("tools") or sc.get("tool") or sc.get("tool_use_ids") or []
        print(f"[shortcircuit] #{n} {agent}/{role} elided wrap-up after "
              f"{','.join(_tools) if isinstance(_tools, list) else _tools} -> "
              f"{sc['ack']!r} (upstream skipped, 0 tokens)", flush=True)
        return StreamingResponse(iter([blob]), status_code=200,
                                 media_type="text/event-stream")

    if nudge:
        msg_id = f"msg_nudgeswallow_{n:06d}"
        blob = transforms_mod._synth_empty_end_turn_sse(model, msg_id)
        transforms_mod._NUDGE_SWALLOWED[agent] += 1
        writer_mod._enqueue_bytes(out_dir / f"{stem}.response.sse", blob)
        writer_mod._enqueue_json(out_dir / f"{stem}.response.json",
            {"seq": n, "agent": agent, "role": role, "model": model,
             "session_id": session_id, "endpoint": "messages",
             "status_code": 200, "billing": None, "usage": {}, "meta": {},
             "nudge_swallowed": {"upstream_called": False,
                                 "synthetic_message_id": msg_id,
                                 "tail": nudge["tail"]}})
        print(f"[nudge-swallow] #{n} {agent}/{role} answered the CLI's "
              f"no-visible-output nudge with an empty end_turn "
              f"(tail={nudge['tail']}); upstream skipped, 0 tokens", flush=True)
        return StreamingResponse(iter([blob]), status_code=200,
                                 media_type="text/event-stream")

    if nudge_seen and not side_call and not keepwarm:
        try:
            reason = transforms_mod._nudge_forward_reason(
                nudge_pre, session_id, routed=m is not None,
                subagent=writer_mod._is_subagent_role(role), streamed=nudge_streamed)
            line = ("removed" if nudge_strip and nudge_strip["trailing"] == "removed"
                    and "transform_error" not in record else "kept")
            transforms_mod._nudge_count_forwarded(agent, reason)
            writer_mod._enqueue_json(out_dir / f"{stem}.request.json",
                                     {**record, "nudge_forwarded": {"reason": reason, "line": line}})
            print(f"[nudge-forward] #{n} {agent}/{role} forwarded a request with the CLI's "
                  f"no-visible-output nudge upstream (reason={reason}, line={line})", flush=True)
        except Exception as e:
            print(f"[nudge-forward] #{n} {agent}/{role} count failed: {e!r}; "
                  f"forward unaffected", flush=True)

    if nudge_strip and nudge_strip["new"] and not keepwarm and "transform_error" not in record:
        try:
            transforms_mod._nudge_count_history(agent, nudge_strip["new"])
            print(f"[nudge-strip] #{n} {agent}/{role} new no-visible-output line "
                  f"in the history: {nudge_strip['new']}", flush=True)
        except Exception as e:
            print(f"[nudge-strip] #{n} {agent}/{role} count failed: {e!r}; "
                  f"forward unaffected", flush=True)

    # ---- forward upstream; tee the response stream to a .sse file ----
    fwd_headers = {k: v for k, v in request.headers.items() if k.lower() not in core_mod._HOP}
    fwd_headers["accept-encoding"] = "identity"  # force uncompressed so we can read the SSE
    # Downshifted side-call: drop beta tokens the target model may not support
    # (defensive — context-1m is unsupported on haiku; the body rewrite happened
    # up in the transform chain, this is its header half. SIDECALL_BETA_STRIP).
    if "sidecall_downshift" in record and transforms_mod.SIDECALL_BETA_STRIP:
        _beta = fwd_headers.get("anthropic-beta")
        if _beta:
            _kept = [t.strip() for t in _beta.split(",")
                     if t.strip() and t.strip() not in transforms_mod.SIDECALL_BETA_STRIP]
            fwd_headers["anthropic-beta"] = ",".join(_kept)
            record["sidecall_downshift"]["beta_stripped"] = sorted(
                set(t.strip() for t in _beta.split(",")) - set(_kept))
    # Stash this (post-transform) request so POST /_ping?session= can replay it.
    # Only the MAIN LINE (parent agent) is the session's durable, pingable
    # request: a subagent, title side-call, or quota probe shares the session_id
    # but is transient — it must not replace what /_ping replays nor re-anchor the
    # keep-warm hold (else we'd keep a finished subagent's context warm instead
    # of the main agent's, or pin a one-token probe as the replayable body).
    # A keep-warm ping (a consumer's replay of the stash through this proxy) is
    # neither: stashing it would replace the seat's request with its 1-token
    # non-streaming copy, and re-anchoring the hold would reset the ping budget
    # on every ping, which is how a 60 s ping loop stays alive indefinitely.
    if upstream_path.split("?")[0].endswith("/v1/messages"):
        if not side_call and not keepwarm and not writer_mod._is_subagent_role(role):
            pinger_mod._cache_last_request(session_id, obj, fwd_headers, upstream_path,
                                account_uuid)
            transforms_mod._nudge_note_forwarded(nudge_pre, session_id)
            if "hold_echo" not in record:      # the arming turn itself isn't
                hold_mod._hold_note_real_turn(session_id)   # organic; real turns restart
                                                   # the ping budget + window
    req = core_mod._client.build_request(request.method, core_mod.UPSTREAM + upstream_path,
                                headers=fwd_headers, content=raw)
    up = await core_mod._client.send(req, stream=True)
    resp_headers = {k: v for k, v in up.headers.items()
                    if k.lower() not in {"connection", "transfer-encoding",
                                         "content-length", "keep-alive"}}
    base_path = upstream_path.split("?")[0]
    is_messages = base_path.endswith("/v1/messages")
    is_count = base_path.endswith("/count_tokens")
    capture = is_messages or is_count
    chunks = []

    mutate = is_messages and transforms_mod._resp_mutating()
    relay = is_messages and transforms_mod._relay_active()
    buffer_resp = mutate or relay    # both need the full SSE before we can rewrite

    # Generic subscriber tee (SUBSCRIBERS.md): agent-identified routes (m)
    # only, never plain Claude Code traffic; None when no registered
    # subscriber matches this agent, so plain traffic pays nothing.
    sub_tee = (subs_mod._tee_for(agent, session_id, f"{n}-{ts}")
               if m is not None and is_messages else None)

    # Intent-body spill (SPILL.md): rewrite an oversized
    # greedy intent body to a content-addressed pointer. ROUTED traffic only —
    # unrouted requests carry the literal agent name "ext", which is not a seat
    # and has no resolver, so they must never write a spill file. Unlike
    # buffer_resp this holds only the current intent body, never the whole
    # response, so ordinary prose still streams.
    # `not buffer_resp`: RESP_*/relay rewrite the whole blob at the end, which
    # would discard what we rewrote mid-stream. They are off for agent-routed
    # traffic, so this is mutual exclusion made explicit rather than a live case.
    spill_tee = (spill_mod.SpillTee(agent)
                 if m is not None and is_messages and not buffer_resp
                 and spill_mod.enabled() and spill_mod.valid_agent(agent) else None)

    async def body_iter():
        out_blob = None
        try:
            async for chunk in up.aiter_raw():
                if capture:
                    chunks.append(chunk)   # capture the UNMODIFIED upstream bytes
                if not buffer_resp:     # stream verbatim; when buffering we hold
                    yield spill_tee.feed(chunk) if spill_tee is not None else chunk
                if sub_tee is not None:  # after yield: client bytes come first
                    # Deliberately the ORIGINAL chunk: a subscriber is told what
                    # the model SAID, while the CLI transcript gets the pointer.
                    # The two therefore differ on a spilled turn — intended, but
                    # stated here because it is the kind of asymmetry a consumer
                    # should read rather than discover.
                    sub_tee.feed(chunk)
            if spill_tee is not None:
                tail = spill_tee.close()   # unterminated body: never dropped
                if tail:
                    yield tail
                if spill_tee.fired:
                    print(f"[spill] #{n} {agent} {spill_tee.fired} "
                          f"body(ies) -> pointer", flush=True)
            if buffer_resp and chunks:
                full = b"".join(chunks)
                # relay stashes prose + blanks it as a side effect; compute ONCE
                out_blob = transforms_mod._relay_capture_and_strip(full) if relay else transforms_mod._mutate_sse(full)
                yield out_blob          # emit rewritten response once
        finally:
            if sub_tee is not None:
                sub_tee.close()     # flush the tail text.delta, if any
            await up.aclose()
            if capture and chunks:
                blob = b"".join(chunks)
                if is_messages:
                    writer_mod._enqueue_bytes(out_dir / f"{stem}.response.sse", blob)
                    if mutate:
                        writer_mod._enqueue_bytes(out_dir / f"{stem}.response.mutated.sse",
                                       transforms_mod._mutate_sse(blob))
                    if relay and out_blob is not None:
                        writer_mod._enqueue_bytes(out_dir / f"{stem}.response.relayed.sse", out_blob)
                # everything derived from the finished response — billing, view
                # state, ledger stamp, capture, subscriber receipt — lives in
                # receipts; the closure only owns bytes and routing identity
                receipts_mod.anthropic(
                    blob, n=n, ts=ts, agent=agent, role=role, model=model,
                    session_id=session_id, session_key=session_key, obj=obj,
                    agent_header_id=agent_id, keepwarm=keepwarm,
                    title_call=title_call, side_call=side_call, sidecall=sidecall_kind,
                    request_class=request_class, agent_type=agent_type,
                    is_messages=is_messages,
                    routed=(m is not None), out_dir=out_dir, stem=stem,
                    status_code=up.status_code, resp_headers=dict(up.headers),
                    tee_text=(sub_tee.text if sub_tee is not None else None),
                    response_injection=({"append": transforms_mod.RESP_APPEND,
                                         "replace": transforms_mod.RESP_REPLACE}
                                        if mutate else None))

    return StreamingResponse(body_iter(), status_code=up.status_code,
                             headers=resp_headers,
                             media_type=up.headers.get("content-type"))


# Reload persisted state BEFORE serving: armed holds resume (skipping until
# auth is re-donated), totals continue instead of zeroing, the cwd hunt skips
# known sessions. Runs at import so the offline tests exercise it too.
restore_mod._restore_state()

@contextlib.asynccontextmanager
async def _lifespan(app):
    # the hold-warm driver must live on the event loop (it awaits _warm_session
    # on the shared _client). Use the lifespan context manager rather than the
    # on_startup= / on_shutdown= constructor hooks: those were deprecated in
    # Starlette 0.26 and REMOVED in the 1.x line, so on_startup= breaks (and is
    # silently dropped) on a freshly-resolved unpinned install. lifespan= has
    # been supported since 0.13, so this works on both old and new Starlette.
    await hold_mod._start_hold_loop()
    # Warm the /_prune size memo off the request path. The memo persists, so
    # this is a no-op cost on any store that has been scanned before (one stat
    # per dir to re-validate, ~12ms on 4,654) — it exists for the store that has
    # NEVER been scanned, where the first caller would otherwise pay the full
    # cold walk (45.8s) against a 20s client timeout. Daemon thread, so it can
    # never hold up a shutdown, and failures print rather than propagate: this
    # is a cache warm, and the scan is correct without it either way.
    threading.Thread(target=prune_mod.warm_stats_memo,
                     name="prune-memo-warm", daemon=True).start()
    costs_mod.start_backfill()
    yield


_routes = [Route("/{path:path}", handler,
                 methods=["HEAD", "GET", "POST", "PUT", "DELETE"])]
if codex_mod._websocket_available():
    _routes.append(WebSocketRoute("/{path:path}", websocket_handler))

app = Starlette(routes=_routes, lifespan=_lifespan)

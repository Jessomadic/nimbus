"""Keyless web search for Lumos on Nimbus (what Hermes used: web.search_backend ddgs).

A minimal MCP stdio server (newline-delimited JSON-RPC 2.0) with one read-only tool,
``web_search``. Run it with the Hermes runtime venv, which has the ``ddgs`` package.
No API keys, no state, no writes.
"""
from __future__ import annotations

import html
import json
import re
import sys
import time
import urllib.parse
import urllib.request

PROTOCOL = "2025-06-18"
TOOL = {
    "name": "web_search",
    "description": "Search the public web (DuckDuckGo and other keyless engines via ddgs). Returns titles, URLs and snippets. Read-only.",
    "inputSchema": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "Search terms"},
            "limit": {"type": "integer", "minimum": 1, "maximum": 20, "default": 8},
        },
        "required": ["query"],
        "additionalProperties": False,
    },
    "annotations": {"readOnlyHint": True, "openWorldHint": True},
}


# ddgs "auto" often returns nothing for a query that works a second later (live 2026-11-25:
# "Node.js 26 release date" failed twice, then returned 5). Fall back across keyless engines.
BACKENDS = ("auto", "brave", "mojeek", "yahoo", "duckduckgo", "startpage")


ASKING = {"why", "how", "what", "when", "where", "who", "which", "do", "does", "did", "is", "are", "was", "were", "can", "the", "a", "an", "of", "in", "on", "to", "and", "always", "really"}


def encyclopedia(query: str, limit: int) -> list[dict]:
    """The official search of Wikipedia. Made for programs, no key; it still answers when the engines refuse."""
    # "why fresh snow muffles sound" found films that have "why" in them: only the subject counts there.
    subject = " ".join(w for w in query.split() if w.lower().strip("?") not in ASKING)
    url = "https://en.wikipedia.org/w/api.php?" + urllib.parse.urlencode({"action": "query", "list": "search", "srsearch": subject or query, "srlimit": min(limit, 10), "format": "json", "utf8": 1})
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "Nimbus/0.2"}), timeout=15) as reply:
        found = json.load(reply).get("query", {}).get("search", [])
    return [{"title": r["title"], "url": "https://en.wikipedia.org/wiki/" + urllib.parse.quote(r["title"].replace(" ", "_"), safe="(),_"), "snippet": html.unescape(re.sub(r"<[^>]+>", "", r.get("snippet", "")))} for r in found]


# On 2026-12-29 every engine failed at once and the next minute some worked again: a second round, then the encyclopedia.
def search(query: str, limit: int, engine=None, pause: float = 4.0, last=encyclopedia) -> list[dict]:
    errors = []
    for turn in range(2):
        if turn:
            time.sleep(pause)
        hits = engines(query, limit, errors, engine)
        if hits:
            return hits
    try:
        hits = last(query, limit)
        if hits:
            return hits
        errors.append("wikipedia: no results")
    except Exception as exc:
        errors.append(f"wikipedia: {exc}")
    raise RuntimeError("No results from any engine (" + "; ".join(errors)[-600:] + ")")


def engines(query: str, limit: int, errors: list[str], engine=None) -> list[dict]:
    if engine is None:
        from ddgs import DDGS
        engine = lambda q, n, backend: DDGS().text(q, max_results=n, backend=backend)
    for backend in BACKENDS:
        try:
            results = engine(query, limit, backend) or []
        except Exception as exc:  # "No results found" is raised as an exception
            errors.append(f"{backend}: {exc}")
            continue
        hits = [{"title": r.get("title", ""), "url": r.get("href") or r.get("url", ""), "snippet": r.get("body", "")} for r in results]
        # An engine that hides its results behind its own relative links ("/go/v1/...", live 2026-12-29) gives nothing that can be opened.
        hits = [h for h in hits if str(h["url"]).lower().startswith(("https://", "http://"))]
        if hits:
            return hits
        errors.append(f"{backend}: no results")
    return []


def handle(msg: dict) -> dict | None:
    method, mid = msg.get("method"), msg.get("id")
    if mid is None:
        return None  # notification
    if method == "initialize":
        result = {"protocolVersion": msg.get("params", {}).get("protocolVersion", PROTOCOL),
                  "capabilities": {"tools": {}}, "serverInfo": {"name": "lumos-web-search", "version": "1.0.0"}}
    elif method == "tools/list":
        result = {"tools": [TOOL]}
    elif method == "tools/call":
        params = msg.get("params") or {}
        args = params.get("arguments") or {}
        if params.get("name") != "web_search" or not isinstance(args.get("query"), str) or not args["query"].strip():
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "web_search needs a query"}}
        try:
            limit = max(1, min(20, int(args.get("limit", 8))))
            hits = search(args["query"].strip()[:400], limit)
            result = {"content": [{"type": "text", "text": json.dumps({"query": args["query"], "results": hits}, ensure_ascii=False)}],
                      "structuredContent": {"results": hits}, "isError": False}
        except Exception as exc:  # network or engine failure: report, never invent results
            result = {"content": [{"type": "text", "text": f"Search failed: {type(exc).__name__}: {exc}"}], "isError": True}
    elif method == "ping":
        result = {}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"Unknown method {method}"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def main() -> None:
    # MCP stdio is UTF-8. The Windows default (cp1252) turned "—" into "�" and crashed the
    # server on characters outside cp1252 (live 2026-11-25: U+2011 in a search snippet).
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    stdout = sys.stdout
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            reply = handle(json.loads(line))
        except Exception as exc:
            reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(exc)}}
        if reply is not None:
            stdout.write(json.dumps(reply, ensure_ascii=False) + "\n")
            stdout.flush()


if __name__ == "__main__":
    main()

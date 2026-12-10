"""Segue as an MCP server: an agent asks how two musicians are connected and gets
cited hops back, straight from segue.rl with Relate running in-process.

    uv run python pipeline/mcp_server.py          # stdio, for Claude Code / Desktop

The store opens read-only, so no tool can change the graph. Every hop carries the
Wikidata IDs of both artists and the reference the statement cites, so an agent
can quote its source instead of guessing.
"""

from __future__ import annotations

from typing import Any

from mcp.server.fastmcp import FastMCP

import segue

MAX_ROWS = 100
STATEMENT_TIMEOUT_S = 10
WIKIDATA = "https://www.wikidata.org/wiki/"

mcp = FastMCP(
    "segue",
    instructions=(
        "A graph of 10,625 musicians and bands from Wikidata: who influenced, taught, "
        "played with or sampled whom. Use `thread` to explain how two artists are "
        "connected, or how an artist leads to a genre; quote each hop's source. If no thread is found, say so rather than "
        "inventing one. `sounds_like` is a genre-based suggestion, not a documented link."
    ),
)
_db = segue.open_store()
_db.statement_timeout = STATEMENT_TIMEOUT_S


_names = segue.Names(_db)


def _resolve(name: str) -> dict[str, Any] | None:
    return _names.artist(name)


def _unknown(name: str) -> str:
    return segue.missing(_names, name) + " Or try find_artist."


def _hop(hop: dict[str, Any], names: dict[str, str]) -> dict[str, Any]:
    cited = bool(hop.get("cite"))
    record = hop["type"] in ("MEMBER_OF", "SAMPLED")
    return {
        "says": segue.describe(hop, names),
        "relationship": hop["type"],
        "from": {"name": names.get(hop["from"]), "qid": hop["from"], "url": WIKIDATA + hop["from"]},
        "to": {"name": names.get(hop["to"]), "qid": hop["to"], "url": WIKIDATA + hop["to"]},
        "source": segue.source_of(hop),
        "source_url": hop.get("url"),
        # cited: a published reference. record: a line-up or track record, which is
        # itself the documentation. uncited: a claim Wikidata gives no reference for.
        "evidence": "cited" if cited else "record" if record else "uncited",
        "cited": cited,
    }


@mcp.tool()
def find_artist(name: str) -> list[dict[str, Any]]:
    """Look up artists whose name contains `name` (case-insensitive), most notable first.
    Use this when `thread` cannot resolve a name."""
    rows = _db.execute(
        """MATCH (a:Artist) WHERE toLower(a.name) CONTAINS toLower($name)
           RETURN a.qid AS qid, a.name AS name, a.born AS born, a.desc AS description
           ORDER BY a.sitelinks DESC LIMIT 10""",
        {"name": name},
    )
    return list(rows)


@mcp.tool()
def thread(
    source: str,
    target: str,
    routes: int = 1,
    scenic: bool = False,
    cited_only: bool = False,
    lineage: bool = False,
    before_year: int | None = None,
) -> dict[str, Any]:
    """The shortest documented chain of relationships from one artist to another, or
    to a genre. Names are English Wikidata labels and forgiving: "Beatles", "beyonce"
    and "Mozart" resolve. `target` may be a genre such as "techno": the thread then ends
    at the nearest of that genre's best-known artists.

    routes: how many alternative shortest routes (SHORTEST k, 1-5).
    scenic: avoid hub artists with more than 25 links.
    cited_only: no uncited claims. Influence and teacher steps must cite a published
      source; band line-ups and samples are records and always allowed.
    lineage: every step must run forward in time (source shaped target).
    before_year: only pass through artists born or formed before this year.
    """
    a, b = _names.artist(source), _names.destination(target)
    if a is None or b is None:
        unknown = " ".join(_unknown(n) for n, r in ((source, a), (target, b)) if r is None)
        return {"found": False, "error": unknown}
    if a["qid"] == b["qid"]:
        return {"found": False, "error": f"Both names are {a['name']}. Pick two different artists."}
    to_genre = bool(b.get("genre"))
    params: dict[str, Any] = {"from": a["qid"], "to": b["qid"]}
    if scenic:
        params["maxDegree"] = segue.SCENIC_MAX_DEGREE
    if before_year is not None:
        params["before"] = before_year
    build = segue.genre_thread_query if to_genre else segue.thread_query
    query = build(max(1, min(routes, 5)), scenic, cited_only, lineage, before_year is not None)
    rows = list(_db.execute(query, params))
    if not rows:
        target_name = f"an artist who plays {b['name']}" if to_genre else b["name"]
        return {
            "found": False,
            "answer": f"No documented thread from {a['name']} to {target_name} within "
            f"{segue.MAX_HOPS} steps under these rules.",
        }
    out = []
    for route in rows:
        names = {n["qid"]: n["name"] for n in route["nodes"]}
        hops = [_hop(h, names) for h in route["rels"]]
        entry: dict[str, Any] = {
            "steps": len(route["rels"]),
            "artists": [n["name"] for n in route["nodes"]],
            "evidence": {kind: sum(h["evidence"] == kind for h in hops) for kind in ("cited", "record", "uncited")},
            "hops": hops,
        }
        if to_genre:
            last = route["nodes"][-1]
            entry["ends_at_genre"] = {
                "says": f"{last['name']} plays {route['genre']['name']}",
                "source": "Wikidata genre statement (P136)",
                "source_url": f"{WIKIDATA}{last['qid']}#P136",
            }
        out.append(entry)
    return {"found": True, "from": a, "to": b, "routes": out, "cypher": query.strip(), "params": params}


@mcp.tool()
def roots(name: str) -> dict[str, Any]:
    """Who shaped an artist: influences and teachers, one to three generations back."""
    artist = _resolve(name)
    if artist is None:
        return {"error": _unknown(name)}
    generations = list(_db.execute(segue.ROOTS, {"qid": artist["qid"]}))
    if not generations:
        return {"artist": artist, "generations": [], "answer": f"Wikidata documents no influences or teachers for {artist['name']}."}
    return {"artist": artist, "generations": generations}


@mcp.tool()
def sounds_like(name: str) -> dict[str, Any]:
    """Artists with similar genres (exact vector search over a genre embedding), each
    with the length of the shortest documented thread to them, if any within 4 steps.
    Similarity is computed from genre tags; it is not a Wikidata claim."""
    artist = _resolve(name)
    if artist is None:
        return {"error": _unknown(name)}
    similar = list(_db.execute(segue.SOUNDS_LIKE, {"qid": artist["qid"]}))
    note = "similarity comes from genre tags, not from a documented relationship"
    if not similar:
        note = f"Wikidata gives {artist['name']} no genre tags, so there is nothing to compare."
    return {"artist": artist, "note": note, "similar": similar}


@mcp.tool()
def cypher(query: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """Run a read-only Cypher query against the graph. Labels: Artist {qid, name, kind,
    born, died, country, desc, degree, sound}, Genre {qid, name}. Relationships:
    INFLUENCED_BY, STUDENT_OF, MEMBER_OF {start, end}, SAMPLED {track, sampledTrack},
    PLAYS (Artist->Genre), SUBGENRE_OF. Influence/teacher edges carry {cite, url}.
    Writes are refused. At most 100 rows come back."""
    try:
        rows = list(_db.execute(query, params or {}))
    except Exception as err:  # the engine's message is the most useful answer here
        return {"error": str(err)}
    return {"rows": rows[:MAX_ROWS], "truncated": len(rows) > MAX_ROWS}


if __name__ == "__main__":
    mcp.run()

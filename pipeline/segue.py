"""Query segue.rl from the terminal, with Relate running in-process.

    uv run python pipeline/segue.py thread "Johann Sebastian Bach" "Daft Punk"
    uv run python pipeline/segue.py thread "Robert Johnson" "Radiohead" --scenic --cited
    uv run python pipeline/segue.py roots "Daft Punk"
    uv run python pipeline/segue.py cypher "MATCH (a:Artist) RETURN count(a) AS artists"

Opens the store read-only: Relate refuses any write.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import relate

STORE = Path(__file__).resolve().parent.parent / "segue.rl"
EDGE_TYPES = "INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED"
SCENIC_MAX_DEGREE = 25
MAX_HOPS = 12

FIND_ARTIST = """
MATCH (a:Artist) WHERE toLower(a.name) = toLower($name)
RETURN a.qid AS qid, a.name AS name ORDER BY a.sitelinks DESC LIMIT 1
"""

ROOTS = """
MATCH p = (n:Artist {qid: $qid})-[:INFLUENCED_BY|STUDENT_OF]->{1,3}(anc:Artist)
WITH anc, min(length(p)) AS generation ORDER BY anc.sitelinks DESC
RETURN generation, count(DISTINCT anc) AS total, collect(DISTINCT anc.name)[..8] AS artists
ORDER BY generation
"""

SOUNDS_LIKE = """
MATCH (n:Artist {qid: $qid})
MATCH (m:Artist)
  SEARCH m IN (VECTOR INDEX artist_sound FOR n.sound LIMIT 11)
  SCORE AS similarity
WITH n, m, similarity WHERE m <> n
OPTIONAL MATCH p = SHORTEST 1 (n)-[:INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED]-{1,4}(m)
RETURN m.qid AS qid, m.name AS name, round(similarity, 3) AS similarity, length(p) AS hops
ORDER BY similarity DESC
"""


def open_store() -> relate.Connection:
    if not STORE.exists():
        sys.exit("segue.rl not found. Run: uv run python pipeline/build_graph.py")
    return relate.connect(str(STORE), read_only=True)


DESCENT_TYPES = "INFLUENCED_BY|STUDENT_OF|SAMPLED"


def thread_query(routes: int, scenic: bool, cited: bool, lineage: bool = False, before: bool = False) -> str:
    """Shortest documented paths. With lineage, every step must run forward in
    time: from an artist to someone they influenced, taught or were sampled by.
    Every rule sits inside the quantified path pattern, so it applies during the
    search; a WHERE after SHORTEST k would drop chosen routes and return fewer."""
    step = f"(x)<-[r:{DESCENT_TYPES}]-(y)" if lineage else f"(x)-[r:{EDGE_TYPES}]-(y)"
    rules = []
    if scenic:
        rules.append("(y.degree <= $maxDegree OR y.qid = $to)")
    if before:
        rules.append("(y.born < $before OR y.qid = $to)")
    if cited:
        rules.append("(r.cite IS NOT NULL OR type(r) IN ['MEMBER_OF', 'SAMPLED'])")
    where = f" WHERE {' AND '.join(rules)}" if rules else ""
    return f"""
MATCH (a:Artist {{qid: $from}}), (b:Artist {{qid: $to}})
MATCH p = SHORTEST {routes} (a) ({step}{where}){{1,{MAX_HOPS}}} (b)
RETURN [n IN nodes(p) | n {{.qid, .name, .born, .country}}] AS nodes,
       [r IN relationships(p) | {{type: type(r), from: startNode(r).qid, to: endNode(r).qid,
         cite: r.cite, url: r.url, start: r.start, end: r.end,
         track: r.track, sampledTrack: r.sampledTrack}}] AS rels
"""


def describe(hop: dict, names: dict[str, str]) -> str:
    a, b = names.get(hop["from"], hop["from"]), names.get(hop["to"], hop["to"])
    kind = hop["type"]
    if kind == "INFLUENCED_BY":
        return f"{b} influenced {a}"
    if kind == "STUDENT_OF":
        return f"{b} taught {a}"
    if kind == "MEMBER_OF":
        years = f" ({hop['start']}-{hop['end'] or ''})" if hop.get("start") else ""
        return f"{a} played in {b}{years}"
    if kind == "SAMPLED":
        track = f": '{hop['track']}' uses '{hop['sampledTrack']}'" if hop.get("track") else ""
        return f"{a} sampled {b}{track}"
    return f"{a} - {b}"


def find(db: relate.Connection, name: str) -> dict:
    rows = list(db.execute(FIND_ARTIST, {"name": name}))
    if not rows:
        sys.exit(f"No artist named '{name}' in the graph. Names follow English Wikidata labels.")
    return rows[0]


def cmd_thread(db: relate.Connection, args: argparse.Namespace) -> None:
    a, b = find(db, args.source), find(db, args.target)
    params = {"from": a["qid"], "to": b["qid"]}
    if args.scenic:
        params["maxDegree"] = SCENIC_MAX_DEGREE
    rows = list(db.execute(thread_query(args.routes, args.scenic, args.cited, args.lineage), params))
    if args.json:
        print(json.dumps(rows, indent=2, ensure_ascii=False))
        return
    if not rows:
        print(f"No documented thread from {a['name']} to {b['name']} within {MAX_HOPS} steps.")
        return
    for i, route in enumerate(rows, 1):
        names = {n["qid"]: n["name"] for n in route["nodes"]}
        print(f"\nRoute {i}: {len(route['rels'])} steps")
        for n, hop in zip(route["nodes"], route["rels"] + [None]):
            print(f"  {n['name']}" + (f" ({n['born']})" if n.get("born") else ""))
            if hop:
                source = hop.get("cite") or "Wikidata"
                print(f"   |  {describe(hop, names)}   [{source}]")


def cmd_roots(db: relate.Connection, args: argparse.Namespace) -> None:
    artist = find(db, args.name)
    for row in db.execute(ROOTS, {"qid": artist["qid"]}):
        print(f"{row['generation']} step(s): {row['total']:>4}  e.g. {', '.join(row['artists'])}")


def cmd_cypher(db: relate.Connection, args: argparse.Namespace) -> None:
    for row in db.execute(args.query):
        print(json.dumps(row, ensure_ascii=False, default=str))


def main() -> None:
    parser = argparse.ArgumentParser(description="Query the Segue graph (segue.rl).")
    sub = parser.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("thread", help="documented paths between two artists")
    t.add_argument("source")
    t.add_argument("target")
    t.add_argument("--routes", type=int, default=1, help="how many shortest routes (SHORTEST k)")
    t.add_argument("--scenic", action="store_true", help=f"avoid artists with more than {SCENIC_MAX_DEGREE} links")
    t.add_argument("--cited", action="store_true", help="influence/teacher steps must cite a source")
    t.add_argument("--lineage", action="store_true", help="only follow descent: SOURCE shaped TARGET")
    t.add_argument("--json", action="store_true")
    r = sub.add_parser("roots", help="who shaped an artist, by generation")
    r.add_argument("name")
    c = sub.add_parser("cypher", help="run any Cypher statement")
    c.add_argument("query")
    args = parser.parse_args()
    db = open_store()
    {"thread": cmd_thread, "roots": cmd_roots, "cypher": cmd_cypher}[args.cmd](db, args)


if __name__ == "__main__":
    main()

"""Query segue.rl from the terminal, with Relate running in-process.

    uv run python pipeline/segue.py thread "Johann Sebastian Bach" "Daft Punk"
    uv run python pipeline/segue.py thread "Bach" techno            # a genre as the destination
    uv run python pipeline/segue.py thread "Ravi Shankar" "Radiohead" --scenic --routes 3
    uv run python pipeline/segue.py roots "Nirvana"
    uv run python pipeline/segue.py cypher "MATCH (a:Artist) RETURN count(a) AS artists"

Opens the store read-only: Relate refuses any write.
"""

from __future__ import annotations

import argparse
import json
import sys
import unicodedata
from pathlib import Path

import relate

STORE = Path(__file__).resolve().parent.parent / "segue.rl"
EDGE_TYPES = "INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED"
SCENIC_MAX_DEGREE = 25
MAX_HOPS = 12

GENRE_DESTINATIONS = 60

ALL_ARTISTS = "MATCH (a:Artist) RETURN a.qid AS qid, a.name AS name, a.sitelinks AS sitelinks"
ALL_GENRES = "MATCH (g:Genre) RETURN g.qid AS qid, g.name AS name, g.artists AS artists"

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


RETURN_THREAD = """RETURN [n IN nodes(p) | n {.qid, .name, .born, .country}] AS nodes,
       [r IN relationships(p) | {type: type(r), from: startNode(r).qid, to: endNode(r).qid,
         cite: r.cite, url: r.url, start: r.start, end: r.end,
         track: r.track, sampledTrack: r.sampledTrack}] AS rels"""


def step_pattern(scenic: bool, cited: bool, lineage: bool, before: bool, exempt_target: bool) -> str:
    """The quantified path pattern. Every rule sits in its inline WHERE, so it applies
    during the search; a WHERE after SHORTEST k would drop chosen routes and return fewer.
    With lineage, every step runs forward in time: from an artist to someone they
    influenced, taught or were sampled by."""
    step = f"(x)<-[r:{DESCENT_TYPES}]-(y)" if lineage else f"(x)-[r:{EDGE_TYPES}]-(y)"
    exempt = " OR y.qid = $to" if exempt_target else ""
    rules = []
    if scenic:
        rules.append(f"(y.degree <= $maxDegree{exempt})" if exempt else "y.degree <= $maxDegree")
    if before:
        rules.append(f"(y.born < $before{exempt})" if exempt else "y.born < $before")
    if cited:
        rules.append("r.sourced = true")
    where = f" WHERE {' AND '.join(rules)}" if rules else ""
    return f"({step}{where}){{1,{MAX_HOPS}}}"


def thread_query(routes: int, scenic: bool, cited: bool, lineage: bool = False, before: bool = False) -> str:
    """Shortest documented paths between two artists."""
    return f"""
MATCH (a:Artist {{qid: $from}}), (b:Artist {{qid: $to}})
MATCH p = SHORTEST {routes} (a) {step_pattern(scenic, cited, lineage, before, True)} (b)
{RETURN_THREAD}
"""


def genre_thread_query(routes: int, scenic: bool, cited: bool, lineage: bool = False, before: bool = False) -> str:
    """"Is there a path from Bach to techno?" The destination is a :Genre, so the walk
    may end at any artist Wikidata tags with it. The best-known GENRE_DESTINATIONS are
    tried: one shortest thread to each, then the shortest of those, better-documented
    threads first among equals. The destination obeys the scenic and era rules itself."""
    ends = ["b <> a"] + (["b.degree <= $maxDegree"] if scenic else []) + (["b.born < $before"] if before else [])
    return f"""
MATCH (a:Artist {{qid: $from}})
MATCH (b:Artist)-[:PLAYS]->(g:Genre {{qid: $to}}) WHERE {' AND '.join(ends)}
WITH a, b, g ORDER BY b.sitelinks DESC LIMIT {GENRE_DESTINATIONS}
MATCH p = SHORTEST 1 (a) {step_pattern(scenic, cited, lineage, before, False)} (b)
{RETURN_THREAD},
       g {{.qid, .name}} AS genre
ORDER BY length(p), size([r IN relationships(p) WHERE r.sourced = true]) DESC, b.sitelinks DESC
LIMIT {routes}
"""


def fold(text: str) -> str:
    """Lower case, no accents, no leading "the": "Beyonce" finds Beyoncé, "beatles" The Beatles."""
    plain = "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c))
    plain = " ".join(plain.lower().split())
    return plain.removeprefix("the ")


class Names:
    """Forgiving name lookup over the store's artists and genres, loaded once."""

    def __init__(self, db: relate.Connection) -> None:
        artists = sorted(db.execute(ALL_ARTISTS), key=lambda a: -(a["sitelinks"] or 0))
        self.artists = [(fold(a["name"]), {"qid": a["qid"], "name": a["name"]}) for a in artists]
        self.genres = {fold(g["name"]): {"qid": g["qid"], "name": g["name"], "genre": True} for g in db.execute(ALL_GENRES)}

    def candidates(self, name: str, limit: int = 5) -> list[dict]:
        """Artists whose name contains `name` as a word, best known first."""
        key = fold(name)
        if not key:
            return []
        hits = [entry for folded, entry in self.artists if f" {key} " in f" {folded} "]
        return hits[:limit]

    def artist(self, name: str) -> dict | None:
        """An exact match (ignoring case, accents and "the"), else the best-known
        artist whose name contains the words: "Mozart" is Wolfgang Amadeus Mozart."""
        key = fold(name)
        exact = next((entry for folded, entry in self.artists if folded == key), None)
        return exact or next(iter(self.candidates(name, 1)), None)

    def destination(self, name: str) -> dict | None:
        """An artist, or a genre such as "techno". An exactly named artist wins over a
        genre, and a genre over an artist whose name merely contains the word."""
        key = fold(name)
        exact = next((entry for folded, entry in self.artists if folded == key), None)
        return exact or self.genres.get(key) or self.artist(name)


def source_of(hop: dict) -> str:
    """Where a step comes from, in words. Only influence and teacher statements can
    carry a published reference; a membership or a sample is itself a record."""
    if hop.get("cite"):
        return hop["cite"]
    if hop["type"] == "MEMBER_OF":
        return "Wikidata band line-up record"
    if hop["type"] == "SAMPLED":
        return "Wikidata track record"
    return "Wikidata statement, no reference given"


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


def missing(names: Names, name: str) -> str:
    near = ", ".join(c["name"] for c in names.candidates(name.split()[-1])) if name.split() else ""
    hint = f" Did you mean: {near}?" if near else " Names follow English Wikidata labels."
    return f"No artist named '{name}' in the graph.{hint}"


def find(names: Names, name: str) -> dict:
    entry = names.artist(name)
    if entry is None:
        sys.exit(missing(names, name))
    return entry


def cmd_thread(db: relate.Connection, args: argparse.Namespace) -> None:
    names = Names(db)
    a = find(names, args.source)
    b = names.destination(args.target)
    if b is None:
        sys.exit(missing(names, args.target))
    if a["qid"] == b["qid"]:
        sys.exit(f"Both names are {a['name']}. Pick two different artists.")
    to_genre = bool(b.get("genre"))
    params = {"from": a["qid"], "to": b["qid"]}
    if args.scenic:
        params["maxDegree"] = SCENIC_MAX_DEGREE
    if args.before is not None:
        params["before"] = args.before
    build = genre_thread_query if to_genre else thread_query
    rows = list(db.execute(build(args.routes, args.scenic, args.cited, args.lineage, args.before is not None), params))
    if args.json:
        print(json.dumps(rows, indent=2, ensure_ascii=False))
        return
    target = f"an artist who plays {b['name']}" if to_genre else b["name"]
    if not rows:
        print(f"No documented thread from {a['name']} to {target} within {MAX_HOPS} steps under these rules.")
        return
    print(f"{a['name']} to {b['name']}" + (" (genre)" if to_genre else ""))
    for i, route in enumerate(rows, 1):
        by_qid = {n["qid"]: n["name"] for n in route["nodes"]}
        steps = len(route["rels"])
        print(f"\nRoute {i}: {steps} {'step' if steps == 1 else 'steps'}")
        for n, hop in zip(route["nodes"], route["rels"] + [None]):
            print(f"  {n['name']}" + (f" ({n['born']})" if n.get("born") else ""))
            if hop:
                print(f"   |  {describe(hop, by_qid)}   [{source_of(hop)}]")
        if to_genre:
            print(f"   |  {route['nodes'][-1]['name']} plays {route['genre']['name']}   [Wikidata genre statement]")


def cmd_roots(db: relate.Connection, args: argparse.Namespace) -> None:
    artist = find(Names(db), args.name)
    rows = list(db.execute(ROOTS, {"qid": artist["qid"]}))
    if not rows:
        print(f"Wikidata documents no influences or teachers for {artist['name']}.")
    for row in rows:
        print(f"{row['generation']} step(s): {row['total']:>4}  e.g. {', '.join(row['artists'])}")


def cmd_cypher(db: relate.Connection, args: argparse.Namespace) -> None:
    for row in db.execute(args.query):
        print(json.dumps(row, ensure_ascii=False, default=str))


def main() -> None:
    parser = argparse.ArgumentParser(description="Query the Segue graph (segue.rl).")
    sub = parser.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("thread", help="documented paths from an artist to an artist or a genre")
    t.add_argument("source")
    t.add_argument("target", help="an artist, or a genre such as techno")
    t.add_argument("--routes", type=int, default=1, help="how many shortest routes (SHORTEST k)")
    t.add_argument("--scenic", action="store_true", help=f"avoid artists with more than {SCENIC_MAX_DEGREE} links")
    t.add_argument("--cited", action="store_true", help="influence/teacher steps must cite a source")
    t.add_argument("--lineage", action="store_true", help="only follow descent: SOURCE shaped TARGET")
    t.add_argument("--before", type=int, help="only pass through artists born or formed before this year")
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

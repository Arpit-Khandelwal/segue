"""Build the Segue graph from data/raw into a single-file Relate store.

    uv run python pipeline/build_graph.py            # -> segue.rl
    uv run python pipeline/build_graph.py --export   # also -> web/public/graph.json

The .rl file is the source of truth. The browser bundle (graph.json) is
exported *from* the .rl store, never from the raw files, so the CLI, Python and
the browser all see the same graph.
"""

from __future__ import annotations

import argparse
import json
import shutil
import re
import urllib.parse
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import relate

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "raw"
STORE = ROOT / "segue.rl"
WEB_GRAPH = ROOT / "web" / "public" / "graph.json"

MUSIC_OCCUPATIONS = {
    "Q639669", "Q177220", "Q36834", "Q753110", "Q855091", "Q130857", "Q183945",
    "Q486748", "Q2252262", "Q386854", "Q584301", "Q158852", "Q765778", "Q1259917",
    "Q1415090", "Q488205", "Q12800682", "Q1075651", "Q5371902", "Q2643890",
    "Q806349", "Q1198887", "Q16010345",
}
GROUP_CLASSES = {
    "Q215380", "Q5741069", "Q2088357", "Q9212979", "Q281643", "Q641066",
    "Q216337", "Q56816954", "Q7623982", "Q3313055",
}
MIN_GENRE_ARTISTS = 3
EMBED_DIM = 24
BATCH = 2000


def qid(uri: str) -> str:
    return uri.rsplit("/", 1)[-1]


def year(value: str | None) -> int | None:
    if not value:
        return None
    try:
        sign = -1 if value.startswith("-") else 1
        return sign * int(value.lstrip("-+")[:4])
    except ValueError:
        return None


def load(name: str) -> list[dict]:
    path = RAW / f"{name}.json"
    return json.loads(path.read_text()) if path.exists() else []


@dataclass
class Graph:
    artists: dict[str, dict] = field(default_factory=dict)
    genres: dict[str, dict] = field(default_factory=dict)
    rels: list[dict] = field(default_factory=list)


def extra_labels() -> dict[str, str]:
    """Names the English label service missed ("mul" labels); English wins."""
    labels: dict[str, str] = {}
    for row in load("labels"):
        key = qid(row["e"])
        if key not in labels or row.get("lang") == "en":
            labels[key] = row["label"]
    return labels


def build_artists() -> dict[str, dict]:
    """One record per musical entity (person with a music occupation, or a band)."""
    artists: dict[str, dict] = {}
    fallback = extra_labels()
    for row in load("nodes"):
        key = qid(row["e"])
        if key in artists:
            continue
        occs = set(filter(None, row.get("occs", "").split("|")))
        classes = set(filter(None, row.get("classes", "").split("|")))
        is_human = row.get("isHuman") == "true"
        is_group = bool(classes & GROUP_CLASSES)
        if not ((is_human and occs & MUSIC_OCCUPATIONS) or is_group):
            continue
        name = row.get("eLabel", key)
        if name == key:
            name = fallback.get(key, key)
        if name == key:  # no English label: not useful to a reader
            continue
        image = row.get("image", "")
        artists[key] = {
            "qid": key,
            "name": name,
            "kind": "person" if is_human else "group",
            "desc": row.get("eDescription", ""),
            "born": year(row.get("born") or row.get("formed")),
            "died": year(row.get("died")),
            "country": row.get("countryLabel", ""),
            "image": urllib.parse.unquote(image.rsplit("/", 1)[-1]) if image else "",
            "sitelinks": int(row.get("sitelinks", 0) or 0),
            "work": row.get("notableWork", ""),
            "genres": [g for g in row.get("genres", "").split("|") if g],
        }
    return artists


def source_labels() -> dict[str, str]:
    return {qid(r["s"]): r.get("sLabel", "") for r in load("sources")}


QID_ONLY = re.compile(r"^Q\d+$")
UNCITED = {"cite": "", "url": ""}


def cited(row: dict, labels: dict[str, str]) -> dict:
    """The reference a statement cites: the work it was "stated in", else the
    site its "reference URL" points at.

    Two kinds of reference do not count as a source. A work with no label comes
    back from Wikidata as its bare ID ("Q1128537"), which tells a reader nothing.
    And Wikipedia citing itself ("imported from English Wikipedia", or a
    wikipedia.org URL) is not a published source for the claim.
    """
    stated = qid(row["statedIn"]) if row.get("statedIn") else ""
    url = row.get("refUrl", "")
    label = labels.get(stated, "")
    if QID_ONLY.match(label):
        label = ""
    if not label and url:
        label = urllib.parse.urlparse(url).netloc.removeprefix("www.")
    if "wikipedia" in label.lower():
        return dict(UNCITED)
    return {"cite": label, "url": url}


LIST_OF_STUDENTS = "list of students of "


def wrong_list(cite: str, teacher: str) -> bool:
    """True when a teacher statement cites a list of some *other* teacher's students.

    Wikidata has 175 "student of Nadia Boulanger" statements whose reference is
    "list of students of Frédéric Chopin" (Q723387). Shown as a source, that would
    be a receipt that contradicts the step, so the step counts as uncited instead.
    """
    return cite.startswith(LIST_OF_STUDENTS) and cite[len(LIST_OF_STUDENTS):] != teacher


def build_rels(artists: dict[str, dict]) -> list[dict]:
    """Documented artist-to-artist edges. One edge per (type, a, b); keep the best citation."""
    labels = source_labels()
    best: dict[tuple[str, str, str], dict] = {}

    def add(rel_type: str, a: str, b: str, props: dict) -> None:
        if a == b or a not in artists or b not in artists:
            return
        key = (rel_type, a, b)
        current = best.get(key)
        if current is None or (not current.get("cite") and props.get("cite")):
            # Empty strings become nulls so `r.cite IS NOT NULL` means "has a citation".
            clean = {k: (v if v != "" else None) for k, v in props.items()}
            best[key] = {"type": rel_type, "a": a, "b": b, **clean}

    for name in ("edges_influence_person", "edges_influence_group"):
        for row in load(name):
            add("INFLUENCED_BY", qid(row["a"]), qid(row["b"]), {"pid": "P737", **cited(row, labels)})
    mismatched = 0
    for row in load("edges_student"):
        ref = cited(row, labels)
        teacher = artists.get(qid(row["b"]), {}).get("name", "")
        if wrong_list(ref["cite"], teacher):
            mismatched += 1
            ref = {"cite": "", "url": ""}
        add("STUDENT_OF", qid(row["a"]), qid(row["b"]), {"pid": "P1066", **ref})
    print(f"dropped {mismatched} teacher references that cite another teacher's list of students")
    # A musician who left and rejoined has one statement per stint. One edge per pair
    # keeps the whole span: earliest start, latest end, and no end if a stint is open.
    spans: dict[tuple[str, str], dict] = {}
    for name, pid in (("edges_member", "P463"), ("edges_haspart", "P527")):
        for row in load(name):
            a, b = qid(row["a"]), qid(row["b"])
            start, end = year(row.get("start")), year(row.get("end"))
            span = spans.setdefault((a, b), {"pid": pid, "starts": [], "ends": [], "open": False})
            if start is not None:
                span["starts"].append(start)
                span["open"] = span["open"] or end is None
            if end is not None:
                span["ends"].append(end)
    for (a, b), span in spans.items():
        start = min(span["starts"], default=None)
        end = None if span["open"] else max(span["ends"], default=None)
        if start is not None and end is not None and end < start:
            start = end = None  # contradictory years are worse than none
        add("MEMBER_OF", a, b, {"pid": span["pid"], "cite": "", "url": "", "start": start, "end": end})
    for row in load("edges_sample"):
        add("SAMPLED", qid(row["a"]), qid(row["b"]), {
            "pid": "P5707", "cite": "", "url": "",
            "track": row.get("w1Label", ""), "sampledTrack": row.get("w2Label", ""),
        })
    return list(best.values())


def largest_component(nodes: set[str], rels: list[dict]) -> set[str]:
    adj: dict[str, set[str]] = defaultdict(set)
    for r in rels:
        adj[r["a"]].add(r["b"])
        adj[r["b"]].add(r["a"])
    seen: set[str] = set()
    best: set[str] = set()
    for start in nodes:
        if start in seen or start not in adj:
            continue
        comp, stack = {start}, [start]
        while stack:
            for nxt in adj[stack.pop()]:
                if nxt not in comp:
                    comp.add(nxt)
                    stack.append(nxt)
        seen |= comp
        if len(comp) > len(best):
            best = comp
    return best


def build_genres(artists: dict[str, dict]) -> dict[str, dict]:
    counts = Counter(g for a in artists.values() for g in a["genres"])
    fallback = extra_labels()
    genres: dict[str, dict] = {}
    for row in load("genres"):
        key = qid(row["g"])
        label = row.get("gLabel", key)
        label = fallback.get(key, label) if label == key else label
        if counts[key] < MIN_GENRE_ARTISTS or label == key:
            continue
        genres[key] = {
            "qid": key,
            "name": label,
            "artists": counts[key],
            "parents": [p for p in row.get("parents", "").split("|") if p],
        }
    return genres


def embed(artists: dict[str, dict], genres: dict[str, dict]) -> dict[str, list[float]]:
    """A small "sounds-like" vector per artist: TF-IDF over genres, reduced by SVD.

    Genre parents are folded in so 'Detroit techno' and 'techno' share signal.
    This is a similarity signal only; it never stands in for a documented edge.
    """
    genre_ids = sorted(genres)
    index = {g: i for i, g in enumerate(genre_ids)}
    keys = [k for k, a in artists.items() if any(g in index for g in a["genres"])]
    matrix = np.zeros((len(keys), len(genre_ids)), dtype=np.float32)
    for row, key in enumerate(keys):
        for g in artists[key]["genres"]:
            if g in index:
                matrix[row, index[g]] = 1.0
                for parent in genres[g]["parents"]:
                    if parent in index:
                        matrix[row, index[parent]] = max(matrix[row, index[parent]], 0.5)
    df = (matrix > 0).sum(axis=0) + 1
    matrix *= np.log(len(keys) / df).astype(np.float32)
    u, s, _ = np.linalg.svd(matrix, full_matrices=False)
    reduced = u[:, :EMBED_DIM] * s[:EMBED_DIM]
    norms = np.linalg.norm(reduced, axis=1, keepdims=True)
    reduced = reduced / np.where(norms == 0, 1, norms)
    return {k: [round(float(x), 4) for x in v] for k, v in zip(keys, reduced)}


def assemble() -> Graph:
    artists = build_artists()
    rels = build_rels(artists)
    keep = largest_component(set(artists), rels)
    artists = {k: v for k, v in artists.items() if k in keep}
    rels = [r for r in rels if r["a"] in keep and r["b"] in keep]
    degree = Counter()
    for r in rels:
        degree[r["a"]] += 1
        degree[r["b"]] += 1
    artists = {k: {**v, "degree": degree[k]} for k, v in artists.items()}
    genres = build_genres(artists)
    vectors = embed(artists, genres)
    artists = {k: {**v, "emb": vectors.get(k)} for k, v in artists.items()}
    return Graph(artists=artists, genres=genres, rels=rels)


SCHEMA = [
    "CREATE CONSTRAINT artist_qid IF NOT EXISTS FOR (a:Artist) REQUIRE a.qid IS UNIQUE",
    "CREATE CONSTRAINT genre_qid IF NOT EXISTS FOR (g:Genre) REQUIRE g.qid IS UNIQUE",
    "CREATE INDEX artist_name IF NOT EXISTS FOR (a:Artist) ON (a.name)",
]
VECTOR_INDEX = (
    "CREATE VECTOR INDEX artist_sound IF NOT EXISTS FOR (a:Artist) ON (a.sound) "
    "OPTIONS {indexConfig: {`vector.dimensions`: %d, `vector.similarity_function`: 'cosine'}}"
    % EMBED_DIM
)

# `sourced` marks a step that passes "No uncited claims": an influence or teacher
# statement with a reference, or a band membership or sample (a record in itself).
# It is precomputed so the rule is an equality, `r.sourced = true`, which Relate
# applies while it searches for shortest paths. The same rule written as
# `r.cite IS NOT NULL OR type(r) IN [...]` took 2-3 s on Bach to Daft Punk.
REL_PROPS = {
    "INFLUENCED_BY": "{pid: r.pid, cite: r.cite, url: r.url, sourced: r.cite IS NOT NULL, source: 'wikidata'}",
    "STUDENT_OF": "{pid: r.pid, cite: r.cite, url: r.url, sourced: r.cite IS NOT NULL, source: 'wikidata'}",
    "MEMBER_OF": "{pid: r.pid, start: r.start, end: r.end, sourced: true, source: 'wikidata'}",
    "SAMPLED": "{pid: r.pid, track: r.track, sampledTrack: r.sampledTrack, sourced: true, source: 'wikidata'}",
}


def chunks(items: list, size: int = BATCH):
    for i in range(0, len(items), size):
        yield items[i : i + size]


def write_store(graph: Graph) -> None:
    if STORE.exists():
        shutil.rmtree(STORE) if STORE.is_dir() else STORE.unlink()
    db = relate.connect(str(STORE))
    for stmt in SCHEMA:
        db.execute(stmt)

    artist_rows = [
        {k: v for k, v in a.items() if k not in ("genres", "emb")} | {"emb": a["emb"]}
        for a in graph.artists.values()
    ]
    for rows in chunks(artist_rows):
        db.execute(
            "UNWIND $rows AS r CREATE (a:Artist) SET a = r {.*, emb: null} "
            "WITH a, r WHERE r.emb IS NOT NULL "
            "SET a.sound = vector(r.emb, %d, FLOAT32)" % EMBED_DIM,
            {"rows": rows},
        )
    for rows in chunks(list(graph.genres.values())):
        db.execute(
            "UNWIND $rows AS r CREATE (:Genre {qid: r.qid, name: r.name, artists: r.artists})",
            {"rows": rows},
        )
    sub = [{"a": g["qid"], "b": p} for g in graph.genres.values() for p in g["parents"] if p in graph.genres]
    for rows in chunks(sub):
        db.execute(
            "UNWIND $rows AS r MATCH (a:Genre {qid: r.a}), (b:Genre {qid: r.b}) "
            "CREATE (a)-[:SUBGENRE_OF {pid: 'P279', source: 'wikidata'}]->(b)",
            {"rows": rows},
        )
    plays = [
        {"a": a["qid"], "g": g}
        for a in graph.artists.values() for g in a["genres"] if g in graph.genres
    ]
    for rows in chunks(plays, 5000):
        db.execute(
            "UNWIND $rows AS r MATCH (a:Artist {qid: r.a}), (g:Genre {qid: r.g}) "
            "CREATE (a)-[:PLAYS {pid: 'P136', source: 'wikidata'}]->(g)",
            {"rows": rows},
        )
    by_type: dict[str, list[dict]] = defaultdict(list)
    for r in graph.rels:
        by_type[r["type"]].append(r)
    for rel_type, rels in by_type.items():
        for rows in chunks(rels, 5000):
            db.execute(
                f"UNWIND $rows AS r MATCH (a:Artist {{qid: r.a}}), (b:Artist {{qid: r.b}}) "
                f"CREATE (a)-[:{rel_type} {REL_PROPS[rel_type]}]->(b)",
                {"rows": rows},
            )
    db.execute(VECTOR_INDEX)
    summary = list(db.execute(
        "MATCH ()-[r]->() RETURN type(r) AS type, count(*) AS n ORDER BY n DESC"
    ))
    nodes = list(db.execute("MATCH (n) RETURN labels(n)[0] AS label, count(*) AS n"))
    print("nodes:", {r["label"]: r["n"] for r in nodes})
    print("rels: ", {r["type"]: r["n"] for r in summary})
    db.close() if hasattr(db, "close") else None


EXPORT_ARTISTS = (
    "MATCH (a:Artist) RETURN a.qid AS q, a.name AS n, a.kind AS k, a.desc AS d, "
    "a.born AS b, a.died AS x, a.country AS c, a.image AS i, a.sitelinks AS s, "
    "a.work AS w, a.degree AS g, a.sound AS v ORDER BY a.sitelinks DESC"
)
EXPORT_GENRES = "MATCH (g:Genre) RETURN g.qid AS q, g.name AS n, g.artists AS a"
EXPORT_RELS = (
    "MATCH (a)-[r]->(b) RETURN type(r) AS t, a.qid AS a, b.qid AS b, "
    "r.cite AS c, r.url AS u, r.start AS s, r.end AS e, r.track AS k, r.sampledTrack AS m"
)


def compact(row: dict) -> dict:
    """Drop empty fields so the browser bundle stays small."""
    return {k: v for k, v in row.items() if v not in (None, "", [])}


def export_web() -> None:
    db = relate.connect(str(STORE))
    artists = []
    for row in db.execute(EXPORT_ARTISTS):
        vec = row.get("v")
        if vec is not None:
            row["v"] = [round(float(x), 3) for x in vec.values]
        artists.append(compact(row))
    genres = [compact(r) for r in db.execute(EXPORT_GENRES)]
    rels = [compact(r) for r in db.execute(EXPORT_RELS)]
    WEB_GRAPH.parent.mkdir(parents=True, exist_ok=True)
    WEB_GRAPH.write_text(json.dumps(
        {"artists": artists, "genres": genres, "rels": rels, "dim": EMBED_DIM},
        ensure_ascii=False, separators=(",", ":"),
    ))
    size_mb = WEB_GRAPH.stat().st_size / 1e6
    print(f"exported {len(artists)} artists, {len(rels)} rels -> {WEB_GRAPH} ({size_mb:.1f} MB)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export", action="store_true", help="also write web/public/graph.json")
    parser.add_argument("--export-only", action="store_true", help="only re-export from segue.rl")
    args = parser.parse_args()
    if not args.export_only:
        graph = assemble()
        print(f"assembled {len(graph.artists)} artists, {len(graph.genres)} genres, {len(graph.rels)} rels")
        write_store(graph)
    if args.export or args.export_only:
        export_web()


if __name__ == "__main__":
    main()

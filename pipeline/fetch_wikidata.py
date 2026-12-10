"""Fetch documented music relationships from Wikidata into data/raw/*.json.

Every edge keeps the statement it came from (property id) and the reference
the statement cites ("stated in"), so the graph can show its receipts.

Run: uv run python pipeline/fetch_wikidata.py
"""

from __future__ import annotations

import json
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import certifi

ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = "segue-build/0.1 (music lineage graph; hackathon research)"
RAW_DIR = Path(__file__).resolve().parent.parent / "data" / "raw"
BATCH_SIZE = 300
PARALLEL_QUERIES = 5  # Wikidata allows a handful of concurrent queries per client
MAX_RETRIES = 5
SSL_CONTEXT = ssl.create_default_context(cafile=certifi.where())

# Occupations that make a person a "musical" entity.
MUSIC_OCCUPATIONS = [
    "Q639669",  # musician
    "Q177220",  # singer
    "Q36834",  # composer
    "Q753110",  # songwriter
    "Q855091",  # guitarist
    "Q130857",  # disc jockey
    "Q183945",  # record producer
    "Q486748",  # pianist
    "Q2252262",  # rapper
    "Q386854",  # drummer
    "Q584301",  # bass guitarist
    "Q158852",  # conductor
    "Q765778",  # organist
    "Q1259917",  # violinist (approx)
    "Q1415090",  # film score composer
    "Q488205",  # singer-songwriter
    "Q12800682",  # saxophonist
    "Q1075651",  # keyboardist
    "Q5371902",  # electronic musician
    "Q2643890",  # vocalist
    "Q806349",  # bandleader
    "Q1198887",  # music director
    "Q16010345",  # performer
]
MUSIC_OCC_VALUES = " ".join(f"wd:{q}" for q in MUSIC_OCCUPATIONS)

# Entities whose P31 makes them a band / ensemble.
GROUP_CLASSES = [
    "Q215380",  # musical group
    "Q5741069",  # rock band
    "Q2088357",  # musical ensemble
    "Q9212979",  # musical duo
    "Q281643",  # musical trio
    "Q641066",  # girl group
    "Q216337",  # boy band
    "Q56816954",  # heavy metal band
    "Q7623982",  # hip hop group (approx)
    "Q3313055",  # music project
    "Q1190554",  # occurrence-type ensembles (approx, filtered later)
]
GROUP_VALUES = " ".join(f"wd:{q}" for q in GROUP_CLASSES)


def _statement_edge(pid: str, source_clause: str) -> str:
    """a -[pid]-> b where a matches source_clause; keep the cited source."""
    return f"""
SELECT DISTINCT ?a ?b ?statedIn ?refUrl WHERE {{
  {source_clause}
  ?a p:{pid} ?st . ?st ps:{pid} ?b .
  OPTIONAL {{ ?st prov:wasDerivedFrom ?ref .
             OPTIONAL {{ ?ref pr:P248 ?statedIn . }}
             OPTIONAL {{ ?ref pr:P854 ?refUrl . }} }}
}}"""


PERSON_SOURCE = f"?a wdt:P106 ?occA . VALUES ?occA {{ {MUSIC_OCC_VALUES} }}"
GROUP_SOURCE = f"?a wdt:P31 ?clsA . VALUES ?clsA {{ {GROUP_VALUES} }}"

EDGE_QUERIES: dict[str, str] = {
    "influence_person": _statement_edge("P737", PERSON_SOURCE),
    "influence_group": _statement_edge("P737", GROUP_SOURCE),
    "student": f"""
SELECT DISTINCT ?a ?b WHERE {{
  ?a wdt:P1066 ?b .
  ?b wdt:P106 ?occB . VALUES ?occB {{ {MUSIC_OCC_VALUES} }}
  ?a wdt:P106 ?occA . VALUES ?occA {{ {MUSIC_OCC_VALUES} }}
}}""",
    # person a MEMBER_OF band b  (from the person side)
    "member": f"""
SELECT DISTINCT ?a ?b ?start ?end WHERE {{
  ?b wdt:P31 ?cls . VALUES ?cls {{ {GROUP_VALUES} }}
  ?a p:P463 ?st . ?st ps:P463 ?b .
  ?a wdt:P31 wd:Q5 .
  OPTIONAL {{ ?st pq:P580 ?start . }}
  OPTIONAL {{ ?st pq:P582 ?end . }}
}}""",
    # band b HAS_PART person a  (from the band side; same edge, other direction)
    "haspart": f"""
SELECT DISTINCT ?a ?b ?start ?end WHERE {{
  ?b wdt:P31 ?cls . VALUES ?cls {{ {GROUP_VALUES} }}
  ?b p:P527 ?st . ?st ps:P527 ?a .
  ?a wdt:P31 wd:Q5 .
  OPTIONAL {{ ?st pq:P580 ?start . }}
  OPTIONAL {{ ?st pq:P582 ?end . }}
}}""",
    # track w1 (by a) SAMPLES track w2 (by b)
    "sample": """
SELECT DISTINCT ?a ?b ?w1 ?w1Label ?w2 ?w2Label WHERE {
  ?w1 wdt:P5707 ?w2 .
  ?w1 wdt:P175 ?a .
  ?w2 wdt:P175 ?b .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
}""",
}

SITELINKS_QUERY = """
SELECT ?e ?sitelinks WHERE { VALUES ?e { %s } ?e wikibase:sitelinks ?sitelinks . }
"""
SITELINKS_BATCH = 2000
# Entities below this many Wikipedia-language sitelinks are dropped before the
# detail pass: they are rarely a meaningful hop in a listener's path.
MIN_SITELINKS = 6

NODE_QUERY = """
SELECT ?e ?eLabel ?eDescription ?isHuman ?born ?formed ?died ?countryLabel
       ?image ?sitelinks
       (GROUP_CONCAT(DISTINCT STRAFTER(STR(?genre), "entity/"); separator="|") AS ?genres)
       (GROUP_CONCAT(DISTINCT STRAFTER(STR(?occ), "entity/"); separator="|") AS ?occs)
       (GROUP_CONCAT(DISTINCT STRAFTER(STR(?cls), "entity/"); separator="|") AS ?classes)
       (SAMPLE(?workLabel) AS ?notableWork)
WHERE {
  VALUES ?e { %s }
  OPTIONAL { ?e wdt:P31 ?cls . }
  BIND(EXISTS { ?e wdt:P31 wd:Q5 } AS ?isHuman)
  OPTIONAL { ?e wdt:P569 ?born . }
  OPTIONAL { ?e wdt:P571 ?formed . }
  OPTIONAL { ?e wdt:P570 ?died . }
  OPTIONAL { ?e wdt:P27|wdt:P495 ?country . }
  OPTIONAL { ?e wdt:P18 ?image . }
  OPTIONAL { ?e wikibase:sitelinks ?sitelinks . }
  OPTIONAL { ?e wdt:P136 ?genre . }
  OPTIONAL { ?e wdt:P106 ?occ . }
  OPTIONAL { ?e wdt:P800 ?work . ?work rdfs:label ?workLabel FILTER(lang(?workLabel) = "en") }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
}
GROUP BY ?e ?eLabel ?eDescription ?isHuman ?born ?formed ?died ?countryLabel ?image ?sitelinks
"""

GENRE_QUERY = """
SELECT ?g ?gLabel
       (GROUP_CONCAT(DISTINCT STRAFTER(STR(?parent), "entity/"); separator="|") AS ?parents)
       (GROUP_CONCAT(DISTINCT STRAFTER(STR(?infl), "entity/"); separator="|") AS ?influences)
WHERE {
  VALUES ?g { %s }
  OPTIONAL { ?g wdt:P279 ?parent . }
  OPTIONAL { ?g wdt:P737 ?infl . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". }
}
GROUP BY ?g ?gLabel
"""


def run_sparql(query: str) -> list[dict]:
    """POST a SPARQL query; retry with backoff on throttling or timeouts."""
    body = urllib.parse.urlencode({"query": query, "format": "json"}).encode()
    for attempt in range(1, MAX_RETRIES + 1):
        req = urllib.request.Request(
            ENDPOINT,
            data=body,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "application/sparql-results+json",
                "Content-Type": "application/x-www-form-urlencoded",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=90, context=SSL_CONTEXT) as resp:
                payload = json.load(resp)
            return [
                {k: v["value"] for k, v in row.items()}
                for row in payload["results"]["bindings"]
            ]
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, json.JSONDecodeError) as err:
            wait = 5 * attempt
            print(f"  ! attempt {attempt} failed ({err}); retrying in {wait}s", file=sys.stderr)
            time.sleep(wait)
    raise RuntimeError("SPARQL query failed after retries")


def qid(uri: str) -> str:
    return uri.rsplit("/", 1)[-1]


def save(name: str, rows: list[dict]) -> None:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    path = RAW_DIR / f"{name}.json"
    path.write_text(json.dumps(rows, ensure_ascii=False, indent=0))
    print(f"  saved {len(rows):>7} rows -> {path.name}")


def batched(items: list[str], size: int):
    for i in range(0, len(items), size):
        yield items[i : i + size]


def fetch_edges() -> set[str]:
    entity_ids: set[str] = set()
    for name, query in EDGE_QUERIES.items():
        path = RAW_DIR / f"edges_{name}.json"
        if path.exists():
            rows = json.loads(path.read_text())
            print(f"edges: {name} (cached, {len(rows)} rows)")
        else:
            print(f"edges: {name}")
            try:
                rows = run_sparql(query)
            except RuntimeError as err:
                print(f"  ! skipping {name}: {err}", file=sys.stderr)
                continue
            save(f"edges_{name}", rows)
        for row in rows:
            entity_ids.add(qid(row["a"]))
            entity_ids.add(qid(row["b"]))
    return entity_ids


def fetch_sitelinks(entity_ids: set[str]) -> dict[str, int]:
    path = RAW_DIR / "sitelinks.json"
    if path.exists():
        return json.loads(path.read_text())
    counts: dict[str, int] = {}
    ids = sorted(entity_ids)
    print(f"sitelinks: {len(ids)} entities")
    for i, chunk in enumerate(batched(ids, SITELINKS_BATCH)):
        values = " ".join(f"wd:{q}" for q in chunk)
        for row in run_sparql(SITELINKS_QUERY % values):
            counts[qid(row["e"])] = int(row["sitelinks"])
        print(f"  batch {i}: {len(counts)} counted")
    path.write_text(json.dumps(counts))
    return counts


def _node_batch(index: int, chunk: list[str]) -> list[dict]:
    """One cached batch of node details (cached so a rerun resumes)."""
    cache = RAW_DIR / "node_batches" / f"{index:04d}.json"
    if cache.exists():
        return json.loads(cache.read_text())
    values = " ".join(f"wd:{q}" for q in chunk)
    rows = run_sparql(NODE_QUERY % values)
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(rows, ensure_ascii=False))
    return rows


def fetch_nodes(entity_ids: set[str]) -> set[str]:
    counts = fetch_sitelinks(entity_ids)
    ids = sorted(q for q in entity_ids if counts.get(q, 0) >= MIN_SITELINKS)
    chunks = list(batched(ids, BATCH_SIZE))
    print(f"nodes: {len(ids)} entities in {len(chunks)} batches", flush=True)
    rows: list[dict] = []
    with ThreadPoolExecutor(max_workers=PARALLEL_QUERIES) as pool:
        futures = [pool.submit(_node_batch, i, c) for i, c in enumerate(chunks)]
        for done, future in enumerate(as_completed(futures), 1):
            rows.extend(future.result())
            if done % 5 == 0:
                print(f"  {done}/{len(chunks)} batches", flush=True)
    save("nodes", rows)
    genre_ids = {g for row in rows for g in row.get("genres", "").split("|") if g}
    return genre_ids


def fetch_genres(genre_ids: set[str]) -> None:
    rows: list[dict] = []
    ids = sorted(genre_ids)
    print(f"genres: {len(ids)}")
    for chunk in batched(ids, BATCH_SIZE):
        values = " ".join(f"wd:{q}" for q in chunk)
        rows.extend(run_sparql(GENRE_QUERY % values))
        time.sleep(0.5)
    save("genres", rows)


def main() -> None:
    only = set(sys.argv[1:])
    if not only or "edges" in only:
        entity_ids = fetch_edges()
    else:
        entity_ids = set()
        for path in RAW_DIR.glob("edges_*.json"):
            for row in json.loads(path.read_text()):
                entity_ids.add(qid(row["a"]))
                entity_ids.add(qid(row["b"]))
    if not only or "nodes" in only:
        genre_ids = fetch_nodes(entity_ids)
    else:
        genre_ids = _genre_ids_from_nodes()
    if not only or "genres" in only:
        fetch_genres(genre_ids)
    if not only or "sources" in only:
        fetch_sources()
    if not only or "labels" in only:
        fetch_missing_labels()


SOURCE_QUERY = """
SELECT ?s ?sLabel WHERE { VALUES ?s { %s } SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul". } }
"""


def fetch_sources() -> None:
    """Labels for the works statements cite ("stated in": AllMusic, Grove, ...)."""
    ids = sorted({
        qid(row["statedIn"])
        for path in RAW_DIR.glob("edges_*.json")
        for row in json.loads(path.read_text())
        if row.get("statedIn")
    })
    rows: list[dict] = []
    for chunk in batched(ids, BATCH_SIZE):
        rows.extend(run_sparql(SOURCE_QUERY % " ".join(f"wd:{q}" for q in chunk)))
    save("sources", rows)


LABEL_QUERY = """
SELECT ?e ?label (LANG(?label) AS ?lang) WHERE {
  VALUES ?e { %s }
  ?e rdfs:label ?label . FILTER(LANG(?label) IN ("en", "mul"))
}
"""


def fetch_missing_labels() -> None:
    """Some well-known entities keep their name only as a "mul" (default for all
    languages) label, which an English-only label service skips. Fill those in."""
    missing = sorted({
        qid(row[key])
        for name, key, label in (("nodes", "e", "eLabel"), ("genres", "g", "gLabel"))
        for row in json.loads((RAW_DIR / f"{name}.json").read_text())
        if row.get(label, "") == qid(row[key])
    })
    rows: list[dict] = []
    for chunk in batched(missing, BATCH_SIZE):
        rows.extend(run_sparql(LABEL_QUERY % " ".join(f"wd:{q}" for q in chunk)))
    save("labels", rows)


def _genre_ids_from_nodes() -> set[str]:
    path = RAW_DIR / "nodes.json"
    if not path.exists():
        return set()
    return {g for row in json.loads(path.read_text()) for g in row.get("genres", "").split("|") if g}


if __name__ == "__main__":
    main()

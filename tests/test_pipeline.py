"""Unit tests for the pipeline helpers, plus an end-to-end check that the
thread query runs on a tiny Relate graph and returns cited steps."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest
import relate

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "pipeline"))

import build_graph as bg  # noqa: E402
import segue  # noqa: E402


def test_year_parses_wikidata_dates_and_bc() -> None:
    assert bg.year("1685-03-31T00:00:00Z") == 1685
    assert bg.year("-0500-01-01T00:00:00Z") == -500
    assert bg.year("") is None
    assert bg.year("t123") is None


def test_largest_component_keeps_biggest_island() -> None:
    rels = [{"a": "1", "b": "2"}, {"a": "2", "b": "3"}, {"a": "8", "b": "9"}]
    assert bg.largest_component({"1", "2", "3", "8", "9", "7"}, rels) == {"1", "2", "3"}


def test_cited_maps_source_label_and_url() -> None:
    row = {"statedIn": "http://www.wikidata.org/entity/Q193606", "refUrl": "https://x.test"}
    assert bg.cited(row, {"Q193606": "AllMusic"}) == {"cite": "AllMusic", "url": "https://x.test"}
    assert bg.cited({}, {}) == {"cite": "", "url": ""}
    url_only = {"refUrl": "https://www.allmusic.com/artist/kraftwerk"}
    assert bg.cited(url_only, {})["cite"] == "allmusic.com"


def test_a_bare_id_or_wikipedia_is_not_a_source() -> None:
    unlabelled = {"statedIn": "http://www.wikidata.org/entity/Q1128537"}
    assert bg.cited(unlabelled, {"Q1128537": "Q1128537"}) == {"cite": "", "url": ""}
    imported = {"statedIn": "http://www.wikidata.org/entity/Q328"}
    assert bg.cited(imported, {"Q328": "English Wikipedia"}) == {"cite": "", "url": ""}
    assert bg.cited({"refUrl": "https://en.wikipedia.org/wiki/Bach"}, {}) == {"cite": "", "url": ""}


def test_names_resolve_without_accents_case_or_the() -> None:
    assert segue.fold("The Beatles") == segue.fold("beatles") == "beatles"
    assert segue.fold("Beyoncé") == "beyonce"


def test_compact_drops_empty_fields() -> None:
    assert bg.compact({"a": 1, "b": "", "c": None, "d": [], "e": 0}) == {"a": 1, "e": 0}


def test_thread_query_adds_rules_only_when_asked() -> None:
    plain = segue.thread_query(1, scenic=False, cited=False)
    assert "WHERE" not in plain.split("MATCH p")[1].split("RETURN")[0]
    strict = segue.thread_query(3, scenic=True, cited=True)
    assert "SHORTEST 3" in strict
    assert "$maxDegree" in strict and "r.sourced = true" in strict


def test_describe_reads_in_thread_order() -> None:
    names = {"Q1": "Afrika Bambaataa", "Q2": "Kraftwerk"}
    hop = {"type": "INFLUENCED_BY", "from": "Q1", "to": "Q2"}
    assert segue.describe(hop, names) == "Kraftwerk influenced Afrika Bambaataa"


@pytest.fixture()
def tiny_db() -> relate.Connection:
    db = relate.connect(":memory:")
    db.execute(
        """
        CREATE (bach:Artist {qid: 'Q1', name: 'Bach', degree: 1}),
               (kw:Artist {qid: 'Q2', name: 'Kraftwerk', degree: 3}),
               (dp:Artist {qid: 'Q3', name: 'Daft Punk', degree: 1}),
               (hub:Artist {qid: 'Q4', name: 'Hub', degree: 500}),
               (kw)-[:INFLUENCED_BY {cite: 'AllMusic', sourced: true}]->(bach),
               (dp)-[:INFLUENCED_BY {cite: 'AllMusic', sourced: true}]->(kw),
               (dp)-[:INFLUENCED_BY {sourced: false}]->(hub), (hub)-[:INFLUENCED_BY {sourced: false}]->(bach)
        """
    )
    return db


def test_thread_query_finds_shortest_routes(tiny_db: relate.Connection) -> None:
    rows = list(tiny_db.execute(segue.thread_query(2, False, False), {"from": "Q1", "to": "Q3"}))
    assert len(rows) == 2
    assert all(len(r["rels"]) == 2 for r in rows)


def test_scenic_and_cited_rules_avoid_the_hub(tiny_db: relate.Connection) -> None:
    params = {"from": "Q1", "to": "Q3", "maxDegree": 25}
    rows = list(tiny_db.execute(segue.thread_query(2, True, True), params))
    assert len(rows) == 1
    assert [n["name"] for n in rows[0]["nodes"]] == ["Bach", "Kraftwerk", "Daft Punk"]
    assert all(r["cite"] == "AllMusic" for r in rows[0]["rels"])


def test_lineage_only_walks_forward_in_time(tiny_db: relate.Connection) -> None:
    forward = list(tiny_db.execute(segue.thread_query(1, False, False, lineage=True), {"from": "Q1", "to": "Q3"}))
    assert len(forward) == 1
    backward = list(tiny_db.execute(segue.thread_query(1, False, False, lineage=True), {"from": "Q3", "to": "Q1"}))
    assert backward == []


def test_a_list_of_another_teachers_students_is_not_a_source() -> None:
    assert bg.wrong_list("list of students of Frédéric Chopin", "Nadia Boulanger")
    assert not bg.wrong_list("list of students of Frédéric Chopin", "Frédéric Chopin")
    assert not bg.wrong_list("Grove Music Online", "Nadia Boulanger")

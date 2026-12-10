"""The committed store answers a fixed question set, through the same tool an agent calls.

Runs against segue.rl itself, so a rebuilt store that drifts from these answers fails CI.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))

import mcp_server  # noqa: E402  (opens segue.rl read-only)

QUESTIONS = json.loads((ROOT / "tests" / "expected" / "questions.json").read_text())


@pytest.mark.parametrize("case", QUESTIONS, ids=[q["kind"] for q in QUESTIONS])
def test_question(case: dict) -> None:
    answer = mcp_server.thread(**case["call"])
    expect = case["expect"]
    assert answer["found"] is expect["found"], answer
    if not expect["found"]:
        assert "No documented thread" in answer["answer"]
        return
    route = answer["routes"][0]
    if "steps" in expect:
        assert route["steps"] == expect["steps"]
    if "artists" in expect:
        assert route["artists"] == expect["artists"]
    if "genre" in expect:
        assert route["ends_at_genre"]["says"] == expect["genre"]
    if "uncited" in expect:
        assert route["evidence"]["uncited"] == expect["uncited"]
    if "first" in expect:
        assert (route["artists"][0], route["artists"][-1]) == (expect["first"], expect["last"])
    if "first_hop_source" in expect:
        assert route["hops"][0]["source"] == expect["first_hop_source"]
    for hop in route["hops"]:
        assert hop["from"]["qid"].startswith("Q") and hop["to"]["qid"].startswith("Q")


def test_store_refuses_writes() -> None:
    result = mcp_server.cypher("CREATE (:Artist {name: 'Nobody'})")
    assert "error" in result and "read-only" in result["error"]


def test_a_thread_needs_two_different_artists() -> None:
    answer = mcp_server.thread("Nirvana", "nirvana")
    assert answer["found"] is False and "two different" in answer["error"]


def test_an_unknown_name_gets_suggestions() -> None:
    answer = mcp_server.thread("J.S. Bach", "Daft Punk")
    assert answer["found"] is False and "Johann Sebastian Bach" in answer["error"]


def test_no_source_is_a_bare_id_or_wikipedia() -> None:
    bad = mcp_server.cypher(
        "MATCH ()-[r]->() WHERE r.cite =~ 'Q[0-9]+' OR toLower(r.cite) CONTAINS 'wikipedia' RETURN count(r) AS n"
    )
    assert bad["rows"] == [{"n": 0}]


def test_no_membership_ends_before_it_starts() -> None:
    bad = mcp_server.cypher("MATCH ()-[r:MEMBER_OF]->() WHERE r.end < r.start RETURN count(r) AS n")
    assert bad["rows"] == [{"n": 0}]

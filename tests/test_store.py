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
    if "first_hop_source" in expect:
        assert route["hops"][0]["source"] == expect["first_hop_source"]
    for hop in route["hops"]:
        assert hop["from"]["qid"].startswith("Q") and hop["to"]["qid"].startswith("Q")


def test_store_refuses_writes() -> None:
    result = mcp_server.cypher("CREATE (:Artist {name: 'Nobody'})")
    assert "error" in result and "read-only" in result["error"]

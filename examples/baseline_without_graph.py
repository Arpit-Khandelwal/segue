"""The thread question without a graph database: a baseline for the README.

Loads the same data the browser uses (web/public/graph.json) into Python dicts
and finds ONE shortest route with a hand-written breadth-first search, applying
the same per-hop rules Segue's Cypher applies inside its path pattern.
Then it times Relate's SHORTEST 3 on segue.rl for the same pair and rules.
Both report the median of 7 runs.

    uv run python examples/baseline_without_graph.py
"""

from __future__ import annotations

import json
import statistics
import sys
import time
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
THREAD_TYPES = {"INFLUENCED_BY", "MEMBER_OF", "STUDENT_OF", "SAMPLED"}
RUNS = 7  # report the median of this many runs
FORWARD_TYPES = {"INFLUENCED_BY", "STUDENT_OF", "SAMPLED"}
CASES = [  # (label, from, to, rules)
    ("any documented step", "Q1339", "Q185828", {}),
    ("cited sources only", "Q1339", "Q185828", {"cited": True}),
    ("line of descent only", "Q254", "Q42455", {"lineage": True}),
]


# --- the hand-written version ------------------------------------------------
def load_graph() -> tuple[dict, dict, dict]:
    data = json.loads((ROOT / "web/public/graph.json").read_text())
    born = {a["q"]: a.get("b") for a in data["artists"]}
    degree = {a["q"]: a.get("g", 0) for a in data["artists"]}
    adj: dict[str, list[tuple[str, str, bool, bool]]] = {}
    for r in data["rels"]:
        if r["t"] not in THREAD_TYPES:
            continue
        sourced = r["t"] in ("MEMBER_OF", "SAMPLED") or bool(r.get("c"))
        # Stored as (a)-[:INFLUENCED_BY]->(b): a was shaped by b, so b -> a runs forward in time.
        adj.setdefault(r["a"], []).append((r["b"], r["t"], sourced, False))
        adj.setdefault(r["b"], []).append((r["a"], r["t"], sourced, True))
    return adj, born, degree


def bfs(adj: dict, born: dict, degree: dict, src: str, dst: str, rules: dict, max_hops: int = 12) -> list[str] | None:
    """One shortest route. Every rule has to be re-implemented here by hand."""
    prev = {src: None}
    queue = deque([(src, 0)])
    while queue:
        node, depth = queue.popleft()
        if node == dst:
            path = []
            while node is not None:
                path.append(node)
                node = prev[node]
            return path[::-1]
        if depth == max_hops:
            continue
        for nxt, rtype, sourced, forward in adj.get(node, []):
            if nxt in prev:
                continue
            if rules.get("cited") and not sourced:
                continue
            if rules.get("lineage") and not (forward and rtype in FORWARD_TYPES):
                continue
            if rules.get("scenic") and nxt != dst and degree.get(nxt, 0) > 25:
                continue
            if "before" in rules and nxt != dst and not (born.get(nxt) or 9999) < rules["before"]:
                continue
            prev[nxt] = node
            queue.append((nxt, depth + 1))
    return None


# --- the Relate version ----------------------------------------------------------
def relate_times() -> dict[str, tuple[float, list[int]]]:
    sys.path.insert(0, str(ROOT / "pipeline"))
    import relate
    import segue

    db = relate.connect(str(ROOT / "segue.rl"), read_only=True)
    out = {}
    for label, src, dst, rules in CASES:
        query = segue.thread_query(3, False, rules.get("cited", False), lineage=rules.get("lineage", False))
        runs = []
        for _ in range(RUNS):
            t = time.perf_counter()
            rows = list(db.execute(query, {"from": src, "to": dst}))
            runs.append((time.perf_counter() - t) * 1000)
        out[label] = (statistics.median(runs), [len(r["rels"]) for r in rows])
    return out


def main() -> None:
    t = time.perf_counter()
    adj, born, degree = load_graph()
    print(f"hand-written: loaded graph.json into dicts in {(time.perf_counter() - t) * 1000:.0f} ms")
    relate_ms = relate_times()
    for label, src, dst, rules in CASES:
        runs = []
        for _ in range(RUNS):
            t = time.perf_counter()
            path = bfs(adj, born, degree, src, dst, rules)
            runs.append((time.perf_counter() - t) * 1000)
        ms = statistics.median(runs)
        steps = len(path) - 1 if path else None
        r_ms, r_steps = relate_ms[label]
        print(f"{label:22s} BFS: 1 route, {steps} steps, {ms:.1f} ms | Relate SHORTEST 3: routes of {r_steps} steps, {r_ms:.1f} ms")


if __name__ == "__main__":
    main()

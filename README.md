# Segue

Pick any two musicians and Segue finds the chain of documented relationships between them: who influenced whom, who taught whom, who played in which band, who sampled whom. Every step shows its source.

**Try it with nothing to install: https://segue.arpitkhandelwal.com** (mirror: https://arpit-khandelwal.github.io/segue/)

Relate, compiled to WebAssembly, runs the whole graph inside your browser tab. The same graph also ships in this repo as one file, [`segue.rl`](segue.rl), which you can open with the Relate CLI, Python, or an AI agent over MCP.

<!-- demo-gif -->

## Use case

"Is there a path from Bach to techno?" Music history is a family tree that nobody has drawn as one graph. Influence lives in critics' reference books, band line-ups live in discographies, teacher lineages live in music dictionaries, and samples live in liner notes. Wikidata holds all four as statements, many with a citation attached, but you can only read them one page at a time.

Segue joins them into a single graph and answers the question a listener, DJ, radio host or music teacher actually asks: **how is this artist connected to that one, and how do we know?**

- A **radio host or DJ** planning a segue gets a running order where each transition has a story, and can copy it as a set list with sources ("Johann Sebastian Bach influenced The Beatles. Source: Paul McCartney: Many Years from Now").
- A **music teacher** can show students a chain from Chopin to Aphex Twin in which every link can be checked.
- A **curious listener** sees who shaped an artist, generation by generation, and whom they shaped in turn.

Two rules keep it honest:

1. **A step is a documented relationship, never a guess.** Similar genres are offered separately as "sounds like" and never count as a step.
2. **Every step carries its receipt.** Influence and teacher steps show the reference the Wikidata statement cites (AllMusic, Grove Music Online, and others) or say plainly that no reference was given. A "Cited sources only" switch drops any step without one.

### Which relationships matter

| Relationship | Pattern | Wikidata | On the edge |
| --- | --- | --- | --- |
| Influence | `(:Artist)-[:INFLUENCED_BY]->(:Artist)` | P737 | `cite`, `url` |
| Teacher and student | `(:Artist)-[:STUDENT_OF]->(:Artist)` | P1066 | `cite`, `url` |
| Band membership | `(:Artist)-[:MEMBER_OF]->(:Artist)` | P463, P527 | `start`, `end` years |
| Samples | `(:Artist)-[:SAMPLED]->(:Artist)` | P5707 | `track`, `sampledTrack` |
| Genre | `(:Artist)-[:PLAYS]->(:Genre)`, `(:Genre)-[:SUBGENRE_OF]->(:Genre)` | P136, P279 | |

## How it uses Relate

- **Mode: single file** (`segue.rl`). The browser app loads an in-memory copy exported from that file.
- **Why this mode:** the graph is a finished dataset that people should be able to pass around. A single `.rl` file is one artifact a judge, teacher or agent can download, query with the CLI or Python, and delete afterwards. In memory, it would vanish when the app stops. As a directory, it would be harder to hand to someone. The browser needs no persistence: it rebuilds the same graph in a few seconds from `graph.json`, which [`build_graph.py`](pipeline/build_graph.py) exports *from* `segue.rl`. So the CLI, Python and the browser all read the same graph.
- **What the graph models:** 10,625 `:Artist` nodes (8,457 people and 2,168 bands) and 422 `:Genre` nodes. They're joined by 4,009 influence, 5,184 teacher, 6,098 band-membership and 99 sample relationships, plus 17,135 genre links and 415 sub-genre links. 8,664 artists carry a 24-dimension `sound` vector with a vector index on it. Every artist keeps its Wikidata ID (`qid`), so any node can be traced back to its source.

What Relate does in each view:

| View | Relate feature | Query |
| --- | --- | --- |
| Find a thread | `SHORTEST k` path selector over a **quantified path pattern** with an inline `WHERE` on every hop, so "Scenic route" (skip hub artists with more than 25 links) and "Cited sources only" apply to each step, not after the fact. "Line of descent only" flips the step pattern to a directed `(x)<-[:INFLUENCED_BY\|STUDENT_OF\|SAMPLED]-(y)`, so every step runs forward in time | [`threadQuery`](web/src/queries.ts) |
| Who shaped them / whom they shaped | Variable-length directed patterns `-[:INFLUENCED_BY\|STUDENT_OF]->{1,3}`, grouped by generation | [`ROOTS_QUERY`](web/src/queries.ts) |
| Sounds like | `CREATE VECTOR INDEX` plus the `SEARCH` clause over a 24-dimension genre embedding, then a `SHORTEST 1` check: is the similar artist also *documented* as connected within 4 steps? | [`SOUNDS_LIKE_QUERY`](web/src/queries.ts) |
| Cypher console | Any Cypher you type, run by Relate in a Web Worker in the tab | [`console.ts`](web/src/ui/console.ts) |
| Terminal | The Python package (`relate-db`), in-process, against `segue.rl` | [`segue.py`](pipeline/segue.py) |

The app shows the exact Cypher behind every answer, with Relate's timing, in the dark panel beside the results.

## Setup and run

### 1. In the browser (no install)

Open **https://segue.arpitkhandelwal.com**, wait a few seconds while Relate loads the graph, and pick two artists. Or click one of the example pairs.

### 2. On your machine

Prerequisites: [uv](https://docs.astral.sh/uv/) and Node 18+.

```bash
git clone https://github.com/Arpit-Khandelwal/segue && cd segue
uv sync                                   # installs relate-db (Relate's Python package)

# First result: the documented thread from Bach to Daft Punk
uv run python pipeline/segue.py thread "Johann Sebastian Bach" "Daft Punk"

# Bach to Daft Punk as a line of descent: every step runs forward in time
uv run python pipeline/segue.py thread "Johann Sebastian Bach" "Daft Punk" --lineage --routes 2

# Three alternative routes that avoid hub artists such as the Beatles
uv run python pipeline/segue.py thread "Ravi Shankar" "Radiohead" --routes 3 --scenic

# Who shaped Nirvana, generation by generation (each ancestor at its closest generation)
uv run python pipeline/segue.py roots "Nirvana"

# Any Cypher
uv run python pipeline/segue.py cypher "MATCH (a:Artist)-[:SAMPLED]->(b) RETURN a.name, b.name LIMIT 5"
```

Run the browser app locally:

```bash
cd web && npm install && npm run dev      # http://localhost:5173
```

### 3. With the Relate CLI

```bash
brew install relatedb/tap/relate          # or: curl -sSfL https://relatedb.ai/install.sh | bash
relate -d segue.rl "MATCH (a:Artist {name: 'Kraftwerk'})<-[:INFLUENCED_BY]-(heir) RETURN heir.name LIMIT 10"
relate query -d segue.rl                  # interactive shell
```

### 4. From an AI agent, over MCP

```bash
relate serve --database segue.rl --mcp 7475   # prints a token
```

Point Claude Code, Cursor or any MCP host at `http://127.0.0.1:7475` with that token. Then ask something like "Build me a six-song radio segue from Nina Simone to Kendrick Lamar where every transition cites a source." The agent can write the same `SHORTEST` query this app uses.

### Rebuild the graph from Wikidata (optional)

`data/raw/` holds the raw Wikidata results, so a rebuild works offline:

```bash
uv run python pipeline/build_graph.py --export   # data/raw -> segue.rl -> web/public/graph.json
uv run python pipeline/fetch_wikidata.py         # re-fetch data/raw from the Wikidata SPARQL endpoint (about 15 minutes)
uv run pytest -q                                 # tests, including the thread query on a small Relate graph
```

## Where the data lives

- **[`segue.rl`](segue.rl)**: the persistent Relate store. One file, committed to this repo.
- [`web/public/graph.json`](web/public/graph.json): the browser bundle, exported from `segue.rl`.
- [`data/raw/`](data/raw): the raw Wikidata query results the graph is built from.

Data comes from [Wikidata](https://www.wikidata.org/) under CC0. An artist is included if they have a music occupation (or are a band), appear in at least six Wikipedia language editions, and belong to the graph's main connected component. Artist photos load from Wikimedia Commons.

## Limits, stated plainly

- Wikidata's coverage is uneven. Western classical, rock and hip-hop are well documented, while many scenes are thin. A missing thread means "not documented in Wikidata", not "not connected".
- Most influence statements have no reference attached. Segue shows those as uncited, and the "Cited sources only" switch filters them out.
- Sample data in Wikidata is sparse (a few hundred track-level statements).

## License

Code: MIT. Data: CC0, from Wikidata.

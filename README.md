# Segue

Pick any two musicians and Segue finds the chain of documented relationships between them: who influenced whom, who taught whom, who played in which band, who sampled whom. Every step shows its source.

**Try it with nothing to install: https://segue.arpitkhandelwal.com** (mirror: https://arpit-khandelwal.github.io/segue/)

Relate, compiled to WebAssembly, runs the whole graph inside your browser tab. The same graph also ships in this repo as one file, [`segue.rl`](segue.rl), which you can query from Python, the Relate CLI, or an AI agent through the [MCP server](#4-from-an-ai-agent-over-mcp) in this repo.

Segue builds the *Music Genealogy* idea from [relate-ideas](https://github.com/jexp/relate-ideas): "is there a path from Bach to techno? Yes, and the query proves it."

![Bach to Daft Punk in three documented steps, with the Cypher Relate ran beside them](docs/thread.png)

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

- **Mode: single file** (`segue.rl`). The Python CLI, the MCP server and CI open it directly, read-only. The browser app loads an in-memory copy exported from it.
- **Why this mode:** the graph is a finished dataset that people should be able to pass around. A single `.rl` file is one artifact a judge, teacher or agent can download, query with the CLI or Python, and delete afterwards. In memory, it would vanish when the app stops. As a directory, it would be harder to hand to someone. The browser needs no persistence: it rebuilds the same graph in a few seconds from `graph.json`, which [`build_graph.py`](pipeline/build_graph.py) exports *from* `segue.rl`. So the CLI, Python and the browser all read the same graph. (Relate's WASM build 1.6.0 opens `opfs://` stores; opening a `.rl` file from bytes landed after that release, so the browser rebuilds from `graph.json` instead.)
- **What the graph models:** 10,625 `:Artist` nodes (8,457 people and 2,168 bands) and 422 `:Genre` nodes. They're joined by 4,009 influence, 5,184 teacher, 6,098 band-membership and 99 sample relationships, plus 17,135 genre links and 415 sub-genre links. 8,664 artists carry a 24-dimension `sound` vector with a vector index on it. Every artist keeps its Wikidata ID (`qid`), so any node can be traced back to its source.

What Relate does in each view:

| View | Relate feature | Query |
| --- | --- | --- |
| Find a thread | `SHORTEST k` path selector over a **quantified path pattern** with an inline `WHERE` on every hop, so "Scenic route" (skip hub artists with more than 25 links) and "Cited sources only" apply to each step, not after the fact. "Cited sources only" is `r.sourced = true`, a flag the build precomputes (a cited influence or teacher statement, or a membership or sample). As an equality, Relate applies it while it searches: Bach to Daft Punk takes 4 ms natively, against 2.8 s for the same rule written as `r.cite IS NOT NULL OR type(r) IN [...]`, which timed out in the browser. "Only stops born or formed before" adds `y.born < $before` per hop. Every rule lives inside the pattern, so it is applied during the search; a `WHERE` after `SHORTEST k` would drop chosen routes and return fewer than k. "Line of descent only" flips the step pattern to a directed `(x)<-[:INFLUENCED_BY\|STUDENT_OF\|SAMPLED]-(y)`, so every step runs forward in time | [`threadQuery`](web/src/queries.ts) |
| Who shaped them / whom they shaped | Variable-length directed patterns `-[:INFLUENCED_BY\|STUDENT_OF]->{1,3}`, grouped by generation | [`ROOTS_QUERY`](web/src/queries.ts) |
| Sounds like | `CREATE VECTOR INDEX` plus the `SEARCH` clause over a 24-dimension genre embedding, then a `SHORTEST 1` check: is the similar artist also *documented* as connected within 4 steps? | [`SOUNDS_LIKE_QUERY`](web/src/queries.ts) |
| Cypher console | Any Cypher you type, run by Relate in a Web Worker under `execute(query, params, { readOnly: true })`, with an 8-second statement timeout and a Stop button that terminates the worker and starts a fresh one. "Edit this query" opens any answer's exact Cypher and parameters here | [`console.ts`](web/src/ui/console.ts) |
| Agent tools | The same queries over MCP, against `segue.rl` opened with `read_only=True` | [`mcp_server.py`](pipeline/mcp_server.py) |
| Terminal | The Python package (`relate-db`), in-process, against `segue.rl` | [`segue.py`](pipeline/segue.py) |

The app shows the exact Cypher behind every answer, with the engine's own `elapsed_ms`, in the dark panel beside the results. "Edit this query in the console" opens it there with its parameters.

In the browser, Segue follows the rules of Relate's own web integration ([relate-contrib](https://github.com/relatedb/relate-contrib)): the engine runs in a dedicated worker, the page renders while the graph loads, visitor-typed Cypher runs read-only with a statement timeout and a Stop control, and a stopped or crashed worker is replaced by a fresh one.

## Why a graph, and why Relate

Could plain code answer the same question? [`examples/baseline_without_graph.py`](examples/baseline_without_graph.py) loads the same data into Python dicts and finds a route with a hand-written breadth-first search, then times Relate on `segue.rl` for the same pairs (median of 7 runs, on a laptop):

| Question | Hand-written BFS | Relate `SHORTEST 3` |
| --- | --- | --- |
| Bach to Daft Punk, any documented step | 1 route, 3 steps, 0.5 ms | 3 routes (3, 4, 4 steps), 0.4 ms |
| Bach to Daft Punk, cited sources only | 1 route, 6 steps, 0.3 ms | 3 routes (6, 7, 7 steps), 0.7 ms |
| Mozart to Björk, line of descent only | 1 route, 6 steps, 0.6 ms | 1 route (6 steps), 0.3 ms |

Speed is not the difference: both answer in under a millisecond. What differs is where the rules live. The BFS is about 40 lines, returns a single route, and every rule (cited only, forward in time, the era limit, the hub filter) is an `if` inside the loop. Three alternative routes would need Yen's algorithm on top. In Relate each rule is one condition in the path pattern's `WHERE`, `SHORTEST 3` returns the alternatives, and the query is the same text in the browser, the Python CLI and the agent tools. Visitors can open it and change a rule in the console.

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

`segue.rl` is a standard Relate single-file store, so the [Relate CLI](https://relatedb.ai/) opens it as it is. Checked with Relate 1.6.0 (`brew install relatedb/tap/relate`):

```bash
relate --read-only -d segue.rl --markdown "MATCH (a:Artist {name: 'Johann Sebastian Bach'}), (b:Artist {name: 'Daft Punk'})
  MATCH p = SHORTEST 1 (a) ((x)-[r:INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED]-(y)){1,12} (b)
  RETURN [n IN nodes(p) | n.name] AS thread"
# ["Johann Sebastian Bach", "The Beatles", "Electric Light Orchestra", "Daft Punk"]

relate --read-only -d segue.rl "CREATE (:Artist {name: 'x'})"
# semantic error: WriteOnReadOnlyAccessDatabase: No write operations are allowed on this database. ...
```

Relate's own MCP server works on it too, read-only, with its generic `read_cypher` and `get_schema` tools. Use it next to, or instead of, the tool-shaped server below:

```bash
relate serve --database segue.rl --mcp stdio --read-only
```

### 4. From an AI agent, over MCP

[`pipeline/mcp_server.py`](pipeline/mcp_server.py) serves `segue.rl` to any MCP host over stdio, with Relate running in-process and the store opened read-only. The repo's [`.mcp.json`](.mcp.json) registers it, so Claude Code picks it up when started in this folder. For Claude Desktop or Cursor, add:

```json
{ "mcpServers": { "segue": { "command": "uv", "args": ["--directory", "/path/to/segue", "run", "python", "pipeline/mcp_server.py"] } } }
```

| Tool | What it answers |
| --- | --- |
| `thread(source, target, routes, scenic, cited_only, lineage, before_year)` | The shortest documented chain, with every hop's sentence, both Wikidata IDs and its source. Says so when there is none |
| `roots(name)` | Who shaped an artist, by generation |
| `sounds_like(name)` | Exact vector search over the genre embedding, plus whether a documented thread exists within 4 steps |
| `find_artist(name)` | Name lookup when a label doesn't match |
| `cypher(query, params)` | Any read-only Cypher. Writes are refused by Relate |

Then ask: *"Build me a radio segue from Johann Sebastian Bach to Daft Punk where every transition cites its source."* [`examples/mcp_client.py`](examples/mcp_client.py) makes the same calls an agent would, over stdio. Its real output is in [`examples/mcp_client_output.txt`](examples/mcp_client_output.txt):

```text
>>> thread({"source": "Johann Sebastian Bach", "target": "Daft Punk", "cited_only": true})
6 steps: Johann Sebastian Bach > The Beatles > George Harrison > Traveling Wilburys > Jeff Lynne > Electric Light Orchestra > Daft Punk
  - Johann Sebastian Bach influenced The Beatles  [Paul McCartney: Many Years from Now]  (Q1299 -> Q1339)
  - George Harrison played in The Beatles (1958-1970)  [Wikidata statement, no reference given]  (Q2643 -> Q1299)
  ...
  - Daft Punk sampled Electric Light Orchestra: 'Face to Face' uses 'Evil Woman'  [Wikidata statement, no reference given]  (Q185828 -> Q218255)

>>> thread({"source": "Daft Punk", "target": "Johann Sebastian Bach", "lineage": true})
{"found": false, "answer": "No documented thread from Daft Punk to Johann Sebastian Bach within 12 steps under these rules."}

>>> cypher({"query": "CREATE (:Artist {name: 'Nobody'})"})
{"error": "semantic error: WriteOnReadOnlyAccessDatabase: No write operations are allowed on this database. ..."}
```

An agent gets receipts it can quote, and a plain "no" when the graph has no answer, instead of a plausible guess.

### Rebuild the graph from Wikidata (optional)

`data/raw/` holds the raw Wikidata results, so a rebuild works offline:

```bash
uv run python pipeline/build_graph.py --export   # data/raw -> segue.rl -> web/public/graph.json
uv run python pipeline/fetch_wikidata.py         # re-fetch data/raw from the Wikidata SPARQL endpoint (about 15 minutes)
uv run pytest -q                                 # unit tests, plus the question set below against segue.rl
```

## How the data got in

```mermaid
flowchart LR
  W[Wikidata SPARQL] -->|"P737 P1066 P463 P527 P5707<br/>+ references"| R[data/raw/*.json]
  R -->|"filter: music occupation or band,<br/>6+ Wikipedia editions,<br/>main connected component"| B[build_graph.py]
  B -->|"constraints first,<br/>batched UNWIND, vector index"| S[(segue.rl)]
  S -->|export| G[web/public/graph.json]
  S --> P[segue.py CLI]
  S --> M[mcp_server.py]
  G --> X[Relate WASM in the browser]
```

| Stage | Count |
| --- | --- |
| Relationship statements fetched (influence 8,738, teacher 20,356, membership 62,926, band parts 43,794, samples 175) | 135,989 |
| Entities seen in those statements | 100,321 |
| ... in 6 or more Wikipedia editions | 29,094 |
| ... with a music occupation, or a band, in the main connected component | **10,625 artists** |
| Relationships kept, deduplicated per pair, cited version preferred | 15,390 artist-to-artist, 17,550 genre |

The data model:

```mermaid
graph LR
  A((Artist)) -- INFLUENCED_BY<br/>cite, url --> A
  A -- STUDENT_OF<br/>cite, url --> A
  A -- "MEMBER_OF<br/>start, end" --> A
  A -- "SAMPLED<br/>track, sampledTrack" --> A
  A -- PLAYS --> G((Genre))
  G -- SUBGENRE_OF --> G
```

`Artist {qid, name, kind, born, died, country, desc, image, work, sitelinks, degree, sound: VECTOR<FLOAT32>(24)}`, unique on `qid`. `Genre {qid, name, artists}`.

The fetcher identifies itself with a project User-Agent, stays within the query service's limit of five parallel queries, caches every batch so a rerun never asks twice, and backs off when the endpoint is busy.

What went wrong on the way, and the fix:

- **Big names were missing.** Beyoncé and Radiohead have no English label on Wikidata, only a multilingual (`mul`) one. The label pass now asks for `en,mul`.
- **Empty citations counted as cited.** An empty `cite` string passed `IS NOT NULL`. Empty strings become `null` at build time.
- **SPARQL timeouts.** The full queries timed out. They are split per property, cached per batch, and retried with backoff.
- **"Scenic route" did nothing at first.** It skipped artists with 60+ links, but 99% of artists have 22 or fewer. The threshold is 25.

## Tests and a fixed question set

[`tests/expected/questions.json`](tests/expected/questions.json) holds questions with the answers `segue.rl` must give: a shortest thread, a cited-only thread, a line of descent, an era rule, and one **unanswerable** question (did Daft Punk shape Bach?) where the right answer is "no documented thread". [`tests/test_store.py`](tests/test_store.py) asks them through the MCP tool itself, and checks that the store refuses writes. CI runs them on every push.

## Where the data lives

- **[`segue.rl`](segue.rl)**: the persistent Relate store. One file, committed to this repo.
- [`web/public/graph.json`](web/public/graph.json): the browser bundle, exported from `segue.rl`.
- [`data/raw/`](data/raw): the raw Wikidata query results the graph is built from.

Data comes from [Wikidata](https://www.wikidata.org/) under CC0. An artist is included if they have a music occupation (or are a band), appear in at least six Wikipedia language editions, and belong to the graph's main connected component. Artist photos load from Wikimedia Commons.

## Limits, stated plainly

- Only 464 of the 4,009 influence relationships cite a source, and 920 of 5,184 teacher relationships do. Segue shows the rest as uncited rather than hiding them.
- Wikidata is not always right about its own sources. 101 "student of Nadia Boulanger" statements give "list of students of Frédéric Chopin" as their reference. A receipt that contradicts its step is worse than none, so the build counts a teacher step as uncited when it cites another teacher's list of students.
- "Sounds like" is an exact top-k vector search over genre tags, not audio. It suggests and never counts as a documented step.
- The era rule uses an artist's birth or founding year, not the date of the relationship.
- Wikidata's coverage is uneven. Western classical, rock and hip-hop are well documented, while many scenes are thin. A missing thread means "not documented in Wikidata", not "not connected".
- Most influence statements have no reference attached. Segue shows those as uncited, and the "Cited sources only" switch filters them out.
- Sample data in Wikidata is sparse (a few hundred track-level statements).

## License

Code: MIT. Data: CC0, from Wikidata.

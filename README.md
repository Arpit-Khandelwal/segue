# Segue

**Is there a path from Bach to techno? Yes, in three documented steps, and the query proves it.**

Pick a musician, then another musician or a genre. Segue finds the chain of documented relationships between them (who influenced whom, who taught whom, who played in which band, who sampled whom) and says where every step comes from.

**Try it with nothing to install: https://segue.arpitkhandelwal.com** (mirror: https://arpit-khandelwal.github.io/segue/). The page opens on the Bach-to-techno answer.

Relate, compiled to WebAssembly, runs the whole graph inside your browser tab. The graph also ships in this repo as one file, [`segue.rl`](segue.rl), which you can query from Python, the Relate CLI, or an AI agent through the [MCP server](#4-from-an-ai-agent-over-mcp) in this repo.

Segue builds the *Music Genealogy* idea from [relate-ideas](https://github.com/jexp/relate-ideas): "is there a path from Bach to techno? Yes, and the query proves it."

![Bach to techno in three documented steps, with the Cypher Relate ran beside them](docs/thread.png)

## Use case

"Is there a path from Bach to techno?" Music history is a family tree that nobody has drawn as one graph. Influence lives in critics' reference books, band line-ups live in discographies, teacher lineages live in music dictionaries, and samples live in liner notes. Wikidata holds all four as statements, many with a citation attached, but you can only read them one page at a time.

Segue joins them into a single graph and answers the question a listener, DJ, radio host or music teacher actually asks: **how is this artist connected to that one, and how do we know?**

**A radio host or DJ** planning a segue gets a running order where each transition has a story. This is what "Copy as set list" puts on the clipboard for Bach to techno:

```text
1. Johann Sebastian Bach (play: Sonatas and partitas for solo violin)
   Johann Sebastian Bach influenced The Beatles. [Source: Paul McCartney: Many Years from Now]
2. The Beatles (play: Sgt. Pepper's Lonely Hearts Club Band)
   Paul McCartney played in The Beatles (1960–1970). [Wikidata record]
3. Paul McCartney (play: Ram)
   Paul McCartney played in The Fireman. [Wikidata record]
4. The Fireman
   The Fireman plays techno. [Wikidata]
```

**A music teacher** gets a lineage students can check. With "Line of descent only", Mozart to Björk runs forward in time through three generations of teachers:

```text
Mozart influenced Chopin > Chopin taught Georges Mathias > Mathias taught Paul Dukas
> Dukas taught Olivier Messiaen > Messiaen influenced Stockhausen > Stockhausen influenced Björk
```

**A violinist** can trace the teaching line from Jascha Heifetz to Itzhak Perlman through Auer, Joachim, Hubay, Fehér, Zukerman and Galamian, every step a teacher and a student. **A curious listener** sees who shaped an artist, generation by generation, and whom they shaped in turn.

Two rules keep it honest:

1. **A step is a documented relationship, never a guess.** Similar genres are offered separately as "sounds like" and never count as a step.
2. **Every step says how it is documented.** There are three kinds, and the app counts them for each thread:
   - **Published source:** an influence or teacher statement whose Wikidata reference names a work (Grove Music Online, a biography, a magazine).
   - **Record:** a band line-up or a sample. The membership or the track credit is itself the documentation.
   - **Uncited:** an influence or teacher statement Wikidata gives no reference for. Segue shows it and says so. The "No uncited claims" switch drops every such step.

### Which relationships matter

| Relationship | Pattern | Wikidata | On the edge |
| --- | --- | --- | --- |
| Influence | `(:Artist)-[:INFLUENCED_BY]->(:Artist)` | P737 | `cite`, `url` |
| Teacher and student | `(:Artist)-[:STUDENT_OF]->(:Artist)` | P1066 | `cite`, `url` |
| Band membership | `(:Artist)-[:MEMBER_OF]->(:Artist)` | P463, P527 | `start`, `end` years |
| Samples | `(:Artist)-[:SAMPLED]->(:Artist)` | P5707 | `track`, `sampledTrack` |
| Genre | `(:Artist)-[:PLAYS]->(:Genre)`, `(:Genre)-[:SUBGENRE_OF]->(:Genre)` | P136, P279 | A thread can end at a genre |

## How it uses Relate

- **Mode: single file** (`segue.rl`). The Python CLI, the MCP server and CI open it directly, read-only. The browser app loads an in-memory copy exported from it.
- **Why this mode:** the graph is a finished dataset that people should be able to pass around. A single `.rl` file is one artifact a judge, teacher or agent can download, query with the CLI or Python, and delete afterwards. In memory, it would vanish when the app stops. As a directory, it would be harder to hand to someone. The browser needs no persistence: it rebuilds the same graph in a few seconds from `graph.json`, which [`build_graph.py`](pipeline/build_graph.py) exports *from* `segue.rl`. So the CLI, Python and the browser hold the same artists and relationships. (Relate's WASM build 1.6.0 opens `opfs://` stores; opening a `.rl` file from bytes landed after that release, so the browser rebuilds from `graph.json` instead.)
- **What the graph models:** 10,625 `:Artist` nodes (8,457 people and 2,168 bands) and 422 `:Genre` nodes. They're joined by 4,009 influence, 5,184 teacher, 6,098 band-membership and 99 sample relationships, plus 17,135 genre links and 415 sub-genre links. 8,664 artists carry a 24-dimension `sound` vector with a vector index on it. Every artist keeps its Wikidata ID (`qid`), so any node can be traced back to its source.

Three things Relate does here that the app depends on:

1. **Rules inside the path pattern.** A thread is `SHORTEST k` over a quantified path pattern, and every rule sits in the pattern's inline `WHERE`, so it applies to each step during the search. A `WHERE` after `SHORTEST k` would drop routes that were already chosen and return fewer than k.

   ```cypher
   MATCH (a:Artist {qid: $from}), (b:Artist {qid: $to})
   MATCH p = SHORTEST 3
     (a) ((x)-[r:INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED]-(y)
          WHERE (y.degree <= $maxDegree OR y.qid = $to) AND r.sourced = true){1,12} (b)
   ```

2. **A rule Relate can apply while it searches.** "No uncited claims" is `r.sourced = true`, a flag the build precomputes. Written as `r.cite IS NOT NULL OR type(r) IN [...]`, the same rule took over two seconds natively and timed out in the browser. As an equality it takes under a millisecond natively and about 17 ms in the browser.

3. **A genre as the destination.** "Bach to techno" matches the genre's best-known artists through `(:Artist)-[:PLAYS]->(:Genre)`, finds one shortest thread to each, and keeps the shortest, better-documented ones first:

   ```cypher
   MATCH (a:Artist {qid: $from})
   MATCH (b:Artist)-[:PLAYS]->(g:Genre {qid: $to}) WHERE b <> a
   WITH a, b, g ORDER BY b.sitelinks DESC LIMIT 60
   MATCH p = SHORTEST 1 (a) ((x)-[r:INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED]-(y)){1,12} (b)
   RETURN p, g ORDER BY length(p), size([r IN relationships(p) WHERE r.sourced = true]) DESC LIMIT 3
   ```

What Relate does in each view:

| View | Relate feature | Query |
| --- | --- | --- |
| Find a thread | `SHORTEST k` over a quantified path pattern. Rules per step: "Scenic route" (skip artists with more than 25 links), "No uncited claims", "Only stops born or formed before" a year, and "Line of descent only", which flips the step to a directed `(x)<-[:INFLUENCED_BY\|STUDENT_OF\|SAMPLED]-(y)` so every step runs forward in time | [`threadQuery`](web/src/queries.ts) |
| Thread to a genre | The same pattern, with the destination matched through `PLAYS` | [`genreThreadQuery`](web/src/queries.ts) |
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
| Bach to Daft Punk, no uncited claims | 1 route, 6 steps, 0.3 ms | 3 routes (6, 7, 7 steps), 0.7 ms |
| Mozart to Björk, line of descent only | 1 route, 6 steps, 0.6 ms | 1 route (6 steps), 0.3 ms |

Speed is not the difference: both answer in under a millisecond. What differs is where the rules live. The BFS is about 40 lines, returns a single route, and every rule (no uncited claims, forward in time, the era limit, the hub filter) is an `if` inside the loop. Three alternative routes would need Yen's algorithm on top. In Relate each rule is one condition in the path pattern's `WHERE`, `SHORTEST 3` returns the alternatives, and the query is the same text in the browser, the Python CLI and the agent tools. Visitors can open it and change a rule in the console.

## Setup and run

### 1. In the browser (no install)

Open **https://segue.arpitkhandelwal.com**, wait a few seconds while Relate loads the graph, and pick two artists. Or click one of the example pairs.

### 2. On your machine

Prerequisites: [uv](https://docs.astral.sh/uv/) and Node 18+.

```bash
git clone https://github.com/Arpit-Khandelwal/segue && cd segue
uv sync                                   # installs relate-db (Relate's Python package)

# First result: is there a path from Bach to techno?
uv run python pipeline/segue.py thread "Bach" techno

# The documented thread between two artists. Names forgive case, accents and "The"
uv run python pipeline/segue.py thread "Johann Sebastian Bach" "Daft Punk"
uv run python pipeline/segue.py thread beatles Beyonce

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
| `thread(source, target, routes, scenic, cited_only, lineage, before_year)` | The shortest documented chain to an artist or a genre, with every hop's sentence, both Wikidata IDs, its source and its kind of evidence (cited, record or uncited). Says so when there is none |
| `roots(name)` | Who shaped an artist, by generation |
| `sounds_like(name)` | Exact vector search over the genre embedding, plus whether a documented thread exists within 4 steps |
| `find_artist(name)` | Name lookup when a label doesn't match |
| `cypher(query, params)` | Any read-only Cypher. Writes are refused by Relate |

Then ask: *"Is there a path from Bach to techno? Say how each step is documented."* [`examples/mcp_client.py`](examples/mcp_client.py) makes the same calls an agent would, over stdio. Its real output is in [`examples/mcp_client_output.txt`](examples/mcp_client_output.txt):

```text
>>> thread({"source": "Bach", "target": "techno"})
3 steps: Johann Sebastian Bach > The Beatles > Paul McCartney > The Fireman  {'cited': 1, 'record': 2, 'uncited': 0}
  - Johann Sebastian Bach influenced The Beatles  [Paul McCartney: Many Years from Now]  (Q1299)-[:INFLUENCED_BY]->(Q1339)
  - Paul McCartney played in The Beatles (1960-1970)  [Wikidata band line-up record]  (Q2599)-[:MEMBER_OF]->(Q1299)
  - Paul McCartney played in The Fireman  [Wikidata band line-up record]  (Q2599)-[:MEMBER_OF]->(Q1629902)
  - The Fireman plays techno  [Wikidata genre statement (P136)]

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
- **Sources that were not sources.** 121 references came back as a bare Wikidata ID (a work with no label), and 63 were Wikipedia citing itself. Neither counts as a published source now, and a test checks the store for both.
- **Band members who left before they joined.** A musician with two stints has two statements, and keeping the first gave years like 2013 to 1973. One relationship now spans the earliest start to the latest end.
- **SPARQL timeouts.** The full queries timed out. They are split per property, cached per batch, and retried with backoff.
- **"Scenic route" did nothing at first.** It skipped artists with 60+ links, but 99% of artists have 22 or fewer. The threshold is 25.

## Tests and a fixed question set

[`tests/expected/questions.json`](tests/expected/questions.json) holds nine questions with the answers `segue.rl` must give: Bach to techno, a shortest thread, a thread with no uncited claims, two lines of descent, a teacher chain, an era rule, forgiving names ("beatles" to "Beyonce"), and one **unanswerable** question (did Daft Punk shape Bach?) where the right answer is "no documented thread". [`tests/test_store.py`](tests/test_store.py) asks them through the MCP tool itself, and checks that the store refuses writes, that no source is a bare ID or Wikipedia, and that no membership ends before it starts. CI runs them on every push, and the site only deploys when they pass.

## What the live site records

Queries run in the visitor's tab and never leave it. The live site sends usage events to Google Analytics 4 and Cloudflare Web Analytics, so I can see what people ask: artists and genres picked, which rules were on, steps and evidence counts per thread, Relate's `elapsed_ms`, clicks on examples, sources and listen links, console runs (length and outcome only, never the query text), worker restarts and errors. All of it is in [`web/src/telemetry.ts`](web/src/telemetry.ts) and its callers. The Python CLI, the MCP server and the tests send nothing.

## Where the data lives

- **[`segue.rl`](segue.rl)**: the persistent Relate store. One file, committed to this repo.
- [`web/public/graph.json`](web/public/graph.json): the browser bundle, exported from `segue.rl`.
- [`data/raw/`](data/raw): the raw Wikidata query results the graph is built from.

Data comes from [Wikidata](https://www.wikidata.org/) under CC0. An artist is included if they have a music occupation (or are a band), appear in at least six Wikipedia language editions, and belong to the graph's main connected component. Artist photos load from Wikimedia Commons.

## Limits, stated plainly

- Only 438 of the 4,009 influence relationships cite a published source, and 766 of the 5,184 teacher relationships do. Segue shows the rest as uncited rather than hiding them, and "No uncited claims" filters them out. With that switch on, many pairs have no thread at all.
- The sources are whatever Wikidata editors cited. Grove Music Online backs 149 statements, but some references are blogs or video pages. Segue shows the reference by name so a reader can judge it.
- Wikidata is not always right about its own sources. 175 "student of Nadia Boulanger" statements give "list of students of Frédéric Chopin" as their reference. A receipt that contradicts its step is worse than none, so the build counts a teacher step as uncited when it cites another teacher's list of students.
- A shortest thread is not always the most musically meaningful one. Fela Kuti reaches Beyoncé through Baha Men. "Scenic route" and "Line of descent only" give better stories.
- A thread to a genre tries that genre's 60 best-known artists, not every artist tagged with it.
- "Sounds like" is an exact top-k vector search over genre tags, not audio. It suggests and never counts as a documented step. Artists with no genre tags get no suggestions.
- The era rule uses an artist's birth or founding year, not the date of the relationship. A few of those years are wrong in Wikidata.
- The graph includes a few writers and philosophers (Goethe, Nietzsche) whom Wikidata also lists with a music occupation.
- Wikidata's coverage is uneven. Western classical, rock and hip-hop are well documented, while many scenes are thin. A missing thread means "not documented in Wikidata", not "not connected".
- Samples are sparse: 99 relationships between artists in this graph.

## Tools and AI use

- **Relate:** the Python package `relate-db` 1.6.0 (build, CLI, MCP server, tests), `@relate/relate-wasm` 1.6.0 (browser), and the Relate CLI. Features used: single-file store, `SHORTEST k`, quantified path patterns, vector index and `SEARCH`, read-only access, statement timeouts.
- **Other tools:** Wikidata's SPARQL endpoint, the MCP Python SDK, Vite, TypeScript, D3, pytest, Cloudflare Workers and GitHub Pages for hosting.
- **AI:** the code, queries, tests and this README were written with Claude Code (Anthropic) as a coding agent, directed by the author. The project runs no LLM: every answer is a Cypher query against the graph, so judges need no API key.

## License

Code: MIT. Data: CC0, from Wikidata.

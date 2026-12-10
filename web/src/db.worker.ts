/// <reference lib="webworker" />
// Relate runs here, in a dedicated worker, so a long query never freezes the page.
// The worker loads graph.json (exported from segue.rl) into an in-memory Relate
// store, then answers Cypher over postMessage.

import init, { RelateDb } from "@relate/relate-wasm";
import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url";
import { isWasmTrap } from "@relate/relate-wasm/trap.js";
import type { WorkerRequest, WorkerResponse, GraphBundle } from "./types";

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const BATCH = 1000;
const STATEMENT_TIMEOUT_MS = 8000;
/** A genre is offered as a destination once this many artists carry it. */
const MIN_GENRE_ARTISTS = 5;

let db: RelateDb | null = null;

function post(msg: WorkerResponse): void {
  ctx.postMessage(msg);
}

function run(query: string, params?: Record<string, unknown>, readOnly = false) {
  if (!db) throw new Error("The graph is still loading.");
  const started = performance.now();
  // readOnly runs this one statement under read access: a write is refused, not applied.
  const options = readOnly ? { readOnly: true } : null;
  const envelope = JSON.parse(db.execute(query, params ? JSON.stringify(params) : null, options));
  const roundTripMs = performance.now() - started;
  // Relate's own timing from the envelope; the stopwatch adds JSON encoding on both sides.
  return {
    ...envelope,
    elapsedMs: typeof envelope.elapsed_ms === "number" ? envelope.elapsed_ms : roundTripMs,
    planMs: envelope.plan_ms ?? null,
    executeMs: envelope.execute_ms ?? null,
    roundTripMs,
  };
}

function mustRun(query: string, params?: Record<string, unknown>): void {
  const result = run(query, params);
  if (result.error) throw new Error(`${result.error}\n${query}`);
}

function inBatches<T>(rows: T[], size: number, fn: (chunk: T[]) => void): void {
  for (let i = 0; i < rows.length; i += size) fn(rows.slice(i, i + size));
}

const REL_LOADERS: Record<string, string> = {
  INFLUENCED_BY:
    "UNWIND $rows AS r MATCH (a:Artist {qid: r.a}), (b:Artist {qid: r.b}) CREATE (a)-[:INFLUENCED_BY {cite: r.c, url: r.u, sourced: r.c IS NOT NULL}]->(b)",
  STUDENT_OF:
    "UNWIND $rows AS r MATCH (a:Artist {qid: r.a}), (b:Artist {qid: r.b}) CREATE (a)-[:STUDENT_OF {cite: r.c, url: r.u, sourced: r.c IS NOT NULL}]->(b)",
  MEMBER_OF:
    "UNWIND $rows AS r MATCH (a:Artist {qid: r.a}), (b:Artist {qid: r.b}) CREATE (a)-[:MEMBER_OF {start: r.s, end: r.e, sourced: true}]->(b)",
  SAMPLED:
    "UNWIND $rows AS r MATCH (a:Artist {qid: r.a}), (b:Artist {qid: r.b}) CREATE (a)-[:SAMPLED {track: r.k, sampledTrack: r.m, sourced: true}]->(b)",
  PLAYS:
    "UNWIND $rows AS r MATCH (a:Artist {qid: r.a}), (g:Genre {qid: r.b}) CREATE (a)-[:PLAYS]->(g)",
  SUBGENRE_OF:
    "UNWIND $rows AS r MATCH (a:Genre {qid: r.a}), (b:Genre {qid: r.b}) CREATE (a)-[:SUBGENRE_OF]->(b)",
};

async function download(url: string): Promise<GraphBundle> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download the graph (${response.status}).`);
  return (await response.json()) as GraphBundle;
}

async function load(url: string): Promise<void> {
  post({ kind: "progress", stage: "Downloading Relate and the graph", done: 0, total: 1 });
  // The engine and the data download in parallel.
  const [bundle] = await Promise.all([download(url), init(wasmUrl)]);
  db = new RelateDb();
  db.setStatementTimeout(STATEMENT_TIMEOUT_MS);

  mustRun("CREATE CONSTRAINT artist_qid IF NOT EXISTS FOR (a:Artist) REQUIRE a.qid IS UNIQUE");
  mustRun("CREATE CONSTRAINT genre_qid IF NOT EXISTS FOR (g:Genre) REQUIRE g.qid IS UNIQUE");

  const isCore = (t: string) => t !== "PLAYS" && t !== "SUBGENRE_OF";
  const total = bundle.artists.length + bundle.rels.filter((r) => isCore(r.t)).length;
  let done = 0;
  const tick = (stage: string, n: number) => {
    done += n;
    post({ kind: "progress", stage, done, total });
  };

  inBatches(bundle.artists, BATCH, (rows) => {
    mustRun(
      // Vector set inline: about 3x faster than a separate WITH ... SET pass.
      `UNWIND $rows AS r CREATE (a:Artist {qid: r.q, name: r.n, kind: r.k, desc: r.d, born: r.b, died: r.x,
        country: r.c, image: r.i, sitelinks: r.s, work: r.w, degree: r.g,
        sound: CASE WHEN r.v IS NULL THEN null ELSE vector(r.v, ${bundle.dim}, FLOAT32) END})`,
      { rows },
    );
    tick("Pressing artists", rows.length);
  });
  const byType = new Map<string, typeof bundle.rels>();
  for (const rel of bundle.rels) {
    const list = byType.get(rel.t) ?? [];
    list.push(rel);
    byType.set(rel.t, list);
  }
  const loadRels = (types: string[], stage: string) => {
    for (const type of types) {
      const loader = REL_LOADERS[type];
      const rels = byType.get(type) ?? [];
      inBatches(rels, BATCH, (rows) => {
        mustRun(loader, { rows });
        tick(stage, rows.length);
      });
    }
  };
  // Phase 1: everything a thread needs. Genres follow once the page is usable.
  loadRels(["INFLUENCED_BY", "STUDENT_OF", "MEMBER_OF", "SAMPLED"], "Linking relationships");
  mustRun(
    `CREATE VECTOR INDEX artist_sound IF NOT EXISTS FOR (a:Artist) ON (a.sound)
     OPTIONS {indexConfig: {\`vector.dimensions\`: ${bundle.dim}, \`vector.similarity_function\`: 'cosine'}}`,
  );
  const names = bundle.artists.map((a) => ({
    qid: a.q,
    name: a.n,
    born: a.b ?? null,
    kind: a.k,
    sitelinks: a.s ?? 0,
  }));
  const genres = bundle.genres
    .filter((g) => g.a >= MIN_GENRE_ARTISTS)
    .map((g) => ({ qid: g.q, name: g.n, born: null, kind: "genre", sitelinks: g.a, artists: g.a }));
  post({ kind: "ready", names, genres, artists: bundle.artists.length, rels: bundle.rels.length });

  // Phase 2: genres, used by genre destinations, artist pages and "sounds like".
  // No await from here on, so a query sent meanwhile waits until the genres are in.
  mustRun("UNWIND $rows AS r CREATE (:Genre {qid: r.q, name: r.n, artists: r.a})", { rows: bundle.genres });
  loadRels(["PLAYS", "SUBGENRE_OF"], "Adding genres");
}

ctx.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  if (msg.kind === "load") {
    try {
      await load(msg.url);
    } catch (err) {
      post({ kind: "failed", message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (msg.kind === "query") {
    try {
      const result = run(msg.query, msg.params, msg.readOnly ?? false);
      post({ kind: "result", id: msg.id, result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // A trapped instance cannot be used again: tell the page to replace this worker.
      const trapped = isWasmTrap(err);
      const error = trapped ? `Relate stopped on this query (${message}). Reloading the graph in a fresh worker.` : message;
      post({ kind: "result", id: msg.id, result: { columns: [], rows: [], error, elapsedMs: 0 } });
      if (trapped) post({ kind: "trapped" });
    }
  }
};

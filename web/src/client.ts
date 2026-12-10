import type { NameEntry, QueryResult, WorkerResponse } from "./types";
import { track } from "./telemetry";

type Progress = (stage: string, done: number, total: number) => void;
type Loaded = { names: NameEntry[]; genres: NameEntry[]; artists: number; rels: number };

const STOPPED: QueryResult = {
  rows: [],
  error: "Stopped. Relate is reloading the graph in a fresh worker, ready again in a few seconds.",
  elapsedMs: 0,
};

/** A small promise wrapper over the Relate worker, with a Stop that really stops. */
export class GraphClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, (r: QueryResult) => void>();
  private url = "";
  private ready: Promise<Loaded> | null = null;
  onProgress: Progress = () => undefined;

  load(url: string, onProgress: Progress): Promise<Loaded> {
    this.url = url;
    this.onProgress = onProgress;
    this.ready = this.spawn();
    return this.ready;
  }

  private spawn(): Promise<Loaded> {
    const worker = new Worker(new URL("./db.worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    return new Promise((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (msg.kind === "progress") this.onProgress(msg.stage, msg.done, msg.total);
        else if (msg.kind === "ready") resolve({ names: msg.names, genres: msg.genres, artists: msg.artists, rels: msg.rels });
        else if (msg.kind === "failed") reject(new Error(msg.message));
        else if (msg.kind === "result") {
          this.pending.get(msg.id)?.(msg.result);
          this.pending.delete(msg.id);
        } else if (msg.kind === "trapped") {
          track("engine_trap");
          void this.restart();
        }
      };
      // A WebAssembly trap kills the worker: answer what was waiting and start a fresh one.
      worker.onerror = (e) => {
        e.preventDefault();
        track("worker_error", { message: e.message });
        reject(new Error(e.message || "The graph worker stopped."));
        this.restart();
      };
      worker.postMessage({ kind: "load", url: this.url });
    });
  }

  /** Terminate the worker mid-query (the only way to stop WebAssembly) and reload. */
  restart(): Promise<Loaded> {
    track("worker_restart", { pending: this.pending.size });
    this.worker?.terminate();
    for (const resolve of this.pending.values()) resolve(STOPPED);
    this.pending.clear();
    this.ready = this.spawn();
    return this.ready;
  }

  /** Queries from the app. Visitor-typed Cypher goes through `readOnly`. */
  async query(query: string, params?: Record<string, unknown>, readOnly = false): Promise<QueryResult> {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.worker?.postMessage({ kind: "query", id, query, params, readOnly });
    });
  }
}

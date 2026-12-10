import type { NameEntry, QueryResult, WorkerResponse } from "./types";

type Progress = (stage: string, done: number, total: number) => void;

/** A small promise wrapper over the Relate worker. */
export class GraphClient {
  private worker = new Worker(new URL("./db.worker.ts", import.meta.url), { type: "module" });
  private nextId = 1;
  private pending = new Map<number, (r: QueryResult) => void>();
  onProgress: Progress = () => undefined;

  load(url: string, onProgress: Progress): Promise<{ names: NameEntry[]; artists: number; rels: number }> {
    this.onProgress = onProgress;
    return new Promise((resolve, reject) => {
      this.worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (msg.kind === "progress") this.onProgress(msg.stage, msg.done, msg.total);
        else if (msg.kind === "ready") resolve({ names: msg.names, artists: msg.artists, rels: msg.rels });
        else if (msg.kind === "failed") reject(new Error(msg.message));
        else if (msg.kind === "result") {
          this.pending.get(msg.id)?.(msg.result);
          this.pending.delete(msg.id);
        }
      };
      this.worker.onerror = (e) => reject(new Error(e.message || "The graph worker stopped."));
      this.worker.postMessage({ kind: "load", url });
    });
  }

  query(query: string, params?: Record<string, unknown>): Promise<QueryResult> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.worker.postMessage({ kind: "query", id, query, params });
    });
  }
}

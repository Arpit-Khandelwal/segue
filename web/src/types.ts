export interface BundleArtist {
  q: string;
  n: string;
  k: "person" | "group";
  d?: string;
  b?: number;
  x?: number;
  c?: string;
  i?: string;
  s?: number;
  w?: string;
  g?: number;
  v?: number[];
}

export interface BundleRel {
  t: string;
  a: string;
  b: string;
  c?: string;
  u?: string;
  s?: number;
  e?: number;
  k?: string;
  m?: string;
}

export interface GraphBundle {
  artists: BundleArtist[];
  genres: { q: string; n: string; a: number }[];
  rels: BundleRel[];
  dim: number;
}

export interface NameEntry {
  qid: string;
  name: string;
  born: number | null;
  kind: string; // "person", "group", or "genre" for a destination genre
  sitelinks: number;
  artists?: number; // genres only: how many artists Wikidata tags with it
}

export interface QueryResult {
  columns?: string[];
  rows: Record<string, unknown>[];
  error: string | null;
  elapsedMs: number; // Relate's elapsed_ms for the statement
  planMs?: number | null;
  executeMs?: number | null;
  roundTripMs?: number; // worker stopwatch, including JSON encoding
}

export type WorkerRequest =
  | { kind: "load"; url: string }
  | { kind: "query"; id: number; query: string; params?: Record<string, unknown>; readOnly?: boolean };

export type WorkerResponse =
  | { kind: "progress"; stage: string; done: number; total: number }
  | { kind: "ready"; names: NameEntry[]; genres: NameEntry[]; artists: number; rels: number }
  | { kind: "failed"; message: string }
  | { kind: "result"; id: number; result: QueryResult }
  | { kind: "trapped" };

export interface ArtistCard {
  qid: string;
  name: string;
  kind: string;
  born: number | null;
  died: number | null;
  country: string | null;
  image: string | null;
  desc: string | null;
  work: string | null;
}

export interface Hop {
  type: string;
  from: string;
  to: string;
  cite: string | null;
  url: string | null;
  start: number | null;
  end: number | null;
  track: string | null;
  sampledTrack: string | null;
}

export interface GenreEnd {
  qid: string;
  name: string;
  artists: number;
}

export interface Thread {
  nodes: ArtistCard[];
  rels: Hop[];
  genre?: GenreEnd | null; // set when the destination was a genre: the last artist plays it
}

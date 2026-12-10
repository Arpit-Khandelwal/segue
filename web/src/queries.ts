// Every query the app runs lives here, so the UI can show exactly what Relate executed.

export type EdgeType = "INFLUENCED_BY" | "MEMBER_OF" | "STUDENT_OF" | "SAMPLED";

export const EDGE_TYPES: { type: EdgeType; label: string; verb: string }[] = [
  { type: "INFLUENCED_BY", label: "Influence", verb: "influenced" },
  { type: "MEMBER_OF", label: "Band membership", verb: "played in" },
  { type: "STUDENT_OF", label: "Teacher and student", verb: "taught" },
  { type: "SAMPLED", label: "Samples", verb: "sampled" },
];

export interface ThreadOptions {
  types: EdgeType[];
  routes: number; // SHORTEST k
  maxDegree: number | null; // null: any artist may be a stop
  citedOnly: boolean;
  lineage: boolean; // only walk forward in time: from an influence to the artists it shaped
  before: number | null; // only stop at artists born or formed before this year
}

/** Edge types that carry a direction of musical descent (the later artist points at the earlier one). */
const DESCENT: EdgeType[] = ["INFLUENCED_BY", "STUDENT_OF", "SAMPLED"];

const CARD = `n {.qid, .name, .kind, .born, .died, .country, .image, .desc, .work}`;
const HOP = `{type: type(r), from: startNode(r).qid, to: endNode(r).qid, cite: r.cite, url: r.url,
         start: r.start, end: r.end, track: r.track, sampledTrack: r.sampledTrack}`;

/** How many of a genre's best-known artists are tried as destinations. */
export const GENRE_DESTINATIONS = 60;

/** The step pattern and its per-hop rules, shared by both thread queries. */
function stepPattern(opts: ThreadOptions, exemptTarget: boolean): string {
  const chosen = opts.lineage ? opts.types.filter((t) => DESCENT.includes(t)) : opts.types;
  const types = (chosen.length ? chosen : ["INFLUENCED_BY"]).join("|");
  const step = opts.lineage ? `(x)<-[r:${types}]-(y)` : `(x)-[r:${types}]-(y)`;
  const exempt = exemptTarget ? " OR y.qid = $to" : "";
  const rules: string[] = [];
  if (opts.maxDegree !== null) rules.push(exempt ? `(y.degree <= $maxDegree${exempt})` : "y.degree <= $maxDegree");
  if (opts.before !== null) rules.push(exempt ? `(y.born < $before${exempt})` : "y.born < $before");
  if (opts.citedOnly) rules.push("r.sourced = true");
  const where = rules.length ? ` WHERE ${rules.join(" AND ")}` : "";
  return `(${step}${where}){1,12}`;
}

/**
 * The core query: the shortest documented thread(s) between two artists.
 * Relationships are walked in either direction. Every rule sits in the quantified
 * path pattern's inline WHERE, so it is applied during the search: a filter after
 * SHORTEST k would drop routes after they were chosen and return fewer than k.
 */
export function threadQuery(opts: ThreadOptions): string {
  return `MATCH (a:Artist {qid: $from}), (b:Artist {qid: $to})
MATCH p = SHORTEST ${opts.routes}
  (a) ${stepPattern(opts, true)} (b)
RETURN [n IN nodes(p) | ${CARD}] AS nodes,
       [r IN relationships(p) | ${HOP}] AS rels`;
}

/**
 * "Is there a path from Bach to techno?" The destination is a :Genre, so the walk
 * may end at any artist Wikidata tags with it. The best-known ${GENRE_DESTINATIONS} are tried:
 * one shortest thread to each, then the shortest few of those, better-documented
 * threads first among equals. The destination must obey the scenic and era rules
 * itself, so the pattern needs no exemption.
 */
export function genreThreadQuery(opts: ThreadOptions): string {
  const ends: string[] = ["b <> a"];
  if (opts.maxDegree !== null) ends.push("b.degree <= $maxDegree");
  if (opts.before !== null) ends.push("b.born < $before");
  return `MATCH (a:Artist {qid: $from})
MATCH (b:Artist)-[:PLAYS]->(g:Genre {qid: $to}) WHERE ${ends.join(" AND ")}
WITH a, b, g ORDER BY b.sitelinks DESC LIMIT ${GENRE_DESTINATIONS}
MATCH p = SHORTEST 1
  (a) ${stepPattern(opts, false)} (b)
RETURN [n IN nodes(p) | ${CARD}] AS nodes,
       [r IN relationships(p) | ${HOP}] AS rels,
       g {.qid, .name, .artists} AS genre
ORDER BY length(p), size([r IN relationships(p) WHERE r.sourced = true]) DESC, b.sitelinks DESC
LIMIT ${opts.routes}`;
}

export const ARTIST_QUERY = `MATCH (n:Artist {qid: $qid})
OPTIONAL MATCH (n)-[:PLAYS]->(g:Genre)
RETURN ${CARD} AS artist, n.degree AS degree, n.sitelinks AS sitelinks,
       collect(g.name)[..6] AS genres`;

export const NEIGHBOURS_QUERY = `MATCH (n:Artist {qid: $qid})-[r:INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED]-(m:Artist)
RETURN m.qid AS qid, m.name AS name, m.kind AS kind, m.sitelinks AS weight,
       type(r) AS type, startNode(r) = n AS outgoing
ORDER BY weight DESC
LIMIT 48`;

/** Who shaped this artist, generation by generation (influence and teachers). */
export const ROOTS_QUERY = `MATCH p = (n:Artist {qid: $qid})-[:INFLUENCED_BY|STUDENT_OF]->{1,3}(anc:Artist)
WITH anc, min(length(p)) AS generation
ORDER BY anc.sitelinks DESC
RETURN generation, count(DISTINCT anc) AS total,
       collect(DISTINCT anc {.qid, .name})[..8] AS artists
ORDER BY generation`;

/** Whom this artist shaped, generation by generation. */
export const BRANCHES_QUERY = `MATCH p = (n:Artist {qid: $qid})<-[:INFLUENCED_BY|STUDENT_OF]-{1,3}(heir:Artist)
WITH heir, min(length(p)) AS generation
ORDER BY heir.sitelinks DESC
RETURN generation, count(DISTINCT heir) AS total,
       collect(DISTINCT heir {.qid, .name})[..8] AS artists
ORDER BY generation`;

/**
 * Sounds-like: vector search over a genre embedding, then a graph check —
 * is there a documented thread within 4 hops? Similar is not the same as connected.
 */
export const SOUNDS_LIKE_QUERY = `MATCH (n:Artist {qid: $qid})
MATCH (m:Artist)
  SEARCH m IN (VECTOR INDEX artist_sound FOR n.sound LIMIT 13)
  SCORE AS similarity
WITH n, m, similarity WHERE m <> n
OPTIONAL MATCH p = SHORTEST 1 (n)-[:INFLUENCED_BY|MEMBER_OF|STUDENT_OF|SAMPLED]-{1,4}(m)
RETURN m.qid AS qid, m.name AS name, round(similarity, 3) AS similarity,
       length(p) AS hops
ORDER BY similarity DESC`;

export const STATS_QUERY = `MATCH (a:Artist) WITH count(a) AS artists
MATCH ()-[r]->() RETURN artists, type(r) AS type, count(r) AS n ORDER BY n DESC`;

export const CONSOLE_EXAMPLES: { label: string; query: string }[] = [
  {
    label: "Who did Kraftwerk shape, two steps out?",
    query: `MATCH (k:Artist {name: 'Kraftwerk'})<-[:INFLUENCED_BY]-{1,2}(heir:Artist)
RETURN DISTINCT heir.name AS artist, heir.born AS born
ORDER BY born LIMIT 25`,
  },
  {
    label: "Teacher chains from Bach",
    query: `MATCH p = (bach:Artist {name: 'Johann Sebastian Bach'})<-[:STUDENT_OF]-{1,4}(s:Artist)
RETURN [n IN nodes(p) | n.name] AS lineage
ORDER BY length(p) DESC LIMIT 15`,
  },
  {
    label: "Artists who played in the most bands",
    query: `MATCH (p:Artist {kind: 'person'})-[:MEMBER_OF]->(b:Artist)
RETURN p.name AS musician, count(b) AS bands, collect(b.name)[..5] AS some
ORDER BY bands DESC LIMIT 15`,
  },
  {
    label: "Influence that crosses genres",
    query: `MATCH (a:Artist)-[:INFLUENCED_BY]->(b:Artist),
      (a)-[:PLAYS]->(ga:Genre), (b)-[:PLAYS]->(gb:Genre)
WHERE ga.name = 'hip-hop' AND gb.name = 'jazz'
RETURN a.name AS hip_hop, b.name AS jazz_influence LIMIT 25`,
  },
  {
    label: "Where the citations come from",
    query: `MATCH ()-[r:INFLUENCED_BY]->() WHERE r.cite IS NOT NULL
RETURN r.cite AS source, count(*) AS statements
ORDER BY statements DESC LIMIT 15`,
  },
];

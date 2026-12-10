import { forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide } from "d3-force";
import type { SimulationNodeDatum, SimulationLinkDatum } from "d3-force";
import type { GraphClient } from "../client";
import {
  ARTIST_QUERY,
  BRANCHES_QUERY,
  NEIGHBOURS_QUERY,
  ROOTS_QUERY,
  SOUNDS_LIKE_QUERY,
} from "../queries";
import type { ArtistCard } from "../types";
import { h, clear, commonsThumb, lifespan, listenUrl, plainDesc, wikidataUrl } from "./dom";
import { EDGE_CLASS } from "./thread";
import { track } from "../telemetry";

interface Neighbour {
  qid: string;
  name: string;
  kind: string;
  weight: number;
  type: string;
  outgoing: boolean;
}

interface Generation {
  generation: number;
  total: number;
  artists: { qid: string; name: string }[];
}

interface Similar {
  qid: string;
  name: string;
  similarity: number;
  hops: number | null;
}

interface Actions {
  open: (qid: string) => void;
  threadFrom: (qid: string, name: string) => void;
  showQuery: (title: string, query: string, ms: number, params?: Record<string, unknown>) => void;
}

type GNode = SimulationNodeDatum & { id: string; name: string; centre: boolean; weight: number };
type GLink = SimulationLinkDatum<GNode> & { type: string };

const SVG_NS = "http://www.w3.org/2000/svg";
const GRAPH_W = 560;
const GRAPH_H = 380;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function neighbourGraph(centre: ArtistCard, neighbours: Neighbour[], open: (qid: string) => void): SVGSVGElement {
  const nodes: GNode[] = [
    { id: centre.qid, name: centre.name, centre: true, weight: 100 },
    ...neighbours.map((n) => ({ id: n.qid, name: n.name, centre: false, weight: n.weight })),
  ];
  const unique = [...new Map(nodes.map((n) => [n.id, n])).values()];
  const links: GLink[] = neighbours.map((n) => ({ source: centre.qid, target: n.qid, type: n.type }));
  const sim = forceSimulation(unique)
    .force("link", forceLink<GNode, GLink>(links).id((d) => d.id).distance(110).strength(0.6))
    .force("charge", forceManyBody().strength(-220))
    .force("center", forceCenter(GRAPH_W / 2, GRAPH_H / 2))
    .force("collide", forceCollide(34))
    .stop();
  for (let i = 0; i < 260; i++) sim.tick();

  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const root = svg("svg", { viewBox: `0 0 ${GRAPH_W} ${GRAPH_H}`, class: "ego", role: "img" });
  root.setAttribute("aria-label", `${centre.name} and ${neighbours.length} directly connected artists`);
  for (const link of links) {
    const s = link.source as GNode;
    const t = link.target as GNode;
    const line = svg("line", {
      x1: s.x ?? 0, y1: s.y ?? 0, x2: t.x ?? 0, y2: t.y ?? 0,
      class: `ego-link ${EDGE_CLASS[link.type] ?? ""}`,
    });
    root.append(line);
  }
  for (const node of unique) {
    const x = clamp(node.x ?? 0, 40, GRAPH_W - 40);
    const y = clamp(node.y ?? 0, 16, GRAPH_H - 16);
    const g = svg("g", { class: node.centre ? "ego-node is-centre" : "ego-node", transform: `translate(${x},${y})` });
    g.append(svg("circle", { r: node.centre ? 11 : 5 }));
    const label = svg("text", { x: 0, y: node.centre ? -16 : -9, "text-anchor": "middle" });
    label.textContent = node.name.length > 22 ? `${node.name.slice(0, 21)}…` : node.name;
    g.append(label);
    if (!node.centre) {
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "button");
      g.setAttribute("aria-label", `Open ${node.name}`);
      g.addEventListener("click", () => open(node.id));
      g.addEventListener("keydown", (e) => {
        if ((e as KeyboardEvent).key === "Enter") open(node.id);
      });
    }
    root.append(g);
  }
  return root;
}

function generations(title: string, rows: Generation[], empty: string, open: (qid: string) => void): HTMLElement {
  return h(
    "section",
    { class: "gens" },
    h("h4", {}, title),
    rows.length
      ? h(
          "ol",
          { class: "gen-list" },
          ...rows.map((g) =>
            h(
              "li",
              {},
              h("span", { class: "gen-step" }, g.generation === 1 ? "Direct" : `${g.generation} steps`),
              h("span", { class: "gen-count" }, `${g.total}`),
              h(
                "span",
                { class: "gen-names" },
                ...g.artists.flatMap((a, i) => [
                  i ? ", " : "",
                  h("button", { type: "button", class: "linkish", onclick: () => open(a.qid) }, a.name),
                ]),
              ),
            ),
          ),
        )
      : h("p", { class: "muted" }, empty),
  );
}

function soundsLike(rows: Similar[], open: (qid: string) => void): HTMLElement {
  return h(
    "section",
    { class: "gens" },
    h("h4", {}, "Sounds like, by genre"),
    h("p", { class: "muted small" }, "Vector search finds artists with similar genres. The last column says whether the graph also documents a connection."),
    rows.length
      ? h(
          "table",
          { class: "similar" },
          h("thead", {}, h("tr", {}, h("th", {}, "Artist"), h("th", {}, "Similarity"), h("th", {}, "Documented link"))),
          h(
            "tbody",
            {},
            ...rows.map((r) =>
              h(
                "tr",
                {},
                h("td", {}, h("button", { type: "button", class: "linkish", onclick: () => open(r.qid) }, r.name)),
                h("td", { class: "num" }, r.similarity.toFixed(2)),
                h("td", {}, r.hops == null ? h("span", { class: "muted" }, "none within 4 steps") : `${r.hops} ${r.hops === 1 ? "step" : "steps"}`),
              ),
            ),
          ),
        )
      : h("p", { class: "muted" }, "No genre data for this artist, so there is nothing to compare."),
  );
}

export async function renderArtist(client: GraphClient, qid: string, target: HTMLElement, actions: Actions): Promise<void> {
  clear(target);
  target.append(h("p", { class: "muted" }, "Reading the graph…"));
  const [info, nbrs, roots, branches, similar] = await Promise.all([
    client.query(ARTIST_QUERY, { qid }),
    client.query(NEIGHBOURS_QUERY, { qid }),
    client.query(ROOTS_QUERY, { qid }),
    client.query(BRANCHES_QUERY, { qid }),
    client.query(SOUNDS_LIKE_QUERY, { qid }),
  ]);
  clear(target);
  const row = info.rows[0];
  track("artist_loaded", {
    qid,
    name: (row?.artist as ArtistCard | undefined)?.name,
    neighbours: nbrs.rows.length,
    root_generations: roots.rows.length,
    branch_generations: branches.rows.length,
    similar: similar.rows.length,
    similar_connected: similar.rows.filter((r) => r.hops != null).length,
    engine_ms: info.elapsedMs + nbrs.elapsedMs + roots.elapsedMs + branches.elapsedMs + similar.elapsedMs,
  });
  if (info.error || !row) {
    target.append(h("p", { class: "error" }, info.error ?? "This artist is not in the graph."));
    return;
  }
  const card = row.artist as ArtistCard;
  const genres = (row.genres as string[]) ?? [];
  const thumb = commonsThumb(card.image, 320);
  const meta = [lifespan(card.born, card.died, card.kind), card.country].filter(Boolean).join(", ");

  target.append(
    h(
      "header",
      { class: "artist-head" },
      thumb ? h("img", { src: thumb, alt: "", class: "artist-photo", width: 120, height: 120 }) : null,
      h(
        "div",
        {},
        h("h2", { class: "artist-name", id: "artist-title" }, card.name),
        h("p", { class: "stop-meta" }, meta, plainDesc(card.desc) ? h("span", { class: "stop-desc" }, plainDesc(card.desc)) : null),
        genres.length ? h("p", { class: "tags" }, ...genres.map((g) => h("span", { class: "tag" }, g))) : null,
        h(
          "p",
          { class: "stop-links" },
          h("button", { type: "button", class: "btn-small", onclick: () => actions.threadFrom(card.qid, card.name) }, "Start a thread here"),
          h("a", { href: listenUrl(card.name, card.work), target: "_blank", rel: "noopener" }, card.work ? `Listen: ${card.work}` : "Listen"),
          h("a", { href: wikidataUrl(card.qid), target: "_blank", rel: "noopener" }, card.qid),
        ),
      ),
    ),
    neighbourGraph(card, nbrs.rows as unknown as Neighbour[], actions.open),
    generations("Who shaped them", roots.rows as unknown as Generation[], "No documented influences or teachers.", actions.open),
    generations("Whom they shaped", branches.rows as unknown as Generation[], "Nobody in the graph names them as an influence or teacher yet.", actions.open),
    soundsLike(similar.rows as unknown as Similar[], actions.open),
  );
  actions.showQuery("Sounds like: vector search, then a graph check", SOUNDS_LIKE_QUERY, similar.elapsedMs, { qid });
}

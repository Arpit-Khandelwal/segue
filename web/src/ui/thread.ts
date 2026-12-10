import type { ArtistCard, GenreEnd, Hop, Thread } from "../types";
import { h, commonsThumb, lifespan, listenUrl, plainDesc, wikidataUrl } from "./dom";

const PROPERTY: Record<string, string> = {
  INFLUENCED_BY: "P737",
  STUDENT_OF: "P1066",
  MEMBER_OF: "P463",
  SAMPLED: "P5707",
};

export const EDGE_CLASS: Record<string, string> = {
  INFLUENCED_BY: "edge-influence",
  MEMBER_OF: "edge-member",
  STUDENT_OF: "edge-student",
  SAMPLED: "edge-sample",
};

function years(hop: Hop): string {
  if (hop.start && hop.end) return ` (${hop.start}–${hop.end})`;
  if (hop.start) return ` (from ${hop.start})`;
  return "";
}

/** A sentence a person would say about this hop, in the order the thread is read. */
export function describeHop(hop: Hop, names: Map<string, string>): string {
  const from = names.get(hop.from) ?? hop.from;
  const to = names.get(hop.to) ?? hop.to;
  switch (hop.type) {
    case "INFLUENCED_BY":
      return `${to} influenced ${from}.`;
    case "STUDENT_OF":
      return `${to} taught ${from}.`;
    case "MEMBER_OF":
      return `${from} played in ${to}${years(hop)}.`;
    case "SAMPLED":
      return hop.track && hop.sampledTrack
        ? `${from} sampled ${to}: “${hop.track}” uses “${hop.sampledTrack}”.`
        : `${from} sampled ${to}.`;
    default:
      return `${from} is connected to ${to}.`;
  }
}

function citation(hop: Hop): HTMLElement {
  if (hop.type === "SAMPLED" && hop.track) {
    const search = `https://www.wikidata.org/w/index.php?search=${encodeURIComponent(hop.track)}`;
    return h("p", { class: "hop-cite" },
      h("a", { href: search, target: "_blank", rel: "noopener" }, "Wikidata track record"), " (samples from work, P5707)");
  }
  const statement = `${wikidataUrl(hop.from)}#${PROPERTY[hop.type] ?? ""}`;
  if (hop.cite) {
    return h(
      "p",
      { class: "hop-cite" },
      "Source: ",
      h("a", { href: hop.url || statement, target: "_blank", rel: "noopener" }, hop.cite),
    );
  }
  if (hop.type === "MEMBER_OF") {
    return h(
      "p",
      { class: "hop-cite" },
      h("a", { href: statement, target: "_blank", rel: "noopener" }, "Wikidata band line-up record"),
    );
  }
  return h(
    "p",
    { class: "hop-cite is-uncited" },
    h("a", { href: statement, target: "_blank", rel: "noopener" }, "Wikidata statement"),
    ", no reference given",
  );
}

function stop(card: ArtistCard, index: number, onOpen: (qid: string) => void): HTMLElement {
  const thumb = commonsThumb(card.image, 200);
  const meta = [lifespan(card.born, card.died, card.kind), card.country].filter(Boolean).join(", ");
  return h(
    "li",
    { class: "stop" },
    h("span", { class: "stop-no", "aria-hidden": "true" }, String(index + 1).padStart(2, "0")),
    h(
      "figure",
      { class: "stop-photo" },
      thumb ? h("img", { src: thumb, alt: "", loading: "lazy", width: 96, height: 96 }) : h("span", { class: "stop-photo-blank" }),
    ),
    h(
      "div",
      { class: "stop-body" },
      h(
        "h3",
        { class: "stop-name" },
        h("button", { type: "button", class: "linkish", onclick: () => onOpen(card.qid) }, card.name),
      ),
      h("p", { class: "stop-meta" }, meta, plainDesc(card.desc) ? h("span", { class: "stop-desc" }, plainDesc(card.desc)) : null),
      h(
        "p",
        { class: "stop-links" },
        h("a", { href: listenUrl(card.name, card.work), target: "_blank", rel: "noopener" },
          card.work ? `Listen: ${card.work}` : "Listen"),
        h("a", { href: wikidataUrl(card.qid), target: "_blank", rel: "noopener" }, card.qid),
      ),
    ),
  );
}

function hopRow(hop: Hop, names: Map<string, string>): HTMLElement {
  return h(
    "li",
    { class: `hop ${EDGE_CLASS[hop.type] ?? ""}` },
    h("span", { class: "hop-line", "aria-hidden": "true" }),
    h("div", { class: "hop-body" }, h("p", { class: "hop-text" }, describeHop(hop, names)), citation(hop)),
  );
}

/** The last link of a thread that ends at a genre: the artist's own genre statement. */
function genreRows(last: ArtistCard, genre: GenreEnd): HTMLElement[] {
  const statement = `${wikidataUrl(last.qid)}#P136`;
  return [
    h(
      "li",
      { class: "hop edge-genre" },
      h("span", { class: "hop-line", "aria-hidden": "true" }),
      h(
        "div",
        { class: "hop-body" },
        h("p", { class: "hop-text" }, `${last.name} plays ${genre.name}.`),
        h(
          "p",
          { class: "hop-cite is-uncited" },
          h("a", { href: statement, target: "_blank", rel: "noopener" }, "Wikidata statement"),
          " (genre, P136)",
        ),
      ),
    ),
    h(
      "li",
      { class: "stop stop-genre" },
      h("span", { class: "stop-no", "aria-hidden": "true" }),
      h("span", { class: "stop-photo", "aria-hidden": "true" }),
      h(
        "div",
        { class: "stop-body" },
        h("h3", { class: "stop-name" }, genre.name),
        h(
          "p",
          { class: "stop-meta" },
          `Genre. Wikidata tags ${genre.artists.toLocaleString()} artists in this graph with it.`,
        ),
        h(
          "p",
          { class: "stop-links" },
          h("a", { href: wikidataUrl(genre.qid), target: "_blank", rel: "noopener" }, genre.qid),
        ),
      ),
    ),
  ];
}

export function renderThread(thread: Thread, onOpen: (qid: string) => void): HTMLElement {
  const names = new Map(thread.nodes.map((n) => [n.qid, n.name]));
  const list = h("ol", { class: "thread", "aria-label": `Thread of ${thread.nodes.length} artists` });
  thread.nodes.forEach((card, i) => {
    list.append(stop(card, i, onOpen));
    const hop = thread.rels[i];
    if (hop) list.append(hopRow(hop, names));
  });
  const last = thread.nodes[thread.nodes.length - 1];
  if (thread.genre && last) list.append(...genreRows(last, thread.genre));
  return list;
}

/**
 * How each step is documented. Only influence and teacher statements can carry a
 * published reference; a band line-up or a sample is itself a record.
 */
export function evidence(thread: Thread): { cited: number; records: number; uncited: number } {
  const cited = thread.rels.filter((r) => r.cite).length;
  const records = thread.rels.filter((r) => !r.cite && (r.type === "MEMBER_OF" || r.type === "SAMPLED")).length;
  return { cited, records, uncited: thread.rels.length - cited - records };
}

export function threadSummary(thread: Thread): string {
  const hops = thread.rels.length;
  const { cited, records, uncited } = evidence(thread);
  const steps = `${hops} ${hops === 1 ? "step" : "steps"}`;
  const last = thread.nodes[thread.nodes.length - 1];
  const to = thread.genre && last ? ` to ${thread.genre.name} by way of ${last.name}` : "";
  const parts = [
    cited ? `${cited} with a published source` : "",
    records ? `${records} from line-up or track records` : "",
    uncited ? `${uncited} uncited` : "",
  ].filter(Boolean);
  return `${steps}${to}: ${parts.join(", ")}`;
}

/** Plain-text running order for a radio script or DJ notes: one stop per line, each segue with its source. */
export function setListText(thread: Thread): string {
  const names = new Map(thread.nodes.map((n) => [n.qid, n.name]));
  const lines: string[] = [];
  thread.nodes.forEach((card, i) => {
    const pick = card.work ? ` (play: ${card.work})` : "";
    lines.push(`${i + 1}. ${card.name}${pick}`);
    const hop = thread.rels[i];
    if (hop) lines.push(`   ${describeHop(hop, names)} [${hop.cite ? `Source: ${hop.cite}` : hop.type === "MEMBER_OF" || hop.type === "SAMPLED" ? "Wikidata record" : "Wikidata, no reference given"}]`);
  });
  const last = thread.nodes[thread.nodes.length - 1];
  if (thread.genre && last) lines.push(`   ${last.name} plays ${thread.genre.name}. [Wikidata]`);
  return lines.join("\n");
}

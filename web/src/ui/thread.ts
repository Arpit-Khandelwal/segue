import type { ArtistCard, Hop, Thread } from "../types";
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
    return h("p", { class: "hop-cite is-uncited" },
      h("a", { href: search, target: "_blank", rel: "noopener" }, "Wikidata track statement"), " (samples from work, P5707)");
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
  return h(
    "p",
    { class: "hop-cite is-uncited" },
    h("a", { href: statement, target: "_blank", rel: "noopener" }, "Wikidata statement"),
    hop.type === "INFLUENCED_BY" || hop.type === "STUDENT_OF" ? ", no reference given" : "",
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

export function renderThread(thread: Thread, onOpen: (qid: string) => void): HTMLElement {
  const names = new Map(thread.nodes.map((n) => [n.qid, n.name]));
  const list = h("ol", { class: "thread", "aria-label": `Thread of ${thread.nodes.length} artists` });
  thread.nodes.forEach((card, i) => {
    list.append(stop(card, i, onOpen));
    const hop = thread.rels[i];
    if (hop) list.append(hopRow(hop, names));
  });
  return list;
}

export function threadSummary(thread: Thread): string {
  const hops = thread.rels.length;
  const cited = thread.rels.filter((r) => r.cite).length;
  return `${hops} ${hops === 1 ? "step" : "steps"}, ${cited} with a cited source`;
}

/** Plain-text running order for a radio script or DJ notes: one stop per line, each segue with its source. */
export function setListText(thread: Thread): string {
  const names = new Map(thread.nodes.map((n) => [n.qid, n.name]));
  const lines: string[] = [];
  thread.nodes.forEach((card, i) => {
    const pick = card.work ? ` (play: ${card.work})` : "";
    lines.push(`${i + 1}. ${card.name}${pick}`);
    const hop = thread.rels[i];
    if (hop) lines.push(`   ${describeHop(hop, names)} [${hop.cite ? `Source: ${hop.cite}` : "Wikidata"}]`);
  });
  return lines.join("\n");
}

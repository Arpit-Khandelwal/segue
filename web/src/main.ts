import "./style.css";
import { GraphClient } from "./client";
import { EDGE_TYPES, threadQuery, type EdgeType, type ThreadOptions } from "./queries";
import type { NameEntry, Thread } from "./types";
import { $, h, clear } from "./ui/dom";
import { createPicker, type Picker } from "./ui/picker";
import { renderThread, setListText, threadSummary } from "./ui/thread";
import { renderArtist } from "./ui/artist";
import { mountConsole, type ConsoleHandle } from "./ui/console";

// Absolute, because the worker resolves relative URLs against its own script.
const GRAPH_URL = new URL(`${import.meta.env.BASE_URL}graph.json`, location.href).href;
const SCENIC_MAX_DEGREE = 25;
const ROUTES = 3;

/** Pairs offered as starting points; resolved by exact name once the graph loads. */
/** Example pairs. A third value turns on "Line of descent only" for that example. */
const EXAMPLES: [string, string, boolean?][] = [
  ["Johann Sebastian Bach", "Daft Punk"],
  ["Nadia Boulanger", "Björk"],
  ["Wolfgang Amadeus Mozart", "Björk", true],
  ["Robert Johnson", "Radiohead"],
  ["Ravi Shankar", "Nirvana"],
  ["Nina Simone", "Kendrick Lamar"],
  ["Lata Mangeshkar", "The Beatles"],
  ["Fela Kuti", "Beyoncé"],
];

const client = new GraphClient();
const byQid = new Map<string, NameEntry>();
const byName = new Map<string, NameEntry>();
let fromPicker: Picker;
let toPicker: Picker;
let routes: Thread[] = [];
let consoleHandle: ConsoleHandle | null = null;
let lastQuery: { query: string; params?: Record<string, unknown> } | null = null;

function readOptions(): ThreadOptions {
  const types = EDGE_TYPES.map((e) => e.type).filter(
    (t) => ($(`#type-${t}`) as HTMLInputElement).checked,
  ) as EdgeType[];
  return {
    types: types.length ? types : ["INFLUENCED_BY"],
    routes: ROUTES,
    maxDegree: ($("#opt-scenic") as HTMLInputElement).checked ? SCENIC_MAX_DEGREE : null,
    citedOnly: ($("#opt-cited") as HTMLInputElement).checked,
    lineage: ($("#opt-lineage") as HTMLInputElement).checked,
    before: ($("#opt-era") as HTMLInputElement).checked ? eraYear() : null,
  };
}

function eraYear(): number {
  const year = Number(($("#opt-era-year") as HTMLInputElement).value);
  return Number.isFinite(year) && year > 0 ? Math.round(year) : 1980;
}

function showQuery(title: string, query: string, ms: number, params?: Record<string, unknown>): void {
  $("#query-title").textContent = title;
  $("#query-text").textContent = query;
  $("#query-params").textContent = params ? `params ${JSON.stringify(params)}` : "";
  $("#query-time").textContent = `${ms.toFixed(1)} ms in Relate (WebAssembly), measured by the engine`;
  lastQuery = { query, params };
  $("#query-edit").hidden = false;
}

function selectTab(id: string): void {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((t) => {
    const on = t.dataset.tab === id;
    t.setAttribute("aria-selected", String(on));
    $(`#${t.dataset.tab}`).hidden = !on;
  });
}

function showRoute(index: number): void {
  const out = $("#thread-out");
  clear(out);
  const thread = routes[index];
  const tabs = h(
    "div",
    { class: "route-tabs", role: "tablist", "aria-label": "Alternative routes" },
    ...routes.map((r, i) =>
      h(
        "button",
        {
          type: "button",
          role: "tab",
          class: i === index ? "route-tab is-on" : "route-tab",
          "aria-selected": String(i === index),
          onclick: () => showRoute(i),
        },
        `Route ${i + 1}`,
        h("span", { class: "route-len" }, `${r.rels.length} steps`),
      ),
    ),
  );
  out.append(
    routes.length > 1 ? tabs : h("span"),
    h(
      "div",
      { class: "thread-bar" },
      h("p", { class: "thread-summary" }, threadSummary(thread)),
      h(
        "button",
        {
          type: "button",
          class: "btn-small",
          onclick: async (e: Event) => {
            const btn = e.currentTarget as HTMLButtonElement;
            try {
              await navigator.clipboard.writeText(`${setListText(thread)}\n\n${location.href}`);
              btn.textContent = "Copied set list";
            } catch {
              btn.textContent = "Copy failed: select the text instead";
            }
          },
        },
        "Copy as set list",
      ),
    ),
    renderThread(thread, openArtist),
  );
}

async function findThread(): Promise<void> {
  const from = fromPicker.value();
  const to = toPicker.value();
  const out = $("#thread-out");
  if (!from || !to) {
    clear(out);
    out.append(h("p", { class: "error" }, "Pick both artists from the suggestions, then find the thread."));
    (!from ? fromPicker : toPicker).focus();
    return;
  }
  if (from.qid === to.qid) {
    clear(out);
    out.append(h("p", { class: "error" }, "Those are the same artist. Pick two different ones."));
    return;
  }
  history.replaceState(null, "", `?from=${from.qid}&to=${to.qid}`);
  const opts = readOptions();
  const query = threadQuery(opts);
  const params: Record<string, unknown> = { from: from.qid, to: to.qid };
  if (opts.maxDegree !== null) params.maxDegree = opts.maxDegree;
  if (opts.before !== null) params.before = opts.before;
  clear(out);
  out.append(h("p", { class: "muted" }, "Walking the graph…"));
  const result = await client.query(query, params);
  showQuery("The thread: shortest documented paths", query, result.elapsedMs, params);
  clear(out);
  if (result.error) {
    out.append(h("p", { class: "error" }, `Relate could not run this query: ${result.error}`));
    return;
  }
  routes = result.rows as unknown as Thread[];
  if (!routes.length) {
    out.append(
      h(
        "p",
        { class: "empty" },
        opts.lineage
          ? `No line of descent from ${from.name} to ${to.name} within 12 steps. Try swapping them, or turn off “Line of descent only”.`
          : `No documented thread within 12 steps with these rules. Segue would rather say so than guess. Loosen a rule (scenic route, cited only, era) or add relationship types.`,
      ),
    );
    return;
  }
  showRoute(0);
  $("#results").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}

function openArtist(qid: string): void {
  const dialog = $("#artist-dialog") as HTMLDialogElement;
  const body = $("#artist-body");
  if (!dialog.open) dialog.showModal();
  void renderArtist(client, qid, body, {
    open: openArtist,
    threadFrom: (q) => {
      const entry = byQid.get(q);
      if (entry) fromPicker.set(entry);
      dialog.close();
      toPicker.focus();
    },
    showQuery,
  });
}

function mountExamples(): void {
  const list = $("#examples");
  for (const [a, b, lineage = false] of EXAMPLES) {
    const from = byName.get(a);
    const to = byName.get(b);
    if (!from || !to) continue;
    list.append(
      h(
        "li",
        {},
        h(
          "button",
          {
            type: "button",
            class: "example",
            onclick: () => {
              fromPicker.set(from);
              toPicker.set(to);
              ($("#opt-lineage") as HTMLInputElement).checked = lineage;
              void findThread();
            },
          },
          lineage ? `${a} to ${b}, line of descent` : `${a} to ${b}`,
        ),
      ),
    );
  }
}

function mountTabs(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((tab) =>
    tab.addEventListener("click", () => selectTab(tab.dataset.tab ?? "tab-thread")),
  );
  $("#query-edit").addEventListener("click", () => {
    if (!lastQuery || !consoleHandle) return;
    ($("#artist-dialog") as HTMLDialogElement).close();
    selectTab("console");
    consoleHandle.load(lastQuery.query, lastQuery.params);
    $("#console").scrollIntoView({ block: "start" });
  });
}

async function boot(): Promise<void> {
  const bar = $("#load-bar");
  const stage = $("#load-stage");
  try {
    const { names, artists, rels } = await client.load(GRAPH_URL, (s, done, total) => {
      stage.textContent = s;
      bar.style.transform = `scaleX(${total ? done / total : 0})`;
    });
    client.onProgress = () => undefined; // genre loading continues quietly in the worker
    for (const entry of names) {
      byQid.set(entry.qid, entry);
      if (!byName.has(entry.name)) byName.set(entry.name, entry);
    }
    $("#load").hidden = true;
    $("#app").removeAttribute("aria-busy");
    $("#graph-size").textContent = `${artists.toLocaleString()} artists and bands, ${rels.toLocaleString()} relationships`;
    fromPicker = createPicker($("#from") as HTMLInputElement, names, () => toPicker.focus());
    toPicker = createPicker($("#to") as HTMLInputElement, names, () => void findThread());
    mountExamples();
    consoleHandle = mountConsole(client, $("#console"));

    const params = new URLSearchParams(location.search);
    const from = byQid.get(params.get("from") ?? "");
    const to = byQid.get(params.get("to") ?? "");
    if (from && to) {
      fromPicker.set(from);
      toPicker.set(to);
      void findThread();
    }
  } catch (err) {
    stage.textContent = `The graph did not load: ${err instanceof Error ? err.message : String(err)}. Reload the page to try again.`;
    stage.classList.add("error");
  }
}

$("#thread-form").addEventListener("submit", (e) => {
  e.preventDefault();
  void findThread();
});
$("#artist-close").addEventListener("click", () => ($("#artist-dialog") as HTMLDialogElement).close());
mountTabs();
void boot();

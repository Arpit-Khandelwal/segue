import "./style.css";
import { GraphClient } from "./client";
import { EDGE_TYPES, GENRE_DESTINATIONS, genreThreadQuery, threadQuery, type EdgeType, type ThreadOptions } from "./queries";
import type { NameEntry, Thread } from "./types";
import { $, h, clear } from "./ui/dom";
import { createPicker, type Picker } from "./ui/picker";
import { evidence, renderThread, setListText, threadSummary } from "./ui/thread";
import { renderArtist } from "./ui/artist";
import { mountConsole, type ConsoleHandle } from "./ui/console";
import { installGlobalTelemetry, sinceStart, track } from "./telemetry";

// Absolute, because the worker resolves relative URLs against its own script.
const GRAPH_URL = new URL(`${import.meta.env.BASE_URL}graph.json`, location.href).href;
const SCENIC_MAX_DEGREE = 25;
const ROUTES = 3;

/**
 * Example threads, resolved by exact name once the graph loads. The destination may
 * be a genre. `lineage` turns on "Line of descent only" for that example.
 */
const EXAMPLES: { from: string; to: string; lineage?: boolean }[] = [
  { from: "Johann Sebastian Bach", to: "techno" },
  { from: "Johann Sebastian Bach", to: "Daft Punk" },
  { from: "Wolfgang Amadeus Mozart", to: "Björk", lineage: true },
  { from: "Jascha Heifetz", to: "Itzhak Perlman" },
  { from: "Luciano Pavarotti", to: "Queen" },
  { from: "Ravi Shankar", to: "Nirvana" },
  { from: "Nina Simone", to: "Kendrick Lamar" },
  { from: "Lata Mangeshkar", to: "The Beatles" },
  { from: "Fela Kuti", to: "Beyoncé" },
];
/** Runs by itself on a first visit, so the page opens on an answer. */
const OPENING = EXAMPLES[0];

const client = new GraphClient();
const byQid = new Map<string, NameEntry>();
const byName = new Map<string, NameEntry>();
const genreByName = new Map<string, NameEntry>();
let fromPicker: Picker;
let toPicker: Picker;
let routes: Thread[] = [];
let consoleHandle: ConsoleHandle | null = null;
let lastQuery: { query: string; params?: Record<string, unknown> } | null = null;
/** Where the next thread request came from, for analytics. */
type Origin = "form" | "example" | "opening" | "link" | "artist";
let nextOrigin: Origin = "form";
let answered = false;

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
  track("tab_view", { tab: id });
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
          onclick: () => {
            track("route_switch", { route: i + 1, steps: r.rels.length });
            showRoute(i);
          },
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
              track("set_list_copy", { steps: thread.rels.length, to_genre: Boolean(thread.genre) });
            } catch {
              btn.textContent = "Copy failed: select the text instead";
              track("set_list_copy_failed");
            }
          },
        },
        "Copy as set list",
      ),
    ),
    renderThread(thread, openArtist),
  );
}

async function findThread(scroll = true): Promise<void> {
  const origin = nextOrigin;
  nextOrigin = "form";
  const from = fromPicker.value();
  const to = toPicker.value();
  const out = $("#thread-out");
  if (!from || !to) {
    clear(out);
    out.append(h("p", { class: "error" }, "Pick both artists from the suggestions, then find the thread."));
    track("thread_incomplete", { missing: !from ? "from" : "to", typed_length: ($(!from ? "#from" : "#to") as HTMLInputElement).value.trim().length });
    (!from ? fromPicker : toPicker).focus();
    return;
  }
  if (from.qid === to.qid) {
    clear(out);
    out.append(h("p", { class: "error" }, "Those are the same artist. Pick two different ones."));
    return;
  }
  if (from.kind === "genre") {
    clear(out);
    out.append(h("p", { class: "error" }, "A thread starts at an artist. A genre can only be the destination."));
    return;
  }
  history.replaceState(null, "", `?from=${from.qid}&to=${to.qid}`);
  const toGenre = to.kind === "genre";
  const opts = readOptions();
  const query = toGenre ? genreThreadQuery(opts) : threadQuery(opts);
  const params: Record<string, unknown> = { from: from.qid, to: to.qid };
  if (opts.maxDegree !== null) params.maxDegree = opts.maxDegree;
  if (opts.before !== null) params.before = opts.before;
  clear(out);
  out.append(h("p", { class: "muted" }, "Walking the graph…"));
  const result = await client.query(query, params);
  const asked = {
    origin,
    from_qid: from.qid,
    from_name: from.name,
    to_qid: to.qid,
    to_name: to.name,
    to_kind: to.kind,
    types: opts.types.length,
    scenic: opts.maxDegree !== null,
    no_uncited: opts.citedOnly,
    lineage: opts.lineage,
    before: opts.before,
    engine_ms: result.elapsedMs,
    round_trip_ms: result.roundTripMs,
  };
  showQuery(
    toGenre ? `The thread to a genre: shortest paths to its ${GENRE_DESTINATIONS} best-known artists` : "The thread: shortest documented paths",
    query,
    result.elapsedMs,
    params,
  );
  clear(out);
  if (result.error) {
    out.append(h("p", { class: "error" }, `Relate could not run this query: ${result.error}`));
    track("thread_error", { ...asked, error: result.error });
    return;
  }
  routes = result.rows as unknown as Thread[];
  if (!routes.length) track("thread_none", asked);
  if (!routes.length) {
    const what = toGenre ? `an artist who plays ${to.name}` : to.name;
    out.append(
      h(
        "p",
        { class: "empty" },
        opts.lineage
          ? `No line of descent from ${from.name} to ${what} within 12 steps. ${toGenre ? "Turn" : "Try swapping them, or turn"} off “Line of descent only”.`
          : `No documented thread within 12 steps with these rules. Segue would rather say so than guess. Loosen a rule (scenic route, no uncited claims, era) or add relationship types.`,
      ),
    );
    return;
  }
  const best = evidence(routes[0]);
  track("thread_found", {
    ...asked,
    routes: routes.length,
    steps: routes[0].rels.length,
    cited: best.cited,
    records: best.records,
    uncited: best.uncited,
    via: routes[0].nodes[routes[0].nodes.length - 1]?.name,
  });
  if (!answered) {
    answered = true;
    track("first_answer", { ms_since_load: sinceStart(), origin });
  }
  showRoute(0);
  if (scroll) $("#results").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
}

function openArtist(qid: string): void {
  track("artist_open", { qid, name: byQid.get(qid)?.name });
  const dialog = $("#artist-dialog") as HTMLDialogElement;
  const body = $("#artist-body");
  if (!dialog.open) dialog.showModal();
  void renderArtist(client, qid, body, {
    open: openArtist,
    threadFrom: (q) => {
      const entry = byQid.get(q);
      if (entry) fromPicker.set(entry);
      track("artist_start_thread", { qid, name: entry?.name });
      dialog.close();
      toPicker.focus();
    },
    showQuery,
  });
}

function resolveExample(example: (typeof EXAMPLES)[number]): { from: NameEntry; to: NameEntry } | null {
  const from = byName.get(example.from);
  const to = byName.get(example.to) ?? genreByName.get(example.to);
  return from && to ? { from, to } : null;
}

function runExample(example: (typeof EXAMPLES)[number], scroll = true, origin: Origin = "example"): void {
  const pair = resolveExample(example);
  if (!pair) return;
  if (origin === "example") track("example_click", { from: example.from, to: example.to, lineage: example.lineage });
  nextOrigin = origin;
  fromPicker.set(pair.from);
  toPicker.set(pair.to);
  ($("#opt-lineage") as HTMLInputElement).checked = example.lineage ?? false;
  void findThread(scroll);
}

function mountExamples(): void {
  const list = $("#examples");
  for (const example of EXAMPLES) {
    if (!resolveExample(example)) continue;
    const label = `${example.from} to ${example.to}${example.lineage ? ", line of descent" : ""}`;
    list.append(
      h("li", {}, h("button", { type: "button", class: "example", onclick: () => runExample(example) }, label)),
    );
  }
}

function mountTabs(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((tab) =>
    tab.addEventListener("click", () => selectTab(tab.dataset.tab ?? "tab-thread")),
  );
  $("#query-edit").addEventListener("click", () => {
    if (!lastQuery || !consoleHandle) return;
    track("query_edit_open", { title: $("#query-title").textContent });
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
    const { names, genres, artists, rels } = await client.load(GRAPH_URL, (s, done, total) => {
      stage.textContent = s;
      bar.style.transform = `scaleX(${total ? done / total : 0})`;
    });
    client.onProgress = () => undefined; // genre loading continues quietly in the worker
    track("graph_loaded", {
      ms_since_load: sinceStart(),
      artists,
      rels,
      cores: navigator.hardwareConcurrency,
      memory_gb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    });
    for (const entry of names) {
      byQid.set(entry.qid, entry);
      if (!byName.has(entry.name)) byName.set(entry.name, entry);
    }
    for (const genre of genres) {
      byQid.set(genre.qid, genre);
      genreByName.set(genre.name, genre);
    }
    $("#load").hidden = true;
    $("#app").removeAttribute("aria-busy");
    $("#graph-size").textContent = `${artists.toLocaleString()} artists and bands, ${rels.toLocaleString()} relationships`;
    fromPicker = createPicker($("#from") as HTMLInputElement, names, (e) => {
      track("pick", { field: "from", qid: e.qid, name: e.name, kind: e.kind });
      toPicker.focus();
    });
    toPicker = createPicker($("#to") as HTMLInputElement, names, (e) => {
      track("pick", { field: "to", qid: e.qid, name: e.name, kind: e.kind });
      void findThread();
    }, genres);
    mountExamples();
    consoleHandle = mountConsole(client, $("#console"));

    const params = new URLSearchParams(location.search);
    const from = byQid.get(params.get("from") ?? "");
    const to = byQid.get(params.get("to") ?? "");
    if (from && to) {
      fromPicker.set(from);
      toPicker.set(to);
      nextOrigin = "link";
      track("shared_link_open", { from: from.name, to: to.name });
      void findThread();
    } else {
      // A first visit opens on the question Segue was built to answer, without scrolling the page.
      runExample(OPENING, false, "opening");
    }
  } catch (err) {
    track("graph_load_failed", { message: err instanceof Error ? err.message : String(err), ms_since_load: sinceStart() });
    stage.textContent = `The graph did not load: ${err instanceof Error ? err.message : String(err)}. Reload the page to try again.`;
    stage.classList.add("error");
  }
}

$("#thread-form").addEventListener("submit", (e) => {
  e.preventDefault();
  void findThread();
});
document.querySelectorAll<HTMLInputElement>(".rules input").forEach((input) =>
  input.addEventListener("change", () =>
    track("rule_toggle", { rule: input.id, on: input.type === "checkbox" ? input.checked : null, value: input.type === "number" ? Number(input.value) : null }),
  ),
);
$("#artist-close").addEventListener("click", () => ($("#artist-dialog") as HTMLDialogElement).close());
installGlobalTelemetry();
mountTabs();
void boot();

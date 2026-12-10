import type { GraphClient } from "../client";
import { CONSOLE_EXAMPLES } from "../queries";
import { h, clear } from "./dom";

const MAX_ROWS = 200;

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function mountConsole(client: GraphClient, root: HTMLElement): void {
  const editor = h("textarea", {
    id: "cypher-input",
    class: "cypher-input",
    rows: 8,
    spellcheck: "false",
    "aria-label": "Cypher query",
  }) as HTMLTextAreaElement;
  editor.value = CONSOLE_EXAMPLES[0].query;
  const output = h("div", { class: "console-out", "aria-live": "polite" });
  const status = h("p", { class: "console-status muted" });

  const run = async () => {
    status.textContent = "Running…";
    const result = await client.query(editor.value);
    clear(output);
    if (result.error) {
      status.textContent = "";
      output.append(h("pre", { class: "error" }, result.error));
      return;
    }
    const rows = result.rows.slice(0, MAX_ROWS);
    const cols = result.columns ?? Object.keys(rows[0] ?? {});
    status.textContent = `${result.rows.length} ${result.rows.length === 1 ? "row" : "rows"} in ${result.elapsedMs.toFixed(1)} ms, in this browser tab`;
    if (!rows.length) return;
    output.append(
      h(
        "table",
        { class: "result-table" },
        h("thead", {}, h("tr", {}, ...cols.map((c) => h("th", {}, c)))),
        h("tbody", {}, ...rows.map((r) => h("tr", {}, ...cols.map((c) => h("td", {}, cell(r[c])))))),
      ),
    );
  };

  editor.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void run();
    }
  });

  root.append(
    h(
      "div",
      { class: "console-grid" },
      h(
        "div",
        {},
        h("label", { for: "cypher-input", class: "field-label" }, "Cypher, run by Relate inside this tab"),
        editor,
        h(
          "p",
          { class: "console-actions" },
          h("button", { type: "button", class: "btn", onclick: () => void run() }, "Run query"),
          h("span", { class: "muted small" }, "or press Ctrl/⌘ + Enter"),
        ),
        status,
      ),
      h(
        "aside",
        { class: "examples" },
        h("h3", {}, "Try one"),
        h(
          "ul",
          {},
          ...CONSOLE_EXAMPLES.map((ex) =>
            h(
              "li",
              {},
              h(
                "button",
                {
                  type: "button",
                  class: "linkish",
                  onclick: () => {
                    editor.value = ex.query;
                    void run();
                  },
                },
                ex.label,
              ),
            ),
          ),
        ),
      ),
    ),
    output,
  );
}

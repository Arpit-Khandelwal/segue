import type { GraphClient } from "../client";
import { CONSOLE_EXAMPLES } from "../queries";
import { h, clear } from "./dom";
import { track } from "../telemetry";

const MAX_ROWS = 200;

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export interface ConsoleHandle {
  /** Put a query (and its parameters) in the editor, ready to change and run. */
  load: (query: string, params?: Record<string, unknown>) => void;
}

function parseParams(text: string): Record<string, unknown> | string {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    return "Parameters must be a JSON object, like {\"qid\": \"Q1339\"}.";
  } catch {
    return "Parameters are not valid JSON. Use double quotes, like {\"qid\": \"Q1339\"}.";
  }
}

export function mountConsole(client: GraphClient, root: HTMLElement): ConsoleHandle {
  const editor = h("textarea", {
    id: "cypher-input",
    class: "cypher-input",
    rows: 8,
    spellcheck: "false",
    "aria-label": "Cypher query",
  }) as HTMLTextAreaElement;
  editor.value = CONSOLE_EXAMPLES[0].query;
  const paramsInput = h("input", {
    id: "cypher-params",
    class: "cypher-params",
    type: "text",
    spellcheck: "false",
    placeholder: '{"qid": "Q1339"}',
  }) as HTMLInputElement;
  const output = h("div", { class: "console-out", "aria-live": "polite" });
  const status = h("p", { class: "console-status muted" });
  const runBtn = h("button", { type: "button", class: "btn" }, "Run query") as HTMLButtonElement;
  const stopBtn = h("button", { type: "button", class: "btn-small", hidden: true }, "Stop") as HTMLButtonElement;

  const run = async () => {
    const params = parseParams(paramsInput.value);
    clear(output);
    if (typeof params === "string") {
      output.append(h("pre", { class: "error" }, params));
      return;
    }
    status.textContent = "Running…";
    runBtn.disabled = true;
    stopBtn.hidden = false;
    // Visitor-typed Cypher runs read-only: Relate refuses any write instead of applying it.
    const result = await client.query(editor.value, params, true);
    // The query text stays in the tab: only its size, shape and outcome are recorded.
    const shape = {
      length: editor.value.length,
      has_params: Boolean(paramsInput.value.trim()),
      shortest: /\bSHORTEST\b/i.test(editor.value),
      vector_search: /\bSEARCH\b/i.test(editor.value),
      engine_ms: result.elapsedMs,
    };
    runBtn.disabled = false;
    stopBtn.hidden = true;
    clear(output);
    if (result.error) {
      status.textContent = "";
      const readOnly = /read access mode/i.test(result.error);
      const kind = readOnly || /read.?only/i.test(result.error) ? "write_refused" : /timed? ?out|timeout/i.test(result.error) ? "timeout" : /Stopped/.test(result.error) ? "stopped" : /syntax|semantic/i.test(result.error) ? "invalid" : "other";
      track("console_run", { ...shape, outcome: kind });
      output.append(
        h("pre", { class: "error" }, readOnly ? `This console is read-only, so Relate refused the write.\n${result.error}` : result.error),
      );
      return;
    }
    track("console_run", { ...shape, outcome: "rows", rows: result.rows.length });
    const rows = result.rows.slice(0, MAX_ROWS);
    const cols = result.columns ?? Object.keys(rows[0] ?? {});
    const split = result.planMs != null && result.executeMs != null ? ` (plan ${result.planMs.toFixed(1)}, execute ${result.executeMs.toFixed(1)})` : "";
    status.textContent = `${result.rows.length} ${result.rows.length === 1 ? "row" : "rows"} in ${result.elapsedMs.toFixed(1)} ms${split}, Relate running in this browser tab`;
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
        h("label", { for: "cypher-params", class: "field-label params-label" }, "Parameters (JSON, optional)"),
        paramsInput,
        h(
          "p",
          { class: "console-actions" },
          runBtn,
          stopBtn,
          h("span", { class: "muted small" }, "or press Ctrl/⌘ + Enter. Read-only, with an 8 second limit."),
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
                    track("console_example", { label: ex.label });
                    editor.value = ex.query;
                    paramsInput.value = "";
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
  runBtn.addEventListener("click", () => void run());
  stopBtn.addEventListener("click", () => {
    status.textContent = "Stopping…";
    track("console_stop");
    void client.restart().then(() => {
      status.textContent = "Stopped. The graph is reloaded and ready.";
    });
  });

  return {
    load: (query, params) => {
      editor.value = query;
      paramsInput.value = params ? JSON.stringify(params) : "";
      clear(output);
      status.textContent = "Change anything, then run it.";
      editor.focus();
    },
  };
}

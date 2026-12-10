import type { NameEntry } from "../types";
import { h, clear } from "./dom";

const MAX_SUGGESTIONS = 8;
const MAX_GENRES = 2;

function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export interface Picker {
  value(): NameEntry | null;
  set(entry: NameEntry | null): void;
  focus(): void;
}

function meta(entry: NameEntry): string {
  if (entry.kind === "genre") return `genre, ${entry.artists ?? 0} artists`;
  if (entry.kind === "group") return "band";
  return entry.born ? String(entry.born) : "";
}

/**
 * An accessible combobox over the artist names. Matching runs in JS over a
 * prebuilt index; better-known artists (more Wikipedia sitelinks) rank first.
 * With `genres`, up to two matching genres lead the list, so a thread can end
 * at a genre ("techno") as well as at an artist.
 */
export function createPicker(
  input: HTMLInputElement,
  names: NameEntry[],
  onPick: (entry: NameEntry) => void,
  genres: NameEntry[] = [],
): Picker {
  const folded = names.map((n) => ({ entry: n, key: fold(n.name) }));
  const foldedGenres = [...genres]
    .sort((a, b) => (b.artists ?? 0) - (a.artists ?? 0))
    .map((g) => ({ entry: g, key: fold(g.name) }));
  const list = h("ul", { class: "suggest", role: "listbox", id: `${input.id}-list` });
  input.after(list);
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");

  let picked: NameEntry | null = null;
  let options: NameEntry[] = [];
  let active = -1;

  const close = () => {
    clear(list);
    options = [];
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  const choose = (entry: NameEntry) => {
    picked = entry;
    input.value = entry.name;
    close();
    onPick(entry);
  };

  const render = () => {
    clear(list);
    options.forEach((entry, i) => {
      const id = `${input.id}-opt-${i}`;
      const li = h(
        "li",
        { id, role: "option", class: i === active ? "is-active" : "", "aria-selected": String(i === active) },
        h("span", { class: "suggest-name" }, entry.name),
        h("span", { class: "suggest-meta" }, meta(entry)),
      );
      li.addEventListener("mousedown", (e) => {
        e.preventDefault();
        choose(entry);
      });
      list.append(li);
    });
    input.setAttribute("aria-expanded", options.length ? "true" : "false");
    if (active >= 0) input.setAttribute("aria-activedescendant", `${input.id}-opt-${active}`);
  };

  input.addEventListener("input", () => {
    picked = null;
    const q = fold(input.value.trim());
    if (q.length < 2) return close();
    const starts: NameEntry[] = [];
    const contains: NameEntry[] = [];
    for (const { entry, key } of folded) {
      if (key.startsWith(q) || key.includes(` ${q}`)) starts.push(entry);
      else if (key.includes(q)) contains.push(entry);
      if (starts.length >= MAX_SUGGESTIONS) break;
    }
    const genreHits = foldedGenres
      .filter(({ key }) => key.startsWith(q) || key.includes(` ${q}`))
      .slice(0, MAX_GENRES)
      .map(({ entry }) => entry);
    options = [...genreHits, ...starts, ...contains].slice(0, MAX_SUGGESTIONS);
    active = options.length ? 0 : -1;
    render();
  });

  input.addEventListener("keydown", (e) => {
    if (!options.length) return;
    if (e.key === "ArrowDown") active = (active + 1) % options.length;
    else if (e.key === "ArrowUp") active = (active - 1 + options.length) % options.length;
    else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      return choose(options[active]);
    } else if (e.key === "Escape") return close();
    else return;
    e.preventDefault();
    render();
  });
  input.addEventListener("blur", () => setTimeout(close, 120));

  return {
    value: () => picked,
    set: (entry) => {
      picked = entry;
      input.value = entry ? entry.name : "";
    },
    focus: () => input.focus(),
  };
}

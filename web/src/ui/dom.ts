// Tiny DOM helpers. All text goes in through textContent, never innerHTML.

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | EventListener | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "class") {
      el.className = String(value);
    } else {
      el.setAttribute(key, value === true ? "" : String(value));
    }
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(el: Element): void {
  el.replaceChildren();
}

export function $(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`Missing element ${selector}`);
  return el;
}

export function commonsThumb(file: string | null | undefined, width = 240): string | null {
  if (!file) return null;
  return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=${width}`;
}

export function lifespan(born: number | null | undefined, died: number | null | undefined, kind: string): string {
  const fmt = (y: number) => (y < 0 ? `${-y} BC` : String(y));
  if (born == null) return "";
  if (kind === "group") return `formed ${fmt(born)}`;
  return died != null ? `${fmt(born)}–${fmt(died)}` : `born ${fmt(born)}`;
}

export function wikidataUrl(qid: string): string {
  return `https://www.wikidata.org/wiki/${encodeURIComponent(qid)}`;
}

export function listenUrl(name: string, work?: string | null): string {
  const q = work ? `${name} ${work}` : name;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}

/** Wikidata descriptions often end in "(1685–1750)"; the card already shows the years. */
export function plainDesc(desc: string | null | undefined): string {
  return (desc ?? "").replace(/\s*\([^)]*\d{3,4}[^)]*\)\s*$/, "");
}

// Product analytics: what visitors ask Segue and how the engine answers.
//
// The domain's Google tag (GA4, injected by Cloudflare's tag gateway) already loads on
// the live site and sends page views; this module only adds events to its queue. It
// never configures the tag, so page views are not counted twice. Where no tag loads
// (localhost, the GitHub Pages mirror), events sit in an unused array and go nowhere.
//
// What is sent: artist and genre names and Wikidata IDs, which rules were on, step
// counts, Relate's timings, clicks and errors. Never the text typed into the Cypher
// console. Queries themselves always run in this tab.

type Value = string | number | boolean | null | undefined;
export type Props = Record<string, Value>;

declare global {
  interface Window {
    dataLayer?: unknown[];
  }
}

const MAX_TEXT = 100; // GA4 drops parameter values longer than 100 characters

function gtag(..._args: unknown[]): void {
  // gtag.js reads the `arguments` object itself, not an array copy of it.
  // eslint-disable-next-line prefer-rest-params
  (window.dataLayer ??= []).push(arguments);
}

function clean(props: Props): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined) continue;
    if (typeof value === "boolean") out[key] = value ? 1 : 0;
    else if (typeof value === "number") out[key] = Number.isFinite(value) ? Math.round(value * 10) / 10 : 0;
    else out[key] = value.slice(0, MAX_TEXT);
  }
  return out;
}

/** Record one event. Telemetry must never break the app, so every failure is swallowed. */
export function track(name: string, props: Props = {}): void {
  try {
    gtag("event", name, clean(props));
  } catch {
    // analytics is best effort
  }
}

/** Milliseconds since the page started loading. */
export function sinceStart(): number {
  return performance.now();
}

function linkKind(a: HTMLAnchorElement): string {
  const text = a.textContent ?? "";
  if (a.closest(".hop-cite")) return "source";
  if (text.startsWith("Listen")) return "listen";
  if (a.hostname.endsWith("wikidata.org")) return "wikidata";
  if (a.hostname === "github.com") return "github";
  return "other";
}

/** Outbound clicks, uncaught errors and how long the visit lasted. */
export function installGlobalTelemetry(): void {
  document.addEventListener(
    "click",
    (e) => {
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.origin === location.origin) return;
      track("outbound_click", { kind: linkKind(a), host: a.hostname, text: a.textContent?.trim() });
    },
    { capture: true },
  );
  window.addEventListener("error", (e) => {
    track("app_error", { where: "window", message: e.message, file: e.filename?.split("/").pop(), line: e.lineno });
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
    track("app_error", { where: "promise", message: reason });
  });
  // Sent each time the page is hidden, so a visitor who comes back is counted again
  // with the longer total; the largest value per session is the visit length.
  let lastSent = -1;
  const leave = () => {
    const seconds = Math.round(sinceStart() / 1000);
    if (seconds === lastSent) return;
    lastSent = seconds;
    track("visit_end", { seconds });
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leave();
  });
  window.addEventListener("pagehide", leave);
}

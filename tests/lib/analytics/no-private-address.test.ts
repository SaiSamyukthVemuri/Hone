import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { guardBrowserEvent } from "@/lib/analytics/client-boundary";
import { redactVercelAnalyticsUrl } from "@/lib/analytics/vercel-url-redaction";
import { scrubBreadcrumb, scrubErrorEvent, scrubSpan, scrubTransactionEvent } from "@/lib/observability/sentry-scrub";

const APP = path.resolve(__dirname, "../../../app");
const HOST = "https://hone.care";
const PLAIN_WORDS = new Set(["case", "view", "source", "kind", "path"]);

const UUID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const TOKEN = "vK3xR9mQ2pLw8sTz4nBy6cHd1fGj5aEu7oXiWqYrNkM";
const STUDIO = "silver-birch-electrolysis";
const QUERY = "?client=5f0c1b9e-2f64-4c3a-9d0e-8a1b7c6d5e4f&email=jordan.sample%40example.test&t=Zk7tokenInTheQuery99&name=Jordan%20Sample#note-jordan";
const PRIVATE = [UUID, TOKEN, STUDIO, "5f0c1b9e", "jordan", "example.test", "Zk7tokenInTheQuery99", "?", "client="];

const files = readdirSync(APP, { recursive: true }).map(String);
const routes = [...new Set(files.filter((f) => /(^|\/)(page\.tsx|route\.ts)$/.test(f)).map((f) => path.dirname(f)))]
  .map((d) => d.split("/").filter((s) => !/^\(.*\)$/.test(s)))
  .filter((parts) => parts.some((s) => s.startsWith("[")) && parts[0] !== "ingest");

function filled(parts: string[]): string {
  return "/" + parts.map((s) => {
    const name = /^\[(.+)\]$/.exec(s)?.[1];
    if (!name) return s;
    if (PLAIN_WORDS.has(name)) return "plain-word";
    return name === "slug" ? STUDIO : name === "token" ? TOKEN : UUID;
  }).join("/");
}

const cases = routes.map((parts) => ["/" + parts.join("/"), filled(parts)] as const);

function expectClean(sent: unknown) {
  const text = decodeURIComponent(JSON.stringify(sent) ?? "").toLowerCase();
  for (const secret of PRIVATE) expect(text, secret).not.toContain(secret.toLowerCase());
}

describe("an address with ids, tokens or a query never leaves for an analytics or monitoring service", () => {
  it("covers client, chart, portal and booking addresses", () => {
    expect(cases.map(([route]) => route)).toEqual(expect.arrayContaining([
      "/clients/[id]", "/clients/[id]/sessions/[sessionId]", "/portal/verify/[token]", "/portal/documents/[kind]/[id]", "/book/[slug]", "/manage/[token]",
    ]));
  });

  it.each(cases)("%s", (_route, address) => {
    vi.stubEnv("NODE_ENV", "production");
    const url = HOST + address + QUERY;
    const local = address + QUERY;

    expect(guardBrowserEvent({ event: "$pageview", properties: { $current_url: url } })).toBeNull();
    expectClean(guardBrowserEvent({ event: "$pageview", properties: { $current_url: HOST + "/pricing", $referrer: url, attr__href: local } }));
    expectClean(redactVercelAnalyticsUrl(url));

    const span = () => ({
      op: "http.client", description: `GET ${url}`,
      data: { url, "http.url": url, "url.full": url, "http.target": local, "url.path": address, "url.query": QUERY, "http.request.header.referer": url },
    });
    expectClean(scrubSpan(span()));
    expectClean(scrubTransactionEvent({
      type: "transaction", transaction: `GET ${local}`, request: { url, query_string: QUERY.slice(1) },
      contexts: { trace: { trace_id: "a", span_id: "b", ...span() } }, spans: [{ ...span() } as never],
    }));
    expectClean(scrubErrorEvent({
      type: undefined, transaction: local, request: { url, headers: { referer: url } },
      exception: { values: [{ type: "Error", value: `Failed to load ${url}` }] },
      breadcrumbs: [{ category: "navigation", data: { from: local, to: local } }, { category: "fetch", data: { url, method: "GET" } }],
    }));
    expectClean(scrubBreadcrumb({ category: "navigation", data: { from: local, to: url } }));
    vi.unstubAllEnvs();
  });
});

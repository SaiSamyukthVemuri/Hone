import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { TOKEN_ROUTE_PREFIXES } from "@/lib/security/token-routes";

// A token route's URL is a bearer credential, so no file under a token route may load analytics: a captured pageview
// or referrer would carry the credential. The prefixes come from the registry, so a new token route is covered at once.
const ANALYTICS_IMPORT = /from\s+["'](?:posthog-js|posthog-node|@vercel\/analytics[^"']*|@\/lib\/analytics[^"']*|@\/lib\/posthog-server)["']/;

/** "app/(public)/cancel/[token]/page.tsx" -> "/cancel/[token]/page.tsx": route groups are not URL segments. */
const routeOf = (file: string) => "/" + file.split(sep).slice(1).filter((s) => !/^\(.*\)$/.test(s)).join("/");

function tokenRouteAnalyticsFaults(files: ReadonlyArray<readonly [path: string, source: string]>) {
  const scanned = new Map<string, number>(TOKEN_ROUTE_PREFIXES.map((p) => [p, 0]));
  const faults: string[] = [];
  for (const [path, source] of files) {
    const prefix = TOKEN_ROUTE_PREFIXES.find((p) => routeOf(path).startsWith(`${p}/`));
    if (!prefix) continue;
    scanned.set(prefix, scanned.get(prefix)! + 1);
    if (ANALYTICS_IMPORT.test(source)) faults.push(`${path} is under token route ${prefix} and imports analytics`);
  }
  return { scanned, faults };
}

function appFiles(): Array<readonly [string, string]> {
  return readdirSync("app", { recursive: true })
    .map((f) => join("app", String(f)))
    .filter((f) => /\.(tsx?|jsx?)$/.test(f))
    .map((f) => [relative(process.cwd(), f), readFileSync(f, "utf8")] as const);
}

describe("token routes load no analytics", () => {
  it("no file under any registered token route imports analytics", () => {
    const { scanned, faults } = tokenRouteAnalyticsFaults(appFiles());
    for (const [prefix, n] of scanned) expect(n, `no app files found for token route ${prefix}`).toBeGreaterThan(0);
    expect(faults).toEqual([]);
  });

  it("reports an analytics import under a token route, including inside a route group", () => {
    const { faults } = tokenRouteAnalyticsFaults([
      [join("app", "(public)", "cancel", "[token]", "page.tsx"), `import posthog from "posthog-js";`],
      [join("app", "(app)", "dashboard", "page.tsx"), `import posthog from "posthog-js";`],
    ]);
    expect(faults).toEqual([`${join("app", "(public)", "cancel", "[token]", "page.tsx")} is under token route /cancel and imports analytics`]);
  });
});

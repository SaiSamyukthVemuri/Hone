// The golden-path registry is the one map (ADR golden-0001). This proves every entry points at real files,
// every owner pattern still matches code, and the CI selectors run each path's proofs.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { browserGroups, classifier } from "./ci-selectors";
import { GOLDEN_PATHS, anchorLabel, driftProblems, goldenPathsFor, resolveAnchor } from "../../scripts/golden-paths.mjs";

const ROOT = path.resolve(__dirname, "../..");
const { BROWSER_GROUPS, selectBrowserGroups } = browserGroups;
const { classify } = classifier;

vi.setConfig({ testTimeout: 30_000 });
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "openwiki", "playwright-report", "test-results"]);
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    if (SKIP_DIRS.has(name)) continue;
    const rel = dir ? `${dir}/${name}` : name;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else out.push(rel);
  }
  return out;
}
const FILES = ["app", "components", "lib", "hooks"].filter((d) => existsSync(path.join(ROOT, d))).flatMap((d) => walk(d)).concat(["middleware.ts"].filter((f) => existsSync(path.join(ROOT, f))));

/** The first existing source file an owner pattern matches: a stand-in for "someone edited this path's code". */
const ownerFile = (p: (typeof GOLDEN_PATHS)[number]) => FILES.find((f) => p.owners.some((re) => re.test(f)));

describe("golden path registry", () => {
  it("has unique ids and every proof file exists", () => {
    expect(new Set(GOLDEN_PATHS.map((p) => p.id)).size).toBe(GOLDEN_PATHS.length);
    for (const p of GOLDEN_PATHS) {
      for (const f of [p.e2e, p.model, p.fuzz, p.dbWrites].filter((f): f is string => Boolean(f))) {
        expect(existsSync(path.join(ROOT, f)), `[${p.id}] ${f} is missing. FIX: restore it or update scripts/golden-paths.mjs`).toBe(true);
      }
    }
  });

  it("every owner pattern still matches code", () => {
    for (const p of GOLDEN_PATHS) {
      for (const re of p.owners) {
        expect(FILES.some((f) => re.test(f)), `[${p.id}] owner ${re} matches no file. FIX: point it at the code that now owns this path`).toBe(true);
      }
    }
  });

  it("every modeled anchor resolves to live code", async () => {
    for (const p of GOLDEN_PATHS) {
      for (const a of p.surface) {
        expect(await resolveAnchor(a), `[${p.id}] ${anchorLabel(a)} does not resolve`).toBeTruthy();
      }
    }
  });

  it("each browser-lane spec belongs to a browser group", () => {
    for (const p of GOLDEN_PATHS.filter((x) => x.lane === "browser")) {
      const spec = p.e2e.replace(/^e2e\//, "");
      expect(Object.values(BROWSER_GROUPS).some((g) => g.specs.includes(spec)), `[${p.id}] ${p.e2e}`).toBe(true);
    }
  });
});

describe("a change to a golden path runs that path's proofs", () => {
  for (const p of GOLDEN_PATHS) {
    it(`${p.id}: an owner file selects the golden e2e`, () => {
      const f = ownerFile(p);
      expect(f, `[${p.id}] no source file matches its owners`).toBeTruthy();
      expect(goldenPathsFor([f!])).toContain(p.id);
      if (p.lane === "browser") {
        const sel = selectBrowserGroups([f!]);
        const spec = p.e2e.replace(/^e2e\//, "");
        const covered = sel.extended || sel.groups.some((g) => BROWSER_GROUPS[g]?.specs.includes(spec));
        expect(covered, `[${p.id}] ${f} did not select ${p.e2e}: ${sel.reason}`).toBe(true);
      } else {
        expect(classify([f!]).payment, `[${p.id}] ${f} did not start the payment lane`).toBe(true);
      }
      if (p.dbWrites) expect(classify([f!]).golden_db, `[${p.id}] ${f} did not start the DB lane that runs ${p.dbWrites}`).toBe(true);
    });
  }

  it("a migration that redefines a modeled SQL function selects its path even though migrations alone skip the browser", () => {
    const sel = selectBrowserGroups(["supabase/migrations/0234_client_self_service_controls.sql"]);
    expect(sel.groups).toContain("booking");
    expect(classify(["supabase/migrations/0234_client_self_service_controls.sql"]).golden_paths).toContain("self-manage");
  });

  it("a change that touches no golden path stays fast: no golden e2e, no extra lane", () => {
    expect(goldenPathsFor(["docs/README.md", "tests/unit/whatever.test.ts"])).toEqual([]);
    expect(selectBrowserGroups(["docs/README.md"]).groups).toEqual([]);
    const c = classify(["docs/engineering/pstack.md"]);
    expect(c.golden_paths).toEqual([]);
    expect(c.payment).toBe(false);
  });

  it("golden selection only adds: an unattributed app file still fails safe to extended", () => {
    const withGolden = selectBrowserGroups(["lib/booking/appointment-token.ts", "app/(app)/dashboard/page.tsx"]);
    expect(withGolden.extended).toBe(true);
  });
});

describe("drift lock: modeled code cannot change without its spec", () => {
  it("every golden path's modeled surface matches the recorded lock", async () => {
    const problems = await driftProblems();
    expect(problems, problems.join("\n")).toEqual([]);
  }, 30_000);
});

describe("AGENTS.md points at all of it", () => {
  const agents = readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
  it("lists every golden path, the registry, every golden ADR and the commands", () => {
    for (const p of GOLDEN_PATHS) expect(agents, p.id).toContain(`| \`${p.id}\` |`);
    expect(agents).toContain("scripts/golden-paths.mjs");
    const adrs = readdirSync(path.join(ROOT, "docs/decisions")).filter((f) => f.startsWith("adr-golden-"));
    expect(adrs).toHaveLength(4);
    for (const f of adrs) expect(agents, f).toContain(`docs/decisions/${f}`);
    for (const cmd of ["npm run golden:check", "npm run golden:lock", "npm run verify:prepush", "npm run ci:plan"]) expect(agents).toContain(cmd);
  });
});

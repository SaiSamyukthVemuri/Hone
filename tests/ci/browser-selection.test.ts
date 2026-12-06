import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
// @ts-expect-error - .mjs utilities ship without type declarations
import { selectBrowserGroups, specsForGroups, BROWSER_GROUPS, EXTENDED } from "../../scripts/browser-groups.mjs";
// @ts-expect-error - .mjs utilities ship without type declarations
import { buildPlan } from "../../scripts/ci-plan.mjs";

type Sel = { groups: string[]; extended: boolean; reason: string };
const sel = (...files: string[]) => selectBrowserGroups(files) as Sel;
const plan = (...files: string[]) => buildPlan(files) as ReturnType<typeof buildPlan>;
const laneRuns = (p: ReturnType<typeof plan>, name: string) =>
  (p.lanes as Array<{ lane: string; run: boolean }>).find((l) => l.lane.startsWith(name))?.run;

describe("browser group manifest integrity", () => {
  it("every group documents its purpose", () => {
    for (const [name, def] of Object.entries(BROWSER_GROUPS as Record<string, { description: string }>)) {
      expect(def.description.length, `${name} needs a description`).toBeGreaterThan(10);
    }
  });
});

describe("browser selection is UNCHANGED by the timeout-margin fix", () => {
  it("the group set is exactly the ten existing groups", () => {
    expect(Object.keys(BROWSER_GROUPS as Record<string, unknown>).sort()).toEqual([
      "booking",
      "calendar",
      "google",
      "intake",
      "marketing",
      "owner_admin",
      "portal",
      "responsive",
      "sessions",
      "smoke",
    ]);
  });

  it("maps every spec and preserves the expected targeted selection", () => {
    const mapped = Object.values(BROWSER_GROUPS as Record<string, { specs: string[] }>).flatMap(
      (g) => g.specs,
    );
    const onDisk = readdirSync("e2e").filter((f) => f.endsWith(".spec.ts"));
    expect(mapped).toHaveLength(onDisk.length);
    expect([...mapped].sort()).toEqual([...onDisk].sort());
    expect(specsForGroups(["sessions"])).toContain("dashboard-rebook-chart.spec.ts");
    expect(specsForGroups(["calendar", "sessions", "smoke"])).toHaveLength(79);
    expect(specsForGroups(["calendar", "sessions", "smoke"])).toHaveLength(79);
  });

  it("ONE unattributable app file forces extended, even when another file attributes a group", () => {
    const alone = selectBrowserGroups(["app/(app)/dashboard/page.tsx"]);
    expect(alone.extended, "unattributable app code alone").toBe(true);

    const withFriend = selectBrowserGroups([
      "app/(app)/dashboard/page.tsx",
      "tests/app/calendar/week-starts-sunday.test.ts",
    ]);
    expect(
      withFriend.extended,
      "an attributable co-changed file must NOT cancel the fail-safe",
    ).toBe(true);
    expect(withFriend.reason).toMatch(/failing safe to extended/);
  });

  it("attributable app code still narrows, so the fail-safe did not swallow targeting", () => {
    const s = selectBrowserGroups(["app/(app)/clients/[id]/sessions/[sessionId]/actions.ts"]);
    expect(s.extended).toBe(false);
    expect([...s.groups].sort()).toEqual(["sessions", "smoke"]);
  });

  it("docs-only still needs no browser at all", () => {
    const s = selectBrowserGroups(["docs/13_BACKLOG_AND_DECISIONS.md"]);
    expect(s.extended).toBe(false);
    expect(s.groups).toEqual([]);
  });

  it("targeted coverage is THREE shards and extended still FOUR", () => {
    const targeted = plan("app/(app)/clients/[id]/sessions/[sessionId]/actions.ts").browser;
    const extended = plan("e2e/helpers/seed.ts").browser;

    expect(targeted.sharded).toBe(true);
    expect(targeted.shards).toBe(3);
    expect(extended.sharded).toBe(true);
    expect(extended.shards).toBe(4);
  });

  it("a full-matrix diff with NO browser groups is planned as the EXTENDED lane", () => {
    const p = plan("vitest.config.ts");
    expect(p.full_matrix_required).toBe(true);
    expect(p.browser.groups).toEqual([]);
    expect(p.browser.shards).toBe(4);
  });
});

describe("acceptance case 1 — docs-only", () => {
  const p = plan("docs/production/migration-ledger.md", "README.md");
  it("runs no DB, browser, mobile, payment or Google lane", () => {
    expect(laneRuns(p, "db integration")).toBe(false);
    expect(laneRuns(p, "browser e2e")).toBe(false);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
    expect(laneRuns(p, "typecheck")).toBe(false);
  });
});

describe("acceptance case 2 — migration-only", () => {
  const p = plan("supabase/migrations/0166_x.sql", "tests/migrations/0166-x.test.ts");
  it("runs validation + DB/security only", () => {
    expect(laneRuns(p, "typecheck")).toBe(true);
    expect(laneRuns(p, "db integration")).toBe(true);
    expect(laneRuns(p, "browser e2e")).toBe(false);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
});

describe("acceptance case 3 — session UI only", () => {
  const p = plan("app/(app)/clients/[id]/sessions/[sessionId]/actions.ts");
  it("selects the sessions group (plus smoke) and no unrelated lane", () => {
    const s = sel("app/(app)/clients/[id]/sessions/[sessionId]/actions.ts");
    expect(s.groups).toContain("sessions");
    expect(s.groups).toContain("smoke");
    expect(s.extended).toBe(false);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
  it("runs materially fewer specs than the whole suite", () => {
    const specs = specsForGroups(sel("app/(app)/clients/[id]/sessions/x.ts").groups) as string[];
    const total = readdirSync("e2e").filter((f) => f.endsWith(".spec.ts")).length;
    expect(specs.length).toBeLessThan(total);
    expect(specs.length).toBeGreaterThan(0);
  });
});

describe("acceptance case 4 — intake UI only", () => {
  it("selects the intake group", () => {
    const s = sel("app/(app)/clients/[id]/intake/actions.ts");
    expect(s.groups).toContain("intake");
    expect(s.extended).toBe(false);
    expect(specsForGroups(s.groups)).toContain("intake-review-integrity.spec.ts");
  });
});

describe("acceptance case 5 — payment only", () => {
  const p = plan("app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts");
  it("runs the payment lane", () => {
    expect(laneRuns(p, "payment browser")).toBe(true);
  });
  it("does not run Google or mobile", () => {
    expect(laneRuns(p, "google browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
});

describe("acceptance case 6 — Google only", () => {
  const p = plan("lib/google-calendar/sync/reconcile.ts");
  it("runs the Google lane and not payment/mobile", () => {
    expect(laneRuns(p, "google browser")).toBe(true);
    expect(laneRuns(p, "payment browser")).toBe(false);
    expect(laneRuns(p, "mobile completion")).toBe(false);
  });
});

describe("acceptance case 7 — shared browser fixture", () => {
  it("forces EXTENDED coverage (sharded), never a narrow group", () => {
    for (const f of ["e2e/helpers/seed.ts", "playwright.config.ts", "lib/supabase/server.ts", "middleware.ts"]) {
      const s = sel(f);
      expect(s.extended, `${f} must force extended coverage`).toBe(true);
      expect(s.groups).toEqual([EXTENDED]);
      expect(s.reason).toMatch(/shared/i);
    }
  });
  it("extended coverage means every spec, and is sharded into four", () => {
    const p = plan("e2e/helpers/seed.ts");
    expect(p.browser.extended).toBe(true);
    expect(p.browser.sharded).toBe(true);
    expect(specsForGroups([EXTENDED])).toBeNull();
  });

  it("docs-only and migration-only still select NO browser job", () => {
    expect(sel("docs/production/migration-ledger.md").groups).toEqual([]);
    expect(sel("supabase/migrations/0166_x.sql").groups).toEqual([]);
    expect(plan("supabase/migrations/0166_x.sql").browser.groups).toEqual([]);
  });
});

describe("acceptance case 8 — workflow / CI change", () => {
  it("requires the full matrix", () => {
    const p = plan(".github/workflows/ci.yml");
    expect(p.full_matrix_required).toBe(true);
    expect(laneRuns(p, "payment browser")).toBe(true);
    expect(laneRuns(p, "google browser")).toBe(true);
    expect(laneRuns(p, "mobile completion")).toBe(true);
  });
});

describe("acceptance case 9 — unknown shared path fails safe", () => {
  it("unattributable application code falls back to extended coverage", () => {
    const s = sel("app/some-brand-new-surface/page.tsx");
    expect(s.extended).toBe(true);
    expect(s.reason).toMatch(/failing safe/i);
  });
  it("an empty diff falls back to extended coverage", () => {
    const s = sel();
    expect(s.extended).toBe(true);
    expect(s.reason).toMatch(/failing safe/i);
  });
});

describe("acceptance case 10 — nightly concurrency (the PR group is proved in ci-config.test.ts)", () => {
  it("nightly concurrency stays separate from PR concurrency", async () => {
    const { readFileSync } = await import("node:fs");
    const nightly = readFileSync(".github/workflows/nightly.yml", "utf8");
    expect(nightly).toMatch(/group: nightly-/);
    expect(nightly).not.toMatch(/hone-pr-ci-/);
  });
});

describe("ci:plan output contract", () => {
  it("explains every lane decision", () => {
    const p = plan("app/(app)/clients/[id]/sessions/x.ts");
    for (const l of p.lanes as Array<{ lane: string; why: string }>) {
      expect(l.why.length, `${l.lane} must state a reason`).toBeGreaterThan(5);
    }
  });
  it("reports the selected groups and whether the full matrix is required", () => {
    const p = plan("package.json");
    expect(p.full_matrix_required).toBe(true);
    expect(p.browser.groups.length).toBeGreaterThan(0);
  });
});

describe("HON-73: unit-test filenames select no browser group", () => {
  const PR_1563 = [
    "docs/production/pending-releases/1563.json",
    "tests/app/admin/admin-console.test.ts",
    "tests/app/admin/admin-studio-detail.test.ts",
    "tests/app/calendar/appointment-card-refresh.test.ts",
    "tests/app/dashboard/no-metrics-across-client-boundary.test.ts",
    "tests/app/dashboard/onboarding-flag-off-contract.test.ts",
    "tests/app/settings/availability-flag-off-contract.test.ts",
    "tests/app/settings/consent/is-live-controls.test.ts",
    "tests/app/settings/google-calendar-callback-boundary.test.ts",
    "tests/app/settings/import/quick-import-action.test.ts",
    "tests/app/settings/legal-name-switch-hidden.test.ts",
    "tests/app/settings/payment-status-copy.test.ts",
    "tests/app/settings/postcare-automation.test.ts",
    "tests/app/settings/practitioner-identity-callers.test.ts",
    "tests/app/settings/profile/calendar-feed-rotation.test.ts",
    "tests/app/settings/tracking-ui-providers.test.ts",
  ];

  it("#1563's exact diff runs no browser shard, so neither the WebKit nor the storage-photos lane", () => {
    const p = plan(...PR_1563);
    expect(p.browser.groups).toEqual([]);
    expect(laneRuns(p, "browser e2e")).toBe(false);
    expect(p.browser.specs ?? []).toEqual([]);
    expect(laneRuns(p, "payment browser")).toBe(true);
    expect(laneRuns(p, "google browser")).toBe(true);
  });

  it("a unit test beside real app code adds none of ITS filename's groups", () => {
    const app = "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts";
    expect(sel(app, "tests/app/admin/admin-console.test.ts").groups).toEqual(sel(app).groups);
    expect(sel(app, "tests/app/admin/admin-console.test.ts").groups).not.toContain("owner_admin");
  });

  it("a changed e2e spec still selects its own group", () => {
    expect(sel("e2e/move-appointment-custom-time.spec.ts").groups).toContain("booking");
  });

  it("app code that matches a rule by name still selects it (the rule is narrowed for test files only)", () => {
    expect(sel("app/(app)/settings/google-calendar/page.tsx").groups).toContain("google");
    expect(sel("app/(app)/calendar/move-appointment-actions.ts").groups).toEqual(expect.arrayContaining(["booking", "calendar"]));
  });

  it("a non-test helper under tests/ keeps its old selection", () => {
    expect(sel("tests/app/helpers/appointment-fixture.ts").groups).toContain("booking");
  });

  it("no browser suite or Playwright config imports a vitest file, directly or through a tests/ helper", async () => {
    const { readFileSync, readdirSync, existsSync, statSync } = await import("node:fs");
    const path = await import("node:path");
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = path.join(d, n);
        return statSync(p).isDirectory() ? (n === "node_modules" ? [] : walk(p)) : /\.(ts|tsx|mjs|js)$/.test(n) ? [p] : [];
      });
    const roots = readdirSync(".").filter((n) => /^e2e(-[\w]+)?$/.test(n) && statSync(n).isDirectory());
    expect(roots, "the browser suites this guard scans").toEqual(expect.arrayContaining(["e2e", "e2e-payment", "e2e-google", "e2e-mobile"]));
    const queue = [...roots.flatMap(walk), ...readdirSync(".").filter((n) => /^playwright.*\.config\.ts$/.test(n))];
    const seen = new Set<string>();
    const reached: string[] = [];
    const resolve = (from: string, spec: string) => {
      const base = spec.startsWith("@/") ? spec.slice(2) : path.join(path.dirname(from), spec);
      for (const ext of ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts"]) if (existsSync(base + ext) && statSync(base + ext).isFile()) return path.normalize(base + ext);
      return null;
    };
    while (queue.length) {
      const f = queue.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const m of readFileSync(f, "utf8").matchAll(/(?:\bfrom|\bimport\(?|\brequire\()\s*["']((?:\.{1,2}\/|@\/)[^"']+)["']/g)) {
        const r = resolve(f, m[1]);
        if (!r) continue;
        if (r.startsWith("tests/") || r.startsWith("tests" + path.sep)) reached.push(r);
        if (r.startsWith("tests") || roots.some((root) => r.startsWith(root))) queue.push(r);
      }
    }
    expect(reached.some((f) => f.startsWith(path.join("tests", "db", "helpers")))).toBe(true);
    expect(reached.filter((f) => /\.test\.tsx?$/.test(f))).toEqual([]);
  });
});

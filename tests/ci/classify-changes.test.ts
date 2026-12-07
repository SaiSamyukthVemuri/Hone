import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error - .mjs utility ships without type declarations
import { REPO_ROOT, classify, dependenciesFor, highestTier, isDocsPath } from "../../scripts/classify-changes.mjs";
import {
  selectBrowserGroups,
  specsForGroups,
  EXTENDED,
  BROWSER_GROUPS,
  PUBLIC_BOOKING_SPECS,
  PUBLIC_BOOKING_PATTERNS,
// @ts-expect-error - .mjs utility ships without type declarations
} from "../../scripts/browser-groups.mjs";
// @ts-expect-error - .mjs utility ships without type declarations
import { scanTestDependencies } from "../../scripts/test-dependencies.mjs";
vi.setConfig({ testTimeout: 60_000 });
type Result = Record<string, boolean | number | string | string[]>;
const c = (...files: string[]) => classify(files) as Result;
const tier = (...files: string[]) => c(...files).baselineRiskTier;
const reasons = (...files: string[]) => c(...files).riskReasons as string[];
describe("classifier — docs-only PRs", () => {
  it("a docs + apply-record change is docs_only and triggers nothing expensive", () => {
    const r = c(
      "docs/production/migration-ledger.md",
      "docs/production/known-limitations.md",
      "README.md",
    );
    expect(r.docs_only).toBe(true);
    expect(r.application).toBe(false);
    expect(r.database).toBe(false);
    expect(r.payment).toBe(false);
    expect(r.google_calendar).toBe(false);
    expect(r.mobile).toBe(false);
    expect(r.browser_core).toBe(false);
    expect(r.full_matrix_required).toBe(false);
  });
  it("an apply-record-only change is NEVER a full-matrix trigger", () => {
    const r = c("docs/production/migration-ledger.md");
    expect(r.full_matrix_required).toBe(false);
    expect(r.docs_only).toBe(true);
  });
  it("docs plus one code file is NOT docs_only", () => {
    const r = c("docs/x.md", "app/(app)/dashboard/page.tsx");
    expect(r.docs_only).toBe(false);
    expect(r.application).toBe(true);
  });
});
describe("classifier — database / migration PRs", () => {
  it("a migration runs database + security, not payment/google/mobile", () => {
    const r = c(
      "supabase/migrations/0166_example.sql",
      "tests/migrations/0166-example.test.ts",
    );
    expect(r.database).toBe(true);
    expect(r.payment).toBe(false);
    expect(r.google_calendar).toBe(false);
    expect(r.mobile).toBe(false);
    expect(r.full_matrix_required).toBe(false);
  });
  it("a DB integration test counts as database", () => {
    expect(c("tests/db/entry-create-commands.db.test.ts").database).toBe(true);
  });
  it("an export-registry edit runs the database lane, not application only", () => {
    const r = c("lib/export/resource-registry.ts");
    expect(r.database).toBe(true);
    expect(r.application).toBe(true);
  });
  it("a security guard counts as security", () => {
    expect(c("tests/security/entry-direct-dml-guard.test.ts").security).toBe(true);
  });
});
describe("classifier — lane-specific PRs", () => {
  it("the dashboard visit actions run the payment lane: a payment spec checks the billed entry inside them", () => {
    expect(c("app/(app)/dashboard/visit-actions.tsx").payment).toBe(true);
    expect(c("app/(app)/dashboard/page.tsx").payment).toBe(false);
  });
  it("a payment change runs the payment lane", () => {
    const r = c("app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts");
    expect(r.payment).toBe(true);
    expect(r.google_calendar).toBe(false);
  });
  it("a Google Calendar change runs the Google lane", () => {
    const r = c("lib/google-calendar/sync/reconcile.ts");
    expect(r.google_calendar).toBe(true);
    expect(r.payment).toBe(false);
  });
  it("a mobile spec runs the mobile lane", () => {
    const r = c("e2e-mobile/completion.spec.ts");
    expect(r.mobile).toBe(true);
    expect(r.payment).toBe(false);
  });
  it("an ordinary UI change runs application + browser_core only", () => {
    const r = c("components/sessions/SimplifiedEntryForm.tsx");
    expect(r.application).toBe(true);
    expect(r.browser_core).toBe(true);
    expect(r.payment).toBe(false);
    expect(r.google_calendar).toBe(false);
    expect(r.mobile).toBe(false);
    expect(r.database).toBe(false);
    expect(r.full_matrix_required).toBe(false);
  });
});
describe("classifier — full matrix", () => {
  for (const f of [
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "next.config.ts",
    "middleware.ts",
    "lib/supabase/server.ts",
    "e2e/helpers/seed.ts",
  ]) {
    it(`${f} forces the full matrix`, () => {
      const r = c(f);
      expect(r.full_matrix_required).toBe(true);
      expect(r.payment).toBe(true);
      expect(r.google_calendar).toBe(true);
      expect(r.mobile).toBe(true);
    });
  }
  it("changing CI itself forces the full matrix", () => {
    const r = c(".github/workflows/ci.yml");
    expect(r.ci_workflows).toBe(true);
    expect(r.full_matrix_required).toBe(true);
  });
  it("an undetectable diff falls back to the full matrix (fail safe)", () => {
    const r = c();
    expect(r.full_matrix_required).toBe(true);
  });
});
describe("classifier — output contract", () => {
  it("always emits every documented boolean key", () => {
    const r = c("app/page.tsx");
    for (const k of [
      "docs_only",
      "application",
      "database",
      "security",
      "payment",
      "google_calendar",
      "browser_core",
      "mobile",
      "ci_workflows",
      "full_matrix_required",
      "docs_consistency",
    ]) {
      expect(typeof r[k], `${k} must be boolean`).toBe("boolean");
    }
    expect(typeof r.changed_file_count).toBe("number");
    expect(Array.isArray(r.docs_reader_tests), "docs_reader_tests must be a list").toBe(true);
  });
});
describe("classifier — baseline risk tier", () => {
  it("a docs-only diff is T0", () => {
    expect(tier("docs/production/migration-ledger.md", "README.md")).toBe("T0");
  });
  it("ordinary presentational UI is T1", () => {
    expect(tier("components/client-form.tsx")).toBe("T1");
  });
  it("a business workflow change is T2", () => {
    expect(tier("lib/booking/slots.ts")).toBe("T2");
  });
  it("a migration is T3", () => {
    expect(tier("supabase/migrations/0177_example.sql")).toBe("T3");
  });
  for (const [label, file] of [
    ["payment authority", "lib/billing/session-payment-charge.ts"],
    ["security boundary", "lib/security/rls-helpers.ts"],
    ["authentication", "app/(auth)/login/page.tsx"],
    ["service-role client", "lib/supabase/admin.ts"],
    ["public token route", "app/book/[slug]/page.tsx"],
    ["calendar feed token route", "app/calendar-feed/[token]/route.ts"],
    ["calendar feed token helper", "lib/calendar-feed/token.ts"],
    ["manual fee server action", "app/(app)/calendar/[id]/manual-fee-actions.ts"],
    ["quick checkout server action", "app/(app)/quick-checkout-actions.ts"],
    ["billing proof surface", "tests/lib/billing/live-mode-blockers.test.ts"],
  ] as const) {
    it(`a ${label} change is T3`, () => {
      expect(tier(file)).toBe("T3");
    });
  }
  it("escalates money-moving ACTIONS without dragging payment UI to T3", () => {
    expect(tier("app/(app)/quick-checkout-actions.ts")).toBe("T3");
    expect(tier("components/checkout-button.tsx")).toBe("T1");
    expect(tier("components/quick-checkout-modal.tsx")).toBe("T1");
    expect(tier("app/(app)/clients/[id]/personal-notes-actions.ts")).toBe("T2");
  });
  it("resolves the highest tier regardless of the order rules matched in", () => {
    const h = highestTier as (t: string[]) => string;
    expect(h(["T1", "T3"])).toBe("T3");
    expect(h(["T3", "T1"])).toBe("T3");
    expect(h(["T2", "T3"])).toBe("T3");
    expect(h(["T1", "T2"])).toBe("T2");
    expect(h(["T1", "T1"])).toBe("T1");
  });
  it("T1 + T3 resolves to T3 — the highest deterministic tier wins", () => {
    expect(tier("components/client-form.tsx", "supabase/migrations/0177_example.sql")).toBe("T3");
  });
  it("T2 + T3 resolves to T3 — the highest deterministic tier wins", () => {
    expect(tier("lib/booking/slots.ts", "lib/security/rls-helpers.ts")).toBe("T3");
  });
  it("emits deterministic reasons naming only the winning tier's failure classes", () => {
    const r = reasons("supabase/migrations/0177_example.sql", "lib/billing/session-payment-charge.ts");
    expect(r).toEqual([
      "database migration or DB test surface changed",
      "payment authority path changed",
    ]);
    expect(reasons("lib/billing/session-payment-charge.ts", "supabase/migrations/0177_example.sql")).toEqual(r);
    expect(reasons("lib/booking/slots.ts", "supabase/migrations/0177_example.sql")).toEqual([
      "database migration or DB test surface changed",
    ]);
  });
  it("reasons never contain a character that would corrupt $GITHUB_OUTPUT", () => {
    for (const rule of ["docs/x.md", "components/a.tsx", "lib/booking/a.ts", "supabase/migrations/1_a.sql", "app/api/cron/x/route.ts", "package.json"]) {
      for (const reason of reasons(rule)) {
        expect(reason, `"${reason}" must stay a single unambiguous field`).not.toMatch(/[\n,;]/);
      }
    }
  });
  it("a full-matrix trigger is NOT silently promoted to T3", () => {
    const r = c("package.json");
    expect(r.full_matrix_required).toBe(true);
    expect(r.payment).toBe(true);
    expect(r.baselineRiskTier).toBe("T2");
    expect(r.riskReasons).toEqual(["shared build or runtime configuration changed"]);
  });
  it("an undetectable diff fails safe to T3", () => {
    expect(tier()).toBe("T3");
  });
});
describe("classifier — conventional nested server actions (review P1-1)", () => {
  it("a colocated app/**/actions.ts is a server-action boundary, not ordinary UI", () => {
    expect(tier("app/(app)/dashboard/actions.ts")).toBe("T2");
    expect(reasons("app/(app)/dashboard/actions.ts")).toEqual([
      "server API or server action boundary changed",
    ]);
    expect(tier("app/(app)/notifications/actions.ts")).toBe("T2");
  });
  it("a higher deterministic boundary still wins over the nested-action rule", () => {
    expect(tier("app/(auth)/login/actions.ts")).toBe("T3");
    expect(tier("app/admin/studios/[id]/actions.ts")).toBe("T3");
    expect(tier("app/manage/[token]/actions.ts")).toBe("T3");
    expect(reasons("app/(auth)/login/actions.ts")).toEqual([
      "authentication or tenancy boundary path changed",
    ]);
    expect(reasons("app/manage/[token]/actions.ts")).toEqual([
      "public or token-authenticated route changed",
    ]);
  });
  it("is anchored to app/ — it does not sweep in fixtures or unrelated modules", () => {
    expect(tier("tests/fixtures/b8-base-f2d4a5aa/calendar-actions.ts.txt")).not.toBe("T2");
    expect(reasons("docs/actions.ts.md")).toEqual([
      "documentation and non-runtime files only",
    ]);
  });
});
describe("classifier — payment AUTHORITY vs the broad payment lane (review P1-2)", () => {
  const AUTHORITY = [
    "lib/billing/session-payment-charge.ts",
    "lib/stripe/account.ts",
    "lib/stripe/setup-intent.ts",
    "app/api/stripe/webhook/route.ts",
    "app/(app)/quick-checkout-actions.ts",
    "app/(app)/calendar/[id]/manual-fee-actions.ts",
    "tests/lib/billing/live-mode-blockers.test.ts",
  ];
  const PRESENTATION = [
    "components/payment-method-card.tsx",
    "components/quick-checkout-modal.tsx",
    "components/checkout-button.tsx",
  ];
  it.each(AUTHORITY)("%s is payment authority — T3", (f) => {
    expect(tier(f)).toBe("T3");
    expect(reasons(f)).toContain("payment authority path changed");
  });
  it.each(PRESENTATION)("%s is presentation — T1, not T3 by filename", (f) => {
    expect(tier(f)).toBe("T1");
    expect(reasons(f)).toEqual([
      "application or interface code with no higher-risk path signal",
    ]);
  });
  it("THE REGRESSION: a read-only payment card stays T1 while its CI lane still fires", () => {
    const r = c("components/payment-method-card.tsx");
    expect(r.baselineRiskTier).toBe("T1");
    expect(r.payment, "CI payment lane selection must be unchanged").toBe(true);
  });
  it("money-moving actions are caught by what they DO, not by living under a payment path", () => {
    for (const f of [
      "app/(app)/calendar/[id]/manual-fee-actions.ts",
      "app/(app)/quick-checkout-actions.ts",
      "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts",
    ]) {
      expect(tier(f), f).toBe("T3");
    }
    expect(tier("app/(app)/settings/payments/fee-amounts-actions.ts")).toBe("T2");
  });
  it.each([
    "app/(app)/quick-checkout-actions.ts",
    "app/(app)/calendar/[id]/manual-fee-actions.ts",
    "components/quick-checkout-modal.tsx",
    "components/checkout-button.tsx",
    "tests/app/sessions/quick-checkout.test.ts",
    "tests/app/calendar/manual-fee-endpoint-authority.test.ts",
  ])("%s selects the fake-payment gate independently of its risk tier", (file) => {
    expect(c(file).payment).toBe(true);
  });
  it("does not mistake an unrelated calendar action for payment", () => {
    expect(c("app/(app)/calendar/reschedule-actions.ts").payment).toBe(false);
  });
});
describe("classifier — mixed diffs still take the highest tier", () => {
  it("T1 + T3 => T3, and only the winning tier's reasons are reported", () => {
    const r = c("components/payment-method-card.tsx", "lib/stripe/account.ts");
    expect(r.baselineRiskTier).toBe("T3");
    expect(r.riskReasons).toEqual(["payment authority path changed"]);
  });
  it("T2 + T3 => T3", () => {
    expect(tier("app/(app)/dashboard/actions.ts", "supabase/migrations/0177_x.sql")).toBe("T3");
    expect(tier("lib/booking/slots.ts", "app/api/stripe/webhook/route.ts")).toBe("T3");
  });
  it("reason ordering is deterministic and independent of input order", () => {
    const a = c("supabase/migrations/0177_x.sql", "lib/security/x.ts").riskReasons;
    const b = c("lib/security/x.ts", "supabase/migrations/0177_x.sql").riskReasons;
    expect(a).toEqual(b);
  });
});
type Deps = {
  db: Record<string, string[]>;
  dbDirs?: Record<string, string[]>;
  docReaders: Record<string, string[]>;
  docReaderDirs?: Record<string, string[]>;
  docWildcard?: string[];
};
const EMPTY = { db: {}, dbDirs: {}, dbRootWalkers: {}, docReaders: {}, docReaderDirs: {}, docWildcard: [] };
const scanned = dependenciesFor() as Deps;
const scan = (root: string) => scanTestDependencies(root, isDocsPath) as Deps;
const tree = (files: Record<string, string>) => {
  const root = mkdtempSync(path.join(tmpdir(), "hone-deps-"));
  const roots = { "docs/README.md": "# docs\n", "lib/keep.ts": "export {};\n", "app/page.tsx": "export {};\n" };
  for (const [file, content] of Object.entries({ ...roots, ...files })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
};
describe("dependency map — computed from the checkout being classified, never committed (#1053 round 4)", () => {
  it("GAP: there is no committed map to go stale", () => {
    expect(existsSync(path.join(REPO_ROOT, "scripts/test-dependencies.json"))).toBe(false);
  });
  it("GAP: classify() uses a scan of this checkout by default", () => {
    expect(scanned).toEqual(scan(REPO_ROOT));
  });
  it("GAP: a reading test added by ANOTHER change is attributed with no regeneration step", () => {
    const root = tree({ "tests/docs/added-elsewhere.test.ts": 'readFileSync("docs/production/current-state.md", "utf8");\n' });
    try {
      expect(scan(root).docReaders["docs/production/current-state.md"]).toEqual(["tests/docs/added-elsewhere.test.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GUARD: the real scan finds the known edges, so an empty scan cannot pass quietly", () => {
    expect(scanned.db["lib/waitlist/invite-to-book-adapter.ts"]).toContain(
      "tests/db/waitlist-integration-seams.db.test.ts",
    );
    expect(scanned.db["components/profile-tab.ts"]).toContain("tests/db/client-profile-tab-queries.db.test.ts");
    const edges = Object.values(scanned.db).reduce((n, tests) => n + tests.length, 0);
    expect(edges, "far fewer DB edges than the tree holds").toBeGreaterThanOrEqual(40);
    expect(scanned.docReaders["docs/production/migration-ledger.md"]).toContain(
      "tests/migrations/0179-actor-fk-integrity.test.ts",
    );
  });
  it("GUARD: a path mentioned only in a comment is not an edge", () => {
    expect(scanned.db["lib/practitioner-colors.ts"]).toBeUndefined();
  });
});
describe("dependency-aware selection — G1: tests/db source contracts", () => {
  it.each([
    "lib/waitlist/invite-to-book-adapter.ts",
    "lib/waitlist/invite-to-book-contract.ts",
    "app/(app)/settings/waitlist/page.tsx",
    "app/(app)/settings/waitlist/invite-actions.ts",
    "app/invitation/[token]/actions.ts",
    "components/profile-tab.ts",
    "app/book/[slug]/actions.ts",
  ])("GAP: %s selects the database lane", (file) => {
    expect(c(file).database).toBe(true);
  });
});
describe("dependency-aware selection — G2: modules DB suites import", () => {
  it.each(["lib/booking/slots.ts", "lib/sessions/charted-session.ts", "lib/google-calendar/sync/operations.ts"])(
    "GAP: %s selects the database lane",
    (file) => {
      expect(scanned.db[file], `${file} is no longer imported by a DB suite`).toBeDefined();
      expect(c(file).database).toBe(true);
    },
  );
  it("GUARD: selecting a lane is not assigning ceremony - the tier is unchanged", () => {
    expect(tier("lib/booking/slots.ts")).toBe("T2");
    expect(tier("lib/waitlist/invite-to-book-adapter.ts")).toBe("T1");
  });
  it("GAP: the classifier takes the map as data, so the rule is proved without the real tree", () => {
    const deps: Deps = { db: { "lib/x/y.ts": ["tests/db/y.db.test.ts"] }, docReaders: {} };
    expect((classify(["lib/x/y.ts"], deps) as Result).database).toBe(true);
    expect((classify(["lib/x/y.ts"], { db: {}, docReaders: {} }) as Result).database).toBe(false);
  });
});
describe("dependency-aware selection — G3: generated DB types and their drift check", () => {
  it.each(["lib/types/database.ts", "scripts/check-db-types.mjs"])("GAP: %s selects the database lane", (file) => {
    expect(c(file).database).toBe(true);
  });
});
describe("dependency-aware selection — G4: documents read by unit tests", () => {
  it("GAP: a docs-only AGENTS.md change selects docs consistency and names its readers", () => {
    const r = c("AGENTS.md");
    expect(r.docs_only).toBe(true);
    expect(r.docs_consistency).toBe(true);
    for (const t of scanned.docReaders["AGENTS.md"]) expect(r.docs_reader_tests).toContain(t);
    const enumerators = scanned.docWildcard ?? [];
    expect(enumerators.length).toBeGreaterThan(0);
    for (const t of enumerators) expect(r.docs_reader_tests).toContain(t);
  });
  it("GAP: a ledger wording change selects the migration test that pins it", () => {
    const r = c("docs/production/migration-ledger.md");
    expect(r.docs_consistency).toBe(true);
    expect(r.docs_reader_tests).toContain("tests/migrations/0179-actor-fk-integrity.test.ts");
    expect(r.docs_only).toBe(true);
    expect(r.database).toBe(false);
    expect(r.full_matrix_required).toBe(false);
  });
  it("a doc no test names runs only the enumerating readers, and stays cheap", () => {
    const r = c("docs/no-test-reads-this-document.md");
    expect(r.docs_only).toBe(true);
    expect(r.docs_consistency).toBe(true);
    const wildcard = scanned.docWildcard;
    expect(Array.isArray(wildcard), "the scan must report docWildcard").toBe(true);
    expect(r.docs_reader_tests).toEqual([...new Set([...(wildcard as string[]), "tests/ci/pr-release-receipt.test.ts"])].sort());
    expect(r.database).toBe(false);
    expect(r.full_matrix_required).toBe(false);
  });
  it("G1: every docs-only diff runs the receipt check, record or not (Codex #1216 4401470996)", () => {
    for (const f of ["docs/20_NEW_STUDIO_SETUP_RUNBOOK.md", "docs/production/current-state.md", "README.md"]) {
      const r = c(f);
      expect(r.docs_only, f).toBe(true);
      expect(r.docs_consistency, f).toBe(true);
      expect(r.docs_reader_tests, f).toContain("tests/ci/pr-release-receipt.test.ts");
    }
    const empty = classify(["docs/x.md"], { db: {}, dbDirs: {}, docReaders: {}, docReaderDirs: {}, docWildcard: [] }) as Result;
    expect(empty.docs_reader_tests).toEqual(["tests/ci/pr-release-receipt.test.ts"]);
    expect(c("docs/20_NEW_STUDIO_SETUP_RUNBOOK.md", "lib/x.ts").docs_only).toBe(false);
  });
  it("a non-document change is never a document-reader selection", () => {
    expect(c("components/sessions/SimplifiedEntryForm.tsx").docs_consistency).toBe(false);
  });
  it("GUARD: the reader list never contains a character that would corrupt $GITHUB_OUTPUT", () => {
    for (const t of Object.values(scanned.docReaders).flat()) {
      expect(t, `"${t}" would break the "; "-joined output`).not.toMatch(/[\n;]/);
    }
  });
});
describe("dependency-aware selection — the selector's own files", () => {
  it.each(["scripts/test-dependencies.mjs", "scripts/docs-paths.mjs"])(
    "GAP: %s is selection logic: full matrix, and extended browser coverage",
    (file) => {
      const r = c(file);
      expect(r.ci_workflows).toBe(true);
      expect(r.full_matrix_required).toBe(true);
      expect(selectBrowserGroups([file]).groups).toEqual([EXTENDED]);
    },
  );
});
describe("dependency-aware selection — file count never narrows a lane", () => {
  const NOISE = Array.from({ length: 600 }, (_, i) => `components/noise/presentational-${i}.tsx`);
  it("GAP: a DB-dependent file among 600 others still selects the database lane", () => {
    expect(c(...NOISE, "lib/waitlist/invite-to-book-adapter.ts").database).toBe(true);
  });
  it("GUARD: a payment file among 600 others still selects the payment lane", () => {
    expect(c(...NOISE, "lib/stripe/account.ts").payment).toBe(true);
  });
  it("GUARD: unattributable application code among 600 others still fails safe to extended", () => {
    expect(selectBrowserGroups([...NOISE, "app/(app)/dashboard/page.tsx"]).groups).toEqual([EXTENDED]);
  });
});
describe("dependency-aware selection — a document is whatever the classifier calls docs (4355376845)", () => {
  it("GAP: docs/roadmap/CAPABILITY_MANIFEST.json selects the migration test that reads it", () => {
    const r = c("docs/roadmap/CAPABILITY_MANIFEST.json");
    expect(r.docs_only).toBe(true);
    expect(r.docs_consistency).toBe(true);
    expect(r.docs_reader_tests).toContain("tests/migrations/0160-immutable-clinical-lineage.test.ts");
  });
  it("GUARD: every reader-map key is documentation by the classifier's own rule", () => {
    for (const doc of Object.keys(scanned.docReaders)) {
      expect(c(doc).docs_only, `${doc} is not docs to the classifier`).toBe(true);
    }
  });
});
describe("dependency-aware selection — deleting a file a test still reads (4355376850)", () => {
  it("GAP: a deleted document keeps its reader, and its deletion runs that reader", () => {
    const root = tree({
      "tests/docs/reads-gone.test.ts": 'readFileSync("docs/production/gone.md", "utf8");\n',
      "tests/migrations/reads-gone-manifest.test.ts": 'readFileSync(join(ROOT, "docs", "roadmap", "GONE.json"), "utf8");\n',
    });
    try {
      const deps = scan(root);
      expect(deps.docReaders["docs/production/gone.md"]).toEqual(["tests/docs/reads-gone.test.ts"]);
      expect(deps.docReaders["docs/roadmap/GONE.json"]).toEqual(["tests/migrations/reads-gone-manifest.test.ts"]);
      const r = classify(["docs/production/gone.md"], deps) as Result;
      expect(r.docs_only).toBe(true);
      expect(r.docs_consistency).toBe(true);
      expect(r.docs_reader_tests).toEqual(["tests/ci/pr-release-receipt.test.ts", "tests/docs/reads-gone.test.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GAP: a deleted DB source contract keeps its DB suite", () => {
    const root = tree({ "tests/db/reads-gone.db.test.ts": 'readFileSync("lib/waitlist/gone-adapter.ts", "utf8");\n' });
    try {
      const deps = scan(root);
      expect(deps.db["lib/waitlist/gone-adapter.ts"]).toEqual(["tests/db/reads-gone.db.test.ts"]);
      expect((classify(["lib/waitlist/gone-adapter.ts"], deps) as Result).database).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GUARD: a missing path is kept only when it is path-shaped under an attributable root", () => {
    const root = tree({
      "tests/docs/noise.test.ts": [
        'expect(x).toBe("see the docs.");',
        'expect(y).toBe("v1.2");',
        'const url = "https://example.com/docs/page.md";',
        'const elsewhere = "tmp/scratch/out.md";',
        'const source = "lib/not-a-doc.ts";',
      ].join("\n"),
      "tests/db/noise.db.test.ts": 'const doc = "docs/not-a-source.md"; const pkg = "node_modules/x/index.js";\n',
    });
    try {
      const deps = scan(root);
      expect(deps).toEqual(EMPTY);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
describe("dependency-aware selection — reads through a DIRECTORY CONSTANT (Codex P1 4362833513)", () => {
  const REGISTER = "tests/audits/findings-register-consistency.test.ts";
  it.each(["docs/audits/2026-07-30/MASTER_FINDINGS_REGISTER.json", "docs/audits/2026-07-30/MASTER_FINDINGS_REGISTER.csv"])(
    "GAP: %s selects the register consistency test",
    (doc) => {
      const r = c(doc);
      expect(r.docs_only).toBe(true);
      expect(r.docs_reader_tests).toContain(REGISTER);
    },
  );
  it("ANTI-OVERREACH: a document outside that directory does not select it", () => {
    expect(c("docs/production/current-state.md").docs_reader_tests).not.toContain(REGISTER);
  });
  it("GAP: a basename that is not statically known makes the test a reader of EVERY file under the directory", () => {
    const root = tree({
      "docs/guides/a.json": "{}\n",
      "tests/docs/reads-guides.test.ts":
        'const DIR = join(process.cwd(), "docs/guides");\nconst read = (f: string) => readFileSync(join(DIR, f), "utf8");\nread(pick());\n',
    });
    try {
      const deps = scan(root);
      expect(deps.docReaderDirs).toEqual({ "docs/guides": ["tests/docs/reads-guides.test.ts"] });
      const r = classify(["docs/guides/brand-new.md"], deps) as Result;
      expect(r.docs_reader_tests).toEqual(["tests/ci/pr-release-receipt.test.ts", "tests/docs/reads-guides.test.ts"]);
      expect((classify(["docs/other/x.md"], deps) as Result).docs_reader_tests ?? []).not.toContain("tests/docs/reads-guides.test.ts");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GAP: a basename joined as a LITERAL resolves to that file only, not the whole directory", () => {
    const root = tree({
      "docs/guides/a.json": "{}\n",
      "docs/guides/b.json": "{}\n",
      "tests/docs/reads-one.test.ts": 'const DIR = path.join(process.cwd(), "docs", "guides");\nreadFileSync(path.join(DIR, "a.json"), "utf8");\n',
    });
    try {
      const deps = scan(root);
      expect(deps.docReaders?.["docs/guides/a.json"]).toEqual(["tests/docs/reads-one.test.ts"]);
      expect(deps.docReaders?.["docs/guides/b.json"]).toBeUndefined();
      expect(deps.docReaderDirs).toEqual({});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GAP: a constant relative to __dirname, and a template use, resolve too", () => {
    const root = tree({
      "docs/guides/a.json": "{}\n",
      "tests/docs/rel.test.ts": 'const GUIDES = resolve(__dirname, "../../docs/guides");\nreadFileSync(`${GUIDES}/a.json`, "utf8");\n',
    });
    try {
      expect(scan(root).docReaders?.["docs/guides/a.json"]).toEqual(["tests/docs/rel.test.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GUARD: a constant that names no repository directory, or is never used to read, adds nothing", () => {
    const root = tree({
      "tests/docs/none.test.ts": 'const TMP = join(tmpdir(), "scratch");\nconst UNUSED = join(process.cwd(), "docs");\nreadFileSync(join(TMP, f));\n',
    });
    try {
      const deps = scan(root);
      expect(deps.docReaderDirs).toEqual({});
      expect(deps.docReaders).toEqual({});
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GAP (DB lane): a tests/db suite reading lib/ through a directory constant selects the database lane", () => {
    const root = tree({
      "lib/billing/x.ts": "export {};\n",
      "tests/db/reads-billing.db.test.ts": 'const SRC = join(process.cwd(), "lib/billing");\nconst src = (f: string) => readFileSync(join(SRC, f), "utf8");\n',
    });
    try {
      expect(scan(root).dbDirs).toEqual({ "lib/billing": ["tests/db/reads-billing.db.test.ts"] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
describe("dependency-aware selection — directory readers (4355527598)", () => {
  it("GAP: a brand-new document selects the test that reads every document under docs/", () => {
    const r = c("docs/brand-new-guide.md");
    expect(r.docs_consistency).toBe(true);
    expect(r.docs_reader_tests).toContain("tests/docs/reminder-cadence-truthfulness.test.ts");
  });
  it("GUARD (operator decision, option b): no DB suite walks a WHOLE source root, so none is silently unselected", () => {
    const walkers = (scanned as Deps & { dbRootWalkers?: Record<string, string[]> }).dbRootWalkers ?? {};
    expect(walkers).toEqual({});
    expect(Object.keys(scanned.dbDirs ?? {}).filter((d) => !d.includes("/"))).toEqual([]);
    expect(c("components/brand-new-widget.tsx").database).toBe(false);
    expect(c("supabase/schema-snapshot.json").database).toBe(true);
  });
  it("GAP: an enumerated literal directory covers every file beneath it, present or future", () => {
    const root = tree({
      "docs/runbooks/one.md": "# one\n",
      "tests/docs/walks-runbooks.test.ts": 'for (const f of readdirSync(join(ROOT, "docs", "runbooks"))) read(f);\n',
      "lib/billing/keep.ts": "export {};\n",
      "tests/db/walks-billing.db.test.ts": 'for (const f of readdirSync(join("lib", "billing"))) read(f);\n',
    });
    try {
      const deps = scan(root);
      expect(deps.docReaderDirs).toEqual({ "docs/runbooks": ["tests/docs/walks-runbooks.test.ts"] });
      expect(deps.dbDirs).toEqual({ "lib/billing": ["tests/db/walks-billing.db.test.ts"] });
      expect((classify(["docs/runbooks/added-later.md"], deps) as Result).docs_reader_tests).toEqual(["tests/ci/pr-release-receipt.test.ts", "tests/docs/walks-runbooks.test.ts"]);
      expect((classify(["lib/billing/added-later.ts"], deps) as Result).database).toBe(true);
      expect((classify(["lib/elsewhere/added-later.ts"], deps) as Result).database).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GAP: an enumerating test that touches docs through a VARIABLE reads every document", () => {
    const root = tree({ "tests/docs/root-docs.test.ts": 'readdirSync(ROOT).filter((f) => f.endsWith(".md"));\n' });
    try {
      const deps = scan(root);
      expect(deps.docWildcard).toEqual(["tests/docs/root-docs.test.ts"]);
      expect((classify(["SOMETHING.md"], deps) as Result).docs_reader_tests).toEqual(["tests/ci/pr-release-receipt.test.ts", "tests/docs/root-docs.test.ts"]);
      expect((classify(["lib/keep.ts"], deps) as Result).docs_reader_tests).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("GUARD: naming a directory without enumerating is not a directory read", () => {
    const root = tree({
      "tests/db/names-lib.db.test.ts": 'expect(where).toBe("lib");\n',
      "tests/docs/names-docs.test.ts": 'expect(kind).toBe("docs");\n',
      "tests/lib/enumerates-no-docs.test.ts": 'readdirSync(join(ROOT, "lib"));\n',
    });
    try {
      const deps = scan(root);
      expect(deps.dbDirs).toEqual({});
      expect(deps.docReaderDirs).toEqual({});
      expect(deps.docWildcard).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
describe("the scanner's own CLI", () => {
  it("`node scripts/test-dependencies.mjs` exits 0 and prints the map", () => {
    const run = spawnSync(process.execPath, [path.join(REPO_ROOT, "scripts/test-dependencies.mjs")], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(run.status, `exit ${run.status}; stderr: ${run.stderr}`).toBe(0);
    const map = JSON.parse(run.stdout) as Deps;
    expect(map).toEqual(scanned);
  }, 60_000);
});
describe("classifier - the public booking surface selects every spec that books through it", () => {
  const specsFor = (...files: string[]): string[] => {
    const r = selectBrowserGroups(files) as { groups: string[]; extended: boolean };
    expect(r.extended, "a targeted selection, so the proof is about groups, not 'everything'").toBe(false);
    return specsForGroups(r.groups) as string[];
  };
  it("a change to the public booking ACTION selects all audited public-booking specs", () => {
    expect(PUBLIC_BOOKING_SPECS).toHaveLength(25);
    const selected = new Set(specsFor("app/book/[slug]/actions.ts"));
    const missing = PUBLIC_BOOKING_SPECS.filter((s: string) => !selected.has(s));
    expect(missing, "public-booking specs not selected for a change to the action").toEqual([]);
  });
  it.each([
    "app/book/[slug]/actions.ts",
    "app/book/[slug]/PublicBookForm.tsx",
    "lib/booking/slots.ts",
    "lib/booking/new-client-admission.ts",
  ])("%s selects the three specs the #1132 run missed", (file) => {
    const selected = new Set(specsFor(file));
    for (const s of ["appointment-token-hash.spec.ts", "public-cancel-policy-change.spec.ts", "mobile-ux.spec.ts"]) {
      expect(selected.has(s), `${s} not selected for ${file}`).toBe(true);
    }
  });
  it("the responsive group is selected, which is where mobile-ux lives", () => {
    const r = selectBrowserGroups(["app/book/[slug]/actions.ts"]) as { groups: string[] };
    expect(r.groups).toContain("responsive");
    expect(r.groups).toContain("portal");
  });
  it("NEGATIVE CONTROL: a path outside the public booking surface does not pull the three in", () => {
    const selected = new Set(specsFor("app/(app)/calendar/DayColumn.tsx"));
    expect(selected.has("appointment-token-hash.spec.ts")).toBe(false);
    expect(selected.has("mobile-ux.spec.ts")).toBe(false);
  });
  it("every listed spec exists and is filed in a group (so naming it selects something real)", () => {
    const filed = new Set(
      Object.values(BROWSER_GROUPS as Record<string, { specs: string[] }>).flatMap((g) => g.specs),
    );
    for (const s of PUBLIC_BOOKING_SPECS as string[]) {
      expect(existsSync(path.join(REPO_ROOT, "e2e", s)), `${s} is not on disk`).toBe(true);
      expect(filed.has(s), `${s} is in no browser group`).toBe(true);
    }
  });
  it("DRIFT GUARD: every spec that books through the public form is listed", () => {
    const code = (t: string) =>
      t.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    const books =
      /(bookAppointment\(|goto\([^)]*(\/book\/|\/b\/)|publicBookAppointmentAction|create_public_appointment|create_waitlist_public_appointment)/;
    const found: string[] = [];
    for (const dir of ["e2e", "e2e-payment"]) {
      for (const f of readdirSync(path.join(REPO_ROOT, dir))) {
        if (!f.endsWith(".spec.ts")) continue;
        if (books.test(code(readFileSync(path.join(REPO_ROOT, dir, f), "utf8")))) found.push(f);
      }
    }
    expect(found.length, "the detector found nothing: it is broken, not clean").toBeGreaterThan(10);
    const listed = new Set(PUBLIC_BOOKING_SPECS as string[]);
    expect(
      found.filter((f) => !listed.has(f)),
      "specs that book through the public form but are not in PUBLIC_BOOKING_SPECS",
    ).toEqual([]);
  });
  it("the patterns are the action and the booking helpers, and nothing broader", () => {
    expect((PUBLIC_BOOKING_PATTERNS as RegExp[]).map(String)).toEqual([String(/^app\/book\//), String(/^lib\/booking\//)]);
  });
});

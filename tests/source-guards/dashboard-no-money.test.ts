import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { KAPPA_BASE, PRODUCTION, verifyKappaTarget } from "../helpers/kappa-targets";
import { makeTmpDir } from "../helpers/tmp-dir";
import path from "node:path";
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

// DESIGN.md, Privacy law: clients see the dashboard, so it never shows studio money.
// Part 1 renders the dashboard as an owner whose studio has money and looks for an amount.
// Part 2 reads the source, so a money figure cannot come back through an import.

vi.setConfig({ testTimeout: 30_000 });

const PRICE_CENTS = 48173;
const OWED_CENTS = 59264;
const h = vi.hoisted(() => ({ stored: [] as Array<{ itemKey: string; instanceToken: string }> }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/dashboard", redirect: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: Record<string, unknown>) => createElement("a", { href, title: rest.title, "aria-label": rest["aria-label"] } as never, children as never),
  useLinkStatus: () => ({ pending: false }),
}));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
vi.mock("@/lib/dashboard/attention-dismissal-store", () => ({
  loadMyDismissals: vi.fn(async () => ({ ok: true, rows: h.stored, capped: false })),
  restoreResolvedDismissals: vi.fn(async () => undefined),
}));
vi.mock("@/lib/dashboard/unpaid-attention", () => ({
  UNPAID_DEFAULT_WINDOW_DAYS: 90,
  loadUnpaidAttention: vi.fn(async () => ({
    ok: true, windowDays: 90, notReturned: 1, unlisted: 1,
    items: ["a1", "a2"].map((appointmentId) => ({
      appointmentId, clientId: `c-${appointmentId}`, clientName: `Client ${appointmentId}`, endsAt: "2026-11-01T15:00:00Z",
      balance: { kind: "owed", outstandingCents: OWED_CENTS, currency: "cad" },
    })),
  })),
}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
vi.mock("@/lib/record-keeping/queries", async (orig) => ({ ...(await orig<Record<string, unknown>>()), getClientProcedureRecords: async () => [] }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const rows: Record<string, unknown[]> = {
        appointments: ["completed", "confirmed"].map((status) => ({
          id: status, status, starts_at: "2026-11-01T14:00:00Z", ends_at: "2026-11-01T15:00:00Z", cancellation_reason: null,
          price_cents: PRICE_CENTS, service: { name: "Facial", price_cents: PRICE_CENTS },
        })),
        payment_charge_attempts: [{ id: "p1", status: "succeeded", refund_status: "succeeded", amount_cents: PRICE_CENTS }],
      };
      const query: Record<string, unknown> = {};
      for (const op of ["select", "eq", "gte", "lt", "lte", "is", "in", "order", "limit"]) query[op] = () => query;
      query.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve);
      return query;
    },
  }),
}));

const stack = await import("@/app/(app)/dashboard/secondary-stack");
const { getPracticeDashboardMetrics } = await import("@/lib/dashboard/practice-metrics");
const { AppointmentCheckoutCell } = await import("@/components/appointment-checkout-cell");

const AMOUNT = /[$€£¥]|\b(?:CAD|USD)\b|\d+\.\d{2}\b|cents\b/i;
const FIXTURE_MONEY = /48173|481\.73|59264|592\.64|96346|963\.46|118528/;

/** Class names hold numbers such as scale-[0.98]. Every other attribute stays under the check. */
const withoutClasses = (html: string) => html.replace(/\sclass="[^"]*"/g, "");

function expectNoMoney(markup: string, where: string) {
  const text = withoutClasses(markup);
  expect(text.length, `${where} rendered nothing`).toBeGreaterThan(20);
  expect(text, where).not.toMatch(AMOUNT);
  expect(text, where).not.toMatch(FIXTURE_MONEY);
}

/** The props each element carries, which is what a server page sends to the browser. */
function sentProps(node: unknown): string {
  const out: unknown[] = [];
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!isValidElement(n)) return;
    const { children, ...props } = (n as ReactElement<Record<string, unknown>>).props;
    out.push(props);
    visit(children);
  };
  visit(node);
  return JSON.stringify(out, (key, value) => (key === "className" || key === "class" ? undefined : value));
}

const needsProps = (over: Record<string, unknown> = {}) =>
  ({
    isOwner: true, todayLocal: "2026-11-02", studioId: "s1", studioTimezone: "America/Toronto", practitionerId: null,
    unpaidAll: false, unpaidHrefs: { all: "?unpaid=all", recent: "?" },
    attentionSources: Promise.resolve([[], 1, null, []]),
    staffManaged: Promise.resolve(false),
    procedureActions: Promise.resolve({ reviewedSessions: 0, incompleteRecords: 0, missingProbeLots: 0, aftercareNotMarked: 0, recordsMissingDetails: 0, detailGaps: [] }),
    upcomingVisitClients: Promise.resolve(new Set<string>()),
    followUpAssistant: Promise.resolve({ items: [], hasItems: false, totalFound: 0 }),
    expiringSupplies: Promise.resolve([]),
    disinfectantNotices: Promise.resolve({ status: "ok", alerts: [] }),
    ...over,
  }) as never;

beforeEach(() => {
  vi.stubEnv("HONE_DASHBOARD_DISMISSALS_ENABLED", "true");
  vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
  h.stored = [];
});

describe("an owner's dashboard shows no amount when the studio has money", () => {
  it.each(["today", "week", "month"] as const)("the lower cards, with the real %s metrics", async (period) => {
    const practiceMetrics = await getPracticeDashboardMetrics("s1", "America/Toronto", period, { viewerIsOwner: true });
    expect(practiceMetrics.appointments.total).toBe(2);
    const el = await stack.SecondaryStack({
      attentionSources: Promise.resolve([[], 1, null, []]),
      staffManaged: Promise.resolve(false),
      staffManagedRead: Promise.resolve(false),
      personalCharting: Promise.resolve(null),
      bookingReadiness: Promise.resolve(null),
      practiceMetrics: Promise.resolve(practiceMetrics),
      gettingStartedSignals: Promise.resolve({
        studioName: "Studio", practitionerName: "Owner", hasSlug: true, bookingPage: { state: "ready" }, activeServices: 1, appointments: 2, clients: 1, sessions: 0, treatmentAreas: 0,
        hasFrequency: false, hasProbe: false, hasProbeLot: false, hasReactionOrTolerance: false, hasNextVisitNote: false, liveTreatmentConsent: null,
        sterileItems: 0, disinfectants: 0, paymentAttempts: 1, runtimeLivemode: true, nextStepSignalsAvailable: true,
      }),
      studio: { id: "s1", timezone: "America/Toronto" },
      isOwner: true,
      onboardingV2On: true,
      todayLocal: "2026-11-02",
      selectedDayLocal: "2026-11-02",
    } as never);
    const html = renderToStaticMarkup(el);
    expect(html).toContain("Practice snapshot");
    expect(html).toContain("Charted within 24h");
    expectNoMoney(html, "the lower cards");
    expectNoMoney(sentProps(el), "the data sent with the lower cards");
  });

  it("Needs attention, with one unpaid visit listed and one dismissed", async () => {
    h.stored = [{ itemKey: "unpaid:a2", instanceToken: `c${OWED_CENTS}` }];
    const closed = await stack.NeedsAttentionSection(needsProps());
    expect(renderToStaticMarkup(closed)).toContain("Visit not fully paid");
    expect(renderToStaticMarkup(closed)).toContain("Collect");
    expectNoMoney(renderToStaticMarkup(closed), "Needs attention");
    expectNoMoney(sentProps(closed), "the data sent with Needs attention");
    // The dismissed list stands behind one press. All unpaid visits opens the panel, so both are checked.
    const opened = await stack.NeedsAttentionSection(needsProps({ unpaidAll: true, attentionSources: Promise.resolve([[], 1, null, []]) }));
    expect(renderToStaticMarkup(opened)).toContain("Dismissed (1)");
    expectNoMoney(renderToStaticMarkup(opened), "Needs attention, everything shown");
    expectNoMoney(sentProps(opened), "the data sent with everything shown");
  });

  it("the loading states", () => {
    expectNoMoney(renderToStaticMarkup(createElement(stack.SecondaryStackSkeleton)), "lower cards loading");
    expectNoMoney(renderToStaticMarkup(createElement(stack.NeedsAttentionSkeleton)), "Needs attention loading");
  });

  it.each([
    "paid", "refunded", "refunded_full", "refund_needs_review", "settled_cash", "settled_cash_part", "settled_waived", "settled_owing", "settled_collected_none", "unavailable",
  ] as const)("the payment words on a visit row: %s", (paymentState) => {
    for (const billed of [false, true]) {
      const html = renderToStaticMarkup(createElement(AppointmentCheckoutCell, { appointmentId: "a1", status: "completed", paymentState, billed }));
      expect(withoutClasses(html)).not.toMatch(AMOUNT);
    }
  });

  it("control: the check sees an amount in text, in a label and in the data", () => {
    for (const bad of ["Collected $481.73 so far today", '<a aria-label="592.64 still owed">x</a>', '{"outstandingCents":59264}', "Visit not fully paid, 40 CAD"]) {
      expect(() => expectNoMoney(bad, "control")).toThrow();
    }
  });
});

describe("control: a class name with a number in it hides nothing", () => {
  const className = "active:scale-[0.98] motion-reduce:transition-none";
  const button = (props: Record<string, unknown>, text = "Open the appointment") => createElement("button", { className, ...props }, text);

  it("passes on its own, on screen and in the data", () => {
    expectNoMoney(renderToStaticMarkup(button({ type: "button", title: "Opens the visit" })), "class only");
    expectNoMoney(sentProps(button({ type: "button", title: "Opens the visit" })), "class only");
  });

  it.each([
    ["a title", button({ title: "592.64 left" })],
    ["an aria-label", button({ "aria-label": "592.64 left" })],
    ["a data attribute", button({ "data-balance": "592.64" })],
    ["a prop", button({ name: "balance", value: "592.64" })],
  ])("still catches an amount in %s of the same element", (_where, el) => {
    expect(() => expectNoMoney(renderToStaticMarkup(el), "control")).toThrow(/not to match/);
    expect(() => expectNoMoney(sentProps(el), "control")).toThrow(/not to match/);
  });

  it("still catches an amount in the text, and cents in a nested prop", () => {
    expect(() => expectNoMoney(renderToStaticMarkup(button({}, "592.64 left")), "control")).toThrow(/not to match/);
    expect(() => expectNoMoney(sentProps(button({ visit: { className, outstanding: OWED_CENTS } })), "control")).toThrow(/not to match/);
  });
});

const ROOT = path.resolve(__dirname, "../..");
const DASHBOARD = "app/(app)/dashboard";

/** The checkout window opened on purpose for one client, from a visit row or from Collect. The words on the page before it opens are checked above. */
const CHECKOUT = ["components/appointment-checkout-cell.tsx", "components/completed-visit-checkout.tsx"];
/** Opens the same window from End of day. The button itself is checked like any other file. */
const CHECKOUT_BUTTON = "components/checkout-button.tsx";
/** Server modules that compare amounts to decide "paid" or "not fully paid". They send words and keys only. */
const DECIDES_ON_THE_SERVER = ["lib/dashboard/other-money-forms.ts", "lib/dashboard/unpaid-attention.ts", "lib/dashboard/unpaid-dismissal.ts"];
/** What dashboard files may take from the billing code: words, a rule and an on/off switch. */
const BILLING_ALLOWED = ["@/lib/billing/appointment-payment-state", "@/lib/billing/checkout-chart-rule"];
/** One import for one file: the set-up window reads which country the studio's payments run in, for its timezone list. It gets no amount. */
const ONE_FILE_ALLOWED: Record<string, string> = { [`${DASHBOARD}/onboarding-actions.ts`]: "@/lib/billing/payment-jurisdiction-server" };
/** Labels of the Analytics tabs, shown on Practice capacity. */
const FINANCE_ALLOWED = ["@/app/(app)/financials/analytics/analytics-tabs"];

const FINANCE_IMPORT = /^@\/(?:lib\/(?:business-analytics|practice-finance|finance|billing|payments)\/|app\/\(app\)\/financials\/)/;
const MONEY_NAME = /(?:[a-z]Cents|_cents|^cents)$|^format(?:Money|Cad|Usd|Currency|Dollars)|^(?:dollars|revenue|earnings|collectedRevenue)$/;
const MONEY_TEXT = /\b\w*_cents\b|[$€£¥]\s?\d|\$$|\b(?:revenue|earnings|money collected)\b/i;

const sourceFiles = (dir: string, root: string): string[] =>
  readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourceFiles(`${dir}/${e.name}`, root) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : [],
  );

function scan(rel: string, source: string): { imports: string[]; money: string[] } {
  const sf = ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true, rel.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const imports: string[] = [];
  const money: string[] = [];
  const visit = (n: ts.Node): void => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      imports.push(n.moduleSpecifier.text);
    } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      imports.push(n.arguments[0].text);
    } else if (ts.isIdentifier(n) && MONEY_NAME.test(n.text)) {
      money.push(n.text);
    } else if (ts.isPropertyAssignment(n) && n.name.getText(sf).replace(/["']/g, "") === "style" && /^["']currency["']$/.test(n.initializer.getText(sf))) {
      money.push("currency number format");
    } else if (
      (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isJsxText(n)) &&
      !ts.isImportDeclaration(n.parent) && MONEY_TEXT.test(n.text)
    ) {
      money.push(JSON.stringify(n.text.trim().slice(0, 60)));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { imports, money };
}

function resolveLocal(specifier: string, from: string, root: string): string | null {
  const base = specifier.startsWith("@/") ? specifier.slice(2) : specifier.startsWith(".") ? path.join(path.dirname(from), specifier) : null;
  if (!base) return null;
  return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((e) => base + e).find((f) => existsSync(path.join(root, f)) && statSync(path.join(root, f)).isFile()) ?? null;
}

const inScope = (rel: string) => /^(?:app\/\(app\)\/dashboard|lib\/dashboard|components)\//.test(rel);

/** Every dashboard file, and every dashboard module or component they reach. Checkout is not followed. */
function dashboardFiles(root = ROOT): string[] {
  const seen = new Set(sourceFiles(DASHBOARD, root));
  const queue = [...seen];
  for (let rel = queue.shift(); rel; rel = queue.shift()) {
    if (root === ROOT ? CHECKOUT.includes(rel) || rel === CHECKOUT_BUTTON : rel === CHECKOUT[0]) continue;
    for (const specifier of scan(rel, readFileSync(path.join(root, rel), "utf8")).imports) {
      const target = resolveLocal(specifier, rel, root);
      if (target && inScope(target) && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
    }
  }
  return [...seen].sort();
}

function offences(rel: string, source: string, root = ROOT): string[] {
  const { imports, money } = scan(rel, source);
  const finance = imports.filter((s) => {
    const target = resolveLocal(s, rel, root);
    const specifier = target ? `@/${target.replace(/\.tsx?$/, "")}` : s;
    return FINANCE_IMPORT.test(specifier) && !BILLING_ALLOWED.includes(specifier) && !FINANCE_ALLOWED.includes(specifier) && ONE_FILE_ALLOWED[rel] !== specifier;
  });
  return [...finance.map((s) => `${rel}: imports ${s}`), ...money.map((m) => `${rel}: ${m}`)];
}

describe("no dashboard source can bring studio money back", () => {
  const files = dashboardFiles();
  const exempt = [...CHECKOUT, ...DECIDES_ON_THE_SERVER];

  it("reads the real dashboard: its page, its panels, its modules and its components", () => {
    for (const rel of [
      `${DASHBOARD}/page.tsx`, `${DASHBOARD}/practice-snapshot.tsx`, `${DASHBOARD}/secondary-stack.tsx`, `${DASHBOARD}/needs-attention-panel.tsx`,
      `${DASHBOARD}/capacity/page.tsx`, `${DASHBOARD}/unfinished/page.tsx`, `${DASHBOARD}/onboarding/OnboardingWizard.tsx`,
      "lib/dashboard/practice-metrics.ts", "lib/dashboard/needs-attention-model.ts", "lib/dashboard/needs-attention-visibility.ts", "lib/dashboard/todo-model.ts",
      "components/appointment-prep-memory-card.tsx", `${DASHBOARD}/end-of-day/end-of-day-screen.tsx`, CHECKOUT_BUTTON, ...exempt,
    ]) expect(files).toContain(rel);
  });

  it("keeps the production dashboard free of money, with checkout as the one exception on screen", () => {
    verifyKappaTarget();
    const root = makeTmpDir("dashboard-main-");
    const archive = execFileSync("git", ["archive", PRODUCTION, DASHBOARD, "components", "lib"], { cwd: ROOT, maxBuffer: 64 << 20 });
    execFileSync("tar", ["-xf", "-"], { cwd: root, input: archive });
    const main = dashboardFiles(root);
    for (const file of [`${DASHBOARD}/page.tsx`, `${DASHBOARD}/practice-snapshot.tsx`, ...DECIDES_ON_THE_SERVER, CHECKOUT[0]]) {
      expect(main).toContain(file);
    }
    expect(main.filter((rel) => rel !== CHECKOUT[0] && !DECIDES_ON_THE_SERVER.includes(rel))
      .flatMap((rel) => offences(rel, readFileSync(path.join(root, rel), "utf8"), root))).toEqual([]);
  });

  it("scans every review file and freezes the already deployed Kappa owner demonstration", () => {
    // The covered demonstration and its actions have their own rendering and
    // role checks. Its files must be byte-identical to the published Kappa base.
    verifyKappaTarget();
    const frozen = [
      `${DASHBOARD}/page.tsx`, `${DASHBOARD}/projected-revenue-action.ts`,
      `${DASHBOARD}/projected-revenue-row.tsx`, `${DASHBOARD}/projected-revenue.tsx`,
      "components/charts/chart-format.ts", "components/charts/trend-chart.tsx", "components/projected-revenue/ahead-card.tsx",
    ];
    const base = (rel: string) => execFileSync("git", ["show", KAPPA_BASE + ":" + rel], { cwd: ROOT, encoding: "utf8" });
    for (const file of [...frozen, "lib/finance/booked-ahead-model.ts", "lib/finance/booked-ahead-view.ts", "lib/finance/booked-ahead.ts"]) {
      expect(readFileSync(path.join(ROOT, file), "utf8"), file).toBe(base(file));
    }
    const expected = frozen.flatMap((rel) => offences(rel, base(rel)));
    expect(expected).toHaveLength(13);
    const actual = files.filter((rel) => !exempt.includes(rel)).flatMap((rel) => offences(rel, readFileSync(path.join(ROOT, rel), "utf8")));
    expect(actual).toEqual(expected);
    // No new importers can turn the demonstration into an amount on another panel.
    for (const rel of files.filter((rel) => !frozen.includes(rel))) {
      const { imports } = scan(rel, readFileSync(path.join(ROOT, rel), "utf8"));
      expect(imports.map((s) => resolveLocal(s, rel, ROOT)).filter((file) => file && frozen.includes(file)), rel).toEqual([]);
    }
  });

  it("the server modules that compare amounts never reach a browser component", () => {
    for (const rel of DECIDES_ON_THE_SERVER) expect(readFileSync(path.join(ROOT, rel), "utf8"), rel).not.toMatch(/^\s*["']use client["']/);
    for (const rel of ["lib/dashboard/unpaid-attention.ts", "lib/dashboard/unpaid-dismissal.ts"]) {
      expect(readFileSync(path.join(ROOT, rel), "utf8"), rel).toMatch(/^import "server-only";/m);
    }
  });

  it.each([
    ["a service value tile", "x.tsx", 'export const T = ({ m }: { m: { bookedValueCents: number } }) => <p>{m.bookedValueCents}</p>;'],
    ["a price read", "x.ts", 'export const q = (db: Db) => db.from("appointments").select("id, service:services(price_cents)");'],
    ["a money formatter", "x.tsx", "export const T = () => <p>{formatMoney(1, null)}</p>;"],
    ["a dollar sign in a template", "x.ts", "export const t = (n: number) => `Collected $${n}`;"],
    ["a typed amount in a label", "x.tsx", 'export const T = () => <p aria-label="$40 owed">x</p>;'],
    ["a currency number format", "x.ts", 'export const f = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });'],
    ["revenue in words", "x.tsx", "export const T = () => <p>Collected revenue</p>;"],
    ["an Analytics import", "x.ts", 'import { a } from "@/lib/business-analytics/service-value";'],
    ["a Books import", "x.ts", 'export { a } from "@/lib/practice-finance/repository";'],
    ["a finance import", "x.ts", 'import { a } from "@/lib/finance/practice-money";'],
    ["a finance import by relative path", "x.ts", 'import { a } from "../../../lib/finance/practice-money";'],
    ["a dynamic finance import", "x.ts", 'export const a = () => import("@/lib/finance/practice-money");'],
    ["a new billing import", "x.ts", 'import { a } from "@/lib/billing/outstanding-balance";'],
    ["a Financials component", "x.ts", 'import { a } from "@/app/(app)/financials/practice-figures";'],
  ])("control: refuses %s", (_what, name, source) => {
    expect(offences(`${DASHBOARD}/${name}`, source)).not.toEqual([]);
  });

  it("control: the country import passes in the set-up actions only, and nothing else from billing passes there", () => {
    const country = 'import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";';
    const setUp = `${DASHBOARD}/onboarding-actions.ts`;
    expect(offences(setUp, country)).toEqual([]);
    for (const other of [`${DASHBOARD}/page.tsx`, `${DASHBOARD}/onboarding/OnboardingWizard.tsx`, "lib/dashboard/practice-metrics.ts"]) expect(offences(other, country), other).not.toEqual([]);
    for (const other of ["outstanding-balance", "payment-jurisdiction", "platform-fee-settlement"]) expect(offences(setUp, `import { a } from "@/lib/billing/${other}";`), other).not.toEqual([]);
    expect(offences(setUp, `${country}\nexport const a = (row: { amount_cents: number }) => row.amount_cents;`)).not.toEqual([]);
  });

  it("control: operational source passes", () => {
    const ok = 'import { a } from "@/lib/dashboard/practice-metrics";\nexport const T = ({ n }: { n: number }) => <p title={`${n} visits`}>Visit not fully paid. 24 hours. {n}</p>;';
    expect(offences(`${DASHBOARD}/x.tsx`, ok)).toEqual([]);
  });
});

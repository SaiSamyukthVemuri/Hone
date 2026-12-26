// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push, replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/financials/statements", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", async () => {
  const { createElement: h } = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children: unknown } & Record<string, unknown>) => h("a", { href, ...rest }, children as never),
    useLinkStatus: () => ({ pending: false }),
  };
});
const { createElement } = await import("react");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { ClientFinder } = await import("@/app/(app)/financials/statements/client-finder");
const { ClientsView } = await import("@/app/(app)/financials/statements/clients-view");
const { ClientStatementView } = await import("@/app/(app)/financials/statements/client-statement-view");
const { buildStatementDocument } = await import("@/lib/finance/statement-document");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");
const fmt = (c: number) => `$${(c / 100).toFixed(2)}`;
const clients = [
  { id: "c-ada-1", displayName: "Ada Lovelace", archived: false },
  { id: "c-ada-2", displayName: "Ada Lovelace", archived: false },
  { id: "c-grace", displayName: "Grace Hopper", archived: false },
  { id: "c-old", displayName: "Old Client", archived: true },
];
const mounted: Array<{ unmount: () => void; el: HTMLElement }> = [];
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.unmount());
    m.el.remove();
  }
  nav.push.mockClear();
});
function setupFinder() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  const render = (over: Partial<Parameters<typeof ClientFinder>[0]>) => act(() => {
    root.render(
      createElement(ClientFinder, {
        month: "2026-11",
        monthLabel: "November 2026",
        clients,
        monthVisits: { "c-ada-1": 3, "c-grace": 1 },
        lastVisits: { "c-ada-1": "2026-11-03", "c-ada-2": null },
        ...over,
      }),
    );
  });
  mounted.push({ unmount: () => root.unmount(), el });
  return { el, render };
}
function mountFinder(over: Partial<Parameters<typeof ClientFinder>[0]> = {}) {
  const { el, render } = setupFinder();
  render(over);
  return el;
}
function type(el: HTMLElement, text: string) {
  const input = (el.querySelector("input[role=combobox]") ?? el.querySelector("input")) as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}
function press(input: HTMLInputElement, key: string) {
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}
const optionTexts = (el: HTMLElement) => [...el.querySelectorAll("[role=option]")].map((o) => o.textContent ?? "");
describe("Find a client (mounted)", () => {
  it("uses refreshed names and visit counts for the open query and the selected destination", () => {
    const { el, render } = setupFinder();
    render({});
    const input = type(el, "grace");
    expect(optionTexts(el)).toEqual([expect.stringContaining("1 visit in November 2026")]);
    render({ monthVisits: null });
    expect(optionTexts(el)).toEqual([expect.stringContaining("Visit count for November 2026 unavailable")]);
    const renamed = [
      { id: "c-grace", displayName: "Jo Hopper", archived: false },
      { id: "c-old", displayName: "Grace Lee", archived: true },
    ];
    render({ clients: renamed, monthVisits: null });
    expect(optionTexts(el)).toEqual([expect.stringContaining("Grace Lee (archived)")]);
    render({ clients: renamed, monthVisits: {} });
    expect(optionTexts(el)).toEqual([expect.stringContaining("No visits in November 2026 · opens full history")]);
    press(input, "ArrowDown");
    press(input, "Enter");
    expect(nav.push).toHaveBeenCalledWith("/financials/statements/c-old?month=2026-11&view=history");
  });
  it("is a labelled combobox that matches partial names, in any order", () => {
    const el = mountFinder();
    const input = el.querySelector("input")!;
    expect(input.getAttribute("role")).toBe("combobox");
    expect(el.querySelector("label")?.textContent).toBe("Find a client");
    type(el, "hop gra");
    expect(optionTexts(el)).toHaveLength(1);
    expect(optionTexts(el)[0]).toMatch(/Grace Hopper/);
  });
  it("lists a client with no visit in the month, and says it opens the full history", () => {
    const el = mountFinder();
    type(el, "old");
    expect(optionTexts(el)[0]).toMatch(/Old Client \(archived\)/);
    expect(optionTexts(el)[0]).toMatch(/No visits in November 2026 · opens full history/);
  });
  it("tells two clients with one name apart by last visit, never by an id or contact detail", () => {
    const el = mountFinder();
    type(el, "ada");
    const t = optionTexts(el);
    expect(t).toHaveLength(2);
    expect(t.some((x) => x.includes("Last visit Nov 3, 2026"))).toBe(true);
    expect(t.some((x) => x.includes("No visits"))).toBe(true);
    for (const x of t) expect(x.match(/No visits/g)?.length ?? 0).toBeLessThanOrEqual(1);
    expect(el.innerHTML).not.toMatch(/c-ada|@|\+\d/);
  });
  it("keyboard: arrows highlight, Enter opens THAT client by id (the month view when it has visits)", () => {
    const el = mountFinder();
    const input = type(el, "grace");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    press(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toMatch(/-opt-0$/);
    expect(el.querySelector("[role=option]")?.getAttribute("aria-selected")).toBe("true");
    press(input, "Enter");
    expect(nav.push).toHaveBeenCalledWith("/financials/statements/c-grace?month=2026-11");
  });
  it("Enter without a highlighted option opens nothing; a client with no visits opens the full history; same-name clients open their OWN id", () => {
    const el = mountFinder();
    const input = type(el, "ada");
    press(input, "Enter");
    expect(nav.push).not.toHaveBeenCalled();
    press(input, "ArrowDown");
    press(input, "ArrowDown");
    press(input, "Enter");
    expect(nav.push).toHaveBeenCalledTimes(1);
    expect(nav.push.mock.calls[0][0]).toBe("/financials/statements/c-ada-2?month=2026-11&view=history");
  });
  it("keyboard movement scrolls the ACTIVE option into view (the list scrolls when it overflows)", () => {
    const el = mountFinder();
    const calls: { id: string; arg: unknown }[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
      calls.push({ id: this.id, arg });
    };
    try {
      const input = type(el, "ada");
      press(input, "ArrowDown");
      press(input, "End");
      press(input, "ArrowUp");
      press(input, "Home");
      const ids = calls.map((c) => c.id.replace(/^.*-opt-/, ""));
      expect(ids).toEqual(["0", "1", "0", "0"].slice(0, ids.length));
      expect(ids.length).toBeGreaterThanOrEqual(3);
      for (const c of calls) {
        expect(c.arg).toEqual({ block: "nearest" });
        expect(c.id).toMatch(/-opt-\d+$/);
      }
      expect(calls[calls.length - 1].id).toBe(input.getAttribute("aria-activedescendant"));
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });
  it("Escape closes the list; no match shows the empty state with a way to the Clients list", () => {
    const el = mountFinder();
    const input = type(el, "grace");
    press(input, "Escape");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    type(el, "zzz");
    expect(el.textContent).toMatch(/No client matches that name/);
    expect(el.querySelector("a")?.getAttribute("href")).toBe("/financials/statements?month=2026-11");
  });
  it("with more than 40 clients sharing one name, no last-visit detail is loaded: each says only \"Same name as another client\"", () => {
    const many = Array.from({ length: 41 }, (_, i) => ({ id: `c-dup-${i}`, displayName: "Pat Duplicate", archived: false }));
    const el = mountFinder({ clients: many, monthVisits: {}, lastVisits: null });
    type(el, "pat");
    const t = optionTexts(el);
    expect(t.length).toBeGreaterThan(0);
    for (const x of t) {
      expect(x).toMatch(/Same name as another client/);
      expect(x).not.toMatch(/Last visit/);
    }
    expect(read("app/(app)/financials/statements/finder-data.ts")).toMatch(/sameName\.length <= LAST_VISIT_MAX_CLIENTS \? await loadLastVisitDates\([^)]*\) : null/);
  });
  it("does not search email or phone: only the shown name is matched", () => {
    const el = mountFinder();
    type(el, "@");
    expect(optionTexts(el)).toEqual([]);
  });
});
const rows = (over = {}) => ({ clientId: "c-ada-1", name: "Ada Lovelace", visitCount: 2, netCollectedCents: 5000, awaitingCount: 1, unconfirmedFeeCount: 0, ...over });
const reconciliation = { clientsSpendCents: 5000, offDocumentCollectedCents: 0, studioCollectedCents: 5000, offDocumentWithMoney: 0, reconciled: true };
const dirOk = (over: { rows?: ReturnType<typeof rows>[]; reconciliation?: typeof reconciliation } = {}) => {
  const r = over.rows ?? [rows()];
  return { ok: true as const, value: { rows: r, totals: { clientCount: r.length, visitCount: r.reduce((n, x) => n + x.visitCount, 0), netCollectedCents: r.reduce((n, x) => n + x.netCollectedCents, 0), awaitingCount: r.reduce((n, x) => n + x.awaitingCount, 0) }, reconciliation: over.reconciliation ?? reconciliation } };
};
const viewProps = (over = {}) => ({
  month: "2026-11" as const,
  monthLabel: "November 2026",
  maxMonth: "2026-11" as const,
  timezone: "America/Toronto",
  notice: null,
  page: 1,
  format: fmt,
  directory: dirOk(),
  finder: { state: "ok" as const, clients, lastVisits: null },
  ...over,
});
const html = (el: unknown) => renderToStaticMarkup(el as never);
describe("the Clients tab", () => {
  it("a client with an unconfirmed cancellation or no-show fee and no awaiting visit is NOT \"All confirmed\"", () => {
    const out = html(createElement(ClientsView, viewProps({ directory: dirOk({ rows: [rows({ awaitingCount: 0, unconfirmedFeeCount: 1 }), rows({ clientId: "c2", name: "Bo Chen", awaitingCount: 0, unconfirmedFeeCount: 0 })] }) })));
    expect(out).toMatch(/1 fee awaiting payment confirmation/);
    expect(out.match(/All confirmed/g)?.length).toBe(1);
    const both = html(createElement(ClientsView, viewProps({ directory: dirOk({ rows: [rows({ awaitingCount: 2, unconfirmedFeeCount: 2 })] }) })));
    expect(both).toMatch(/2 visits awaiting payment confirmation · 2 fees awaiting payment confirmation/);
  });
  it("when the monthly read fails but the client list loads, the finder states NO visit count (never a false zero)", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    act(() => {
      root.render(createElement(ClientsView, viewProps({ directory: { ok: false, reason: "read_failed" } })));
    });
    mounted.push({ unmount: () => root.unmount(), el });
    type(el, "grace");
    const t = optionTexts(el);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatch(/Visit count for November 2026 unavailable/);
    expect(t[0]).not.toMatch(/No visits|opens full history|\b0 visits?\b/);
  });
  it("is empty with an explanation and the finder still available", () => {
    const out = html(createElement(ClientsView, viewProps({ directory: dirOk({ rows: [] }) })));
    expect(out).toMatch(/No client visits in November 2026/);
    expect(out).toMatch(/completed visit, a fee or a payment recorded in the month/);
    expect(out).toMatch(/Find a client/);
  });
  it("pages without changing the counts or totals, and the paging links keep the month", () => {
    const many = Array.from({ length: 60 }, (_, i) => rows({ clientId: `c${i}`, name: `Client ${String(i).padStart(2, "0")}`, visitCount: 1, netCollectedCents: 100, awaitingCount: 0 }));
    const p1 = html(createElement(ClientsView, viewProps({ directory: dirOk({ rows: many, reconciliation: { ...reconciliation, clientsSpendCents: 6000, studioCollectedCents: 6000 } }), page: 1 })));
    const p3 = html(createElement(ClientsView, viewProps({ directory: dirOk({ rows: many, reconciliation: { ...reconciliation, clientsSpendCents: 6000, studioCollectedCents: 6000 } }), page: 3 })));
    for (const out of [p1, p3]) expect(out).toMatch(/60 clients · 60 visits · \$60\.00 net collected/);
    expect(p1).toMatch(/Client 00/);
    expect(p1).not.toMatch(/Client 59/);
    expect(p3).toMatch(/Client 59/);
    expect(p1).toContain('href="/financials/statements?month=2026-11&amp;page=2"');
    expect(p3).toMatch(/Page 3 of 3/);
  });
  it("states the off-document money notice whenever the count is above zero, and not otherwise", () => {
    const withMoney = html(createElement(ClientsView, viewProps({ directory: dirOk({ reconciliation: { ...reconciliation, offDocumentWithMoney: 2, offDocumentCollectedCents: 1000, studioCollectedCents: 6000 } }) })));
    expect(withMoney).toMatch(/2 upcoming bookings have payments recorded/);
    expect(html(createElement(ClientsView, viewProps()))).not.toMatch(/upcoming booking/);
  });
  it("a real mismatch is said plainly; a failed read shows nothing but the reason, never a partial list", () => {
    const bad = html(createElement(ClientsView, viewProps({ directory: dirOk({ reconciliation: { ...reconciliation, reconciled: false } }) })));
    expect(bad).toMatch(/do not match the studio statement/);
    const failed = html(createElement(ClientsView, viewProps({ directory: { ok: false, reason: "too_many_appointments" } })));
    expect(failed).toMatch(/shows nothing rather than part of the record/);
    expect(failed).not.toMatch(/<table/);
  });
  it("a studio too large for the finder says so instead of searching part of it", () => {
    expect(html(createElement(ClientsView, viewProps({ finder: { state: "too_many" } })))).toMatch(/more clients than Find a client can search/);
  });
});
const visit = (over = {}) => ({
  appointmentId: "a1",
  clientId: "c-ada-1",
  startsAt: "2026-11-03T15:00:00Z",
  localDate: "2026-11-03",
  localTime: "10:00",
  serviceName: "Service A",
  scheduledMinutes: 60,
  practitionerId: "p1",
  practitionerName: "Practitioner One",
  eligibility: "treatment" as const,
  feeCandidates: [{ source: "settlement_quote" as const, cents: 6000 }],
  lines: [{ kind: "collected_card_session", cents: 6000 }],
  ...over,
});
const docFor = (visits: unknown[], scope: { kind: "full_history" } | { kind: "month"; month: string } = { kind: "month", month: "2026-11" }, extra: Record<string, unknown> = {}) => {
  const r = buildStatementDocument({
    studioId: "s1",
    identity: { studioName: "Studio One", legalEntityName: null, address: null, contactEmail: null },
    client: { id: "c-ada-1", name: "Ada Lovelace" },
    scope,
    currency: "cad",
    preparedOn: "2026-11-19",
    visits: visits as never,
    ...extra,
  } as never);
  if (!r.ok) throw new Error(r.error);
  return r.document;
};
const stmtProps = (document: ReturnType<typeof docFor>, over = {}) => ({ document, month: "2026-11" as const, monthLabel: "November 2026", maxMonth: "2026-11" as const, view: "month" as const, notice: null, offDocumentWithMoney: 0, format: fmt, ...over });
describe("a client's statement", () => {
  it("shows date, local time, service, duration, practitioner, payment status, methods and amounts for each visit", () => {
    const out = html(createElement(ClientStatementView, stmtProps(docFor([visit()]))));
    for (const t of ["Nov 3", "10:00 AM", "Service A", "60 min", "Practitioner One", "Paid", "$60.00"]) expect(out).toContain(t);
    expect(out).toMatch(/Net collected \$60\.00/);
    expect(out).not.toMatch(/\$60\.00 paid/);
  });
  it("keeps a visit's split payments together in one row", () => {
    const split = visit({ lines: [{ kind: "collected_card_session", cents: 4000 }, { kind: "collected_cash", cents: 2000 }] });
    const out = html(createElement(ClientStatementView, stmtProps(docFor([split]))));
    expect(out.match(/<details class="group/g)?.length).toBe(1);
    expect(out).toMatch(/\$40\.00/);
    expect(out).toMatch(/\$20\.00/);
  });
  it("the missing-payment wording: Net collected · 1 visit awaiting; the dated line with its fee; and NO balance", () => {
    const unpaid = visit({ appointmentId: "a2", localDate: "2026-11-19", feeCandidates: [{ source: "settlement_quote", cents: 6000 }], lines: [] });
    const out = html(createElement(ClientStatementView, stmtProps(docFor([visit(), unpaid]))));
    expect(out).toMatch(/Gross collected \$60\.00 · Refunded \$0\.00 · Net collected \$60\.00 · 1 visit awaiting payment confirmation/);
    expect(out).toMatch(/Nov 19, 2026 · \$60\.00 agreed fee · No payment recorded/);
    expect(out).toMatch(/Remaining balance is not shown yet/);
    expect(out).toMatch(/waived, or noted as still owed/);
    expect(out).not.toMatch(/Remaining balance \$/);
  });
  it("names what each amount IS: 'Agreed fee' only with price evidence, 'Charged' for a payment-derived amount; the basis wording sits in the row's expander", () => {
    const card = visit({ appointmentId: "a2", localDate: "2026-11-04", feeCandidates: [{ source: "card_attempt" as const, cents: 7000 }] });
    const out = html(createElement(ClientStatementView, stmtProps(docFor([visit(), card]))));
    expect(out).toMatch(/<dt[^>]*>Fee<\/dt><dd>\$60\.00 · Agreed fee<\/dd>/);
    expect(out).toMatch(/<dt[^>]*>Fee<\/dt><dd>\$70\.00 · Charged<\/dd>/);
    expect(out).toMatch(/<span class="text-right">Collected<\/span>/);
    expect(out).not.toMatch(/\$70\.00[^<]{0,12}Agreed fee/);
  });
  it("a cancellation or no-show fee line says what its amount is too", () => {
    const noShow = { appointmentId: "f1", clientId: "c-ada-1", localDate: "2026-11-05", startsAt: "2026-11-05T15:00:00Z", reason: "no_show_fee", feeCandidates: [{ source: "card_attempt", cents: 2500 }], lines: [{ kind: "collected_card_fee", cents: 2500, source: "card" }] };
    const out = html(createElement(ClientStatementView, stmtProps(docFor([visit()], { kind: "month", month: "2026-11" }, { feeItems: [noShow] }))));
    expect(out).toMatch(/\$25\.00 · Charged/);
  });
  it("shows a visit with no fee record as 'Fee not recorded', never a number", () => {
    const out = html(createElement(ClientStatementView, stmtProps(docFor([visit({ feeCandidates: [], lines: [] })]))));
    expect(out).toMatch(/Fee not recorded/);
  });
  it("lists Not completed bookings in the full history only, with no amount and outside every total", () => {
    const nc = visit({ appointmentId: "a3", eligibility: "not_completed", feeCandidates: [], lines: [] });
    const history = html(createElement(ClientStatementView, stmtProps(docFor([visit(), nc], { kind: "full_history" }), { view: "history" })));
    expect(history).toMatch(/Not completed/);
    expect(history).toMatch(/never marked completed/);
    const month = html(createElement(ClientStatementView, stmtProps(docFor([visit(), nc]))));
    expect(month).not.toMatch(/never marked completed/);
  });
  it("states the off-document notice whenever the count is above zero", () => {
    expect(html(createElement(ClientStatementView, stmtProps(docFor([visit()]), { offDocumentWithMoney: 1 })))).toMatch(/1 upcoming booking has a payment recorded/);
    expect(html(createElement(ClientStatementView, stmtProps(docFor([visit()]))))).not.toMatch(/upcoming booking/);
  });
  it("shows no client contact detail and no internal id as text", () => {
    const out = html(createElement(ClientStatementView, stmtProps(docFor([visit()]))));
    const visibleText = out.replace(/<[^>]*>/g, " ");
    expect(visibleText).not.toMatch(/c-ada-1|a1\b|@|\+\d{6,}/);
  });
});
describe("what reaches the browser, and where a last visit date may go", () => {
  const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  it("the finder's prop type carries ONLY an id, the shown name and the archived flag", () => {
    const src = read("app/(app)/financials/statements/client-finder.tsx");
    const type = src.match(/export type FinderOption = \{([^}]*)\}/)?.[1] ?? "";
    expect(type.split(";").map((f) => f.trim().split(":")[0]).filter(Boolean)).toEqual(["id", "displayName", "archived"]);
    const loader = strip(read("app/(app)/financials/statements/finder-data.ts"));
    const build = loader.indexOf("const options = found.clients.map");
    expect(build).toBeGreaterThan(-1);
    expect(loader.slice(build, build + 260)).toMatch(/\{ id: c\.id, displayName: clientDisplayName\([^)]*\), archived: c\.archived \}/);
    expect(loader).not.toMatch(/clients: found\.clients/);
    for (const f of ["app/(app)/financials/statements/page.tsx", "app/(app)/financials/statement/page.tsx"]) {
      const page = strip(read(f));
      const gate = page.indexOf('practitioner.role !== "owner"');
      const call = page.indexOf("await loadFinderState(");
      expect(gate, f).toBeGreaterThan(-1);
      expect(call, f).toBeGreaterThan(gate);
    }
  });
  it("a client's stored or legal name, preferred name and contact details never reach the browser through the finder", () => {
    const html = (() => {
      const el = mountFinder();
      type(el, "ada");
      return el.outerHTML;
    })();
    expect(html).not.toMatch(/preferred|legal|email|phone|@/i);
  });
  it("a last visit date is never put in a log, an analytics event or a URL", () => {
    for (const f of [
      "app/(app)/financials/statements/page.tsx",
      "app/(app)/financials/statements/client-finder.tsx",
      "app/(app)/financials/statements/clients-view.tsx",
      "lib/finance/statement-screen.ts",
      "lib/finance/statement-directory-read.ts",
    ]) {
      const code = strip(read(f));
      expect(code, f).not.toMatch(/console\.|logger|analytics|posthog|sentry|captureException|track\(|capture\(/i);
    }
    const screen = strip(read("lib/finance/statement-screen.ts"));
    for (const fn of ["tabHref", "clientsListHref", "clientStatementHref"]) {
      const body = screen.slice(screen.indexOf(`export function ${fn}`), screen.indexOf("}", screen.indexOf(`export function ${fn}`)));
      expect(body, fn).not.toMatch(/lastVisit|last_visit/i);
    }
    const finder = strip(read("app/(app)/financials/statements/client-finder.tsx"));
    expect(finder.match(/lastVisits/g)?.length).toBeGreaterThan(0);
    expect(finder).not.toMatch(/router\.push\([^)]*lastVisit/);
    expect(finder).not.toMatch(/href=\{[^}]*lastVisit/);
  });
});
describe("read-only, owner-gated, no new write surface", () => {
  const files = [
    "app/(app)/financials/statements/page.tsx",
    "app/(app)/financials/statements/[clientId]/page.tsx",
    "app/(app)/financials/statements/clients-view.tsx",
    "app/(app)/financials/statements/client-statement-view.tsx",
    "app/(app)/financials/statements/client-finder.tsx",
    "app/(app)/financials/statements/statements-chrome.tsx",
    "lib/finance/statement-screen.ts",
    "lib/finance/statement-finder-keys.ts",
    "lib/finance/statement-csv.ts",
    "lib/finance/owner-client-statement.ts",
    "app/(app)/financials/statements/statement-print-view.tsx",
    "app/(app)/financials/statements/print-button.tsx",
    "app/(app)/financials/statements/[clientId]/print/page.tsx",
    "app/(app)/financials/statements/[clientId]/export.csv/route.ts",
  ];
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  it("none of the new files writes, calls Stripe, mails, texts, uses a service-role client, or declares a server action", () => {
    for (const f of files) {
      const code = strip(read(f));
      for (const bad of [/"use server"/, /\.insert\(|\.update\(|\.upsert\(|\.delete\(|\.rpc\(/, /from ["']stripe|new Stripe/, /resend|nodemailer|sendgrid|twilio/i, /service[-_]?role|createServiceClient|createAdminClient/i, /\bfetch\(/]) {
        expect(code, f).not.toMatch(bad);
      }
    }
  });
  it("both pages refuse a non-owner BEFORE any read", () => {
    for (const f of ["app/(app)/financials/statements/page.tsx", "app/(app)/financials/statements/[clientId]/page.tsx"]) {
      const code = strip(read(f));
      const gate = code.indexOf('practitioner.role !== "owner"');
      expect(gate, f).toBeGreaterThan(-1);
      for (const reader of ["getStudioPaymentJurisdiction(", "loadStatementDirectory(", "loadFinderClients(", "loadLastVisitDates(", "loadClientStatementRead(", "loadOwnerClientStatement("]) {
        const at = code.indexOf(reader);
        if (at > -1) expect(gate, `${f} ${reader}`).toBeLessThan(at);
      }
    }
  });
  it("the pages are never cached, and the client id comes from the URL only to be verified by the read module", () => {
    for (const f of ["app/(app)/financials/statements/page.tsx", "app/(app)/financials/statements/[clientId]/page.tsx"]) expect(read(f)).toMatch(/export const dynamic = "force-dynamic"/);
    expect(read("app/(app)/financials/statements/[clientId]/page.tsx")).toMatch(/loadOwnerClientStatement\(\{ practitioner, studio, clientId/);
  });
});

describe("a partly paid visit reads Part paid on the statement", () => {
  const part = visit({ appointmentId: "a-part", localDate: "2026-11-21", feeCandidates: [{ source: "settlement_quote" as const, cents: 12000 }], lines: [{ kind: "collected_e_transfer", cents: 8000 }, { kind: "still_owes_note", cents: null }] });
  const none = visit({ appointmentId: "a-none", localDate: "2026-11-22", feeCandidates: [{ source: "settlement_quote" as const, cents: 9000 }], lines: [{ kind: "still_owes_note", cents: null }] });
  it("labels money collected but still owing as Part paid, and nothing collected as Not paid", () => {
    const doc = docFor([part, none]);
    expect(doc.visits.map((v) => v.state)).toEqual(["confirmed_unpaid", "confirmed_unpaid"]);
    const out = html(createElement(ClientStatementView, stmtProps(doc)));
    expect(out.match(/>Part paid</g)?.length).toBe(1);
    expect(out.match(/>Not paid</g)?.length).toBe(1);
  });
});

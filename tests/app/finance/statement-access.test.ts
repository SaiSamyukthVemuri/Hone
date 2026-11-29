import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";

// HON-64 Slice A, group 5 (owner-only) at the unit level. The DB/RLS and browser halves need an owned stack and run at the stacked rehearsal.
const ROOT = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

vi.mock("server-only", () => ({}));
const createClient = vi.fn(async () => {
  throw new Error("a client must NOT be constructed for a non-owner");
});
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClient() }));

describe("a non-owner is refused before any client or query exists", () => {
  it("every non-owner role gets { access: 'refused' } and no Supabase client is built", async () => {
    const { loadStatementView } = await import("@/lib/finance/statement-read");
    for (const role of ["practitioner", "staff", "member", "", "OWNER", "owner "]) {
      createClient.mockClear();
      const v = await loadStatementView({ role }, { id: "s1", timezone: "America/Toronto" }, "2026-11", "cad");
      expect(v).toEqual({ access: "refused" });
      expect(createClient).not.toHaveBeenCalled();
    }
  });
  it("the owner gate is the first statement of the loader and of the page's export", () => {
    const src = read("lib/finance/statement-read.ts");
    const body = src.slice(src.indexOf("export async function loadStatementView"));
    expect(body.indexOf('practitioner.role !== "owner"')).toBeGreaterThan(-1);
    expect(body.indexOf('practitioner.role !== "owner"')).toBeLessThan(body.indexOf("createClient"));
    const page = read("app/(app)/financials/statement/page.tsx");
    expect(page.indexOf('practitioner.role !== "owner"')).toBeLessThan(page.indexOf("getStudioPaymentJurisdiction("));
  });
  it("an owner whose money read errors gets an unavailable view, never an empty statement", async () => {
    const { loadStatementView } = await import("@/lib/finance/statement-read");
    const failing = { from: () => ({ select: () => ({ eq: () => ({ gte: () => ({ lt: () => ({ order: () => ({ limit: async () => ({ data: null, error: { message: "boom" } }) }) }) }) }) }) }) } as unknown as SupabaseClient;
    const v = await loadStatementView({ role: "owner" }, { id: "s1", timezone: "America/Toronto" }, "2026-11", "cad", failing);
    expect(v).toEqual({ access: "granted", ok: false, reason: "read_failed" });
  });
  it("a failed read of ANY money table, the legacy manual-fee ledger included, makes the whole statement unavailable, never a partial month", async () => {
    const { loadStatementView } = await import("@/lib/finance/statement-read");
    const ok = (data: unknown[]) => ({ data, error: null });
    const fake = (results: Record<string, { data: unknown[] | null; error: unknown }>) =>
      ({
        from: (t: string) => {
          const chain: unknown = new Proxy(() => undefined, {
            get: (_x, prop) => (prop === "then" ? (res: (v: unknown) => void) => res(results[t]) : () => chain),
          });
          return chain;
        },
      }) as unknown as SupabaseClient;
    const healthy = {
      appointments: ok([{ id: "a1", starts_at: "2026-11-03T15:00:00Z", practitioner_id: "p1", service_id: null, clients: null }]),
      sessions: ok([{ id: "s1", appointment_id: "a1" }]),
      payment_charge_attempts: ok([]),
      appointment_settlements: ok([]),
      manual_fee_charge_attempts: ok([]),
      visit_bills: ok([]),
      visit_external_payments: ok([]),
      payment_refunds: ok([]),
      payment_refund_reviews: ok([]),
      services: ok([]),
      practitioners: ok([]),
    };
    const good = await loadStatementView({ role: "owner" }, { id: "s1", timezone: "America/Toronto" }, "2026-11", "cad", fake({ ...healthy, practitioners: ok([{ id: "p1", display_name: "  Synthetic Practitioner " }]) }));
    expect(good).toMatchObject({ access: "granted", ok: true, practitionerNames: { p1: "Synthetic Practitioner" } });
    // a failed NAME read never changes a figure and never fails the statement; the name is simply absent
    const noNames = await loadStatementView({ role: "owner" }, { id: "s1", timezone: "America/Toronto" }, "2026-11", "cad", fake({ ...healthy, practitioners: { data: null, error: { message: "boom" } } }));
    expect(noNames).toMatchObject({ access: "granted", ok: true, practitionerNames: {} });
    for (const t of ["sessions", "payment_charge_attempts", "appointment_settlements", "manual_fee_charge_attempts", "visit_bills", "visit_external_payments", "payment_refunds", "payment_refund_reviews"] as const) {
      const v = await loadStatementView({ role: "owner" }, { id: "s1", timezone: "America/Toronto" }, "2026-11", "cad", fake({ ...healthy, [t]: { data: null, error: { message: "boom" } } }));
      expect(v, t).toEqual({ access: "granted", ok: false, reason: "read_failed" });
    }
  });
  it("an owner of a studio with no payment currency gets nothing totalled", async () => {
    const { loadStatementView } = await import("@/lib/finance/statement-read");
    expect(await loadStatementView({ role: "owner" }, { id: "s1", timezone: "America/Toronto" }, "2026-11", null)).toEqual({ access: "granted", ok: false, reason: "currency_unknown" });
  });
});

describe("source guards", () => {
  const files = [
    "lib/finance/statement.ts",
    "lib/finance/statement-period.ts",
    "lib/finance/statement-copy.ts",
    "lib/finance/statement-read.ts",
    "app/(app)/financials/statement/page.tsx",
    "app/(app)/financials/statement/statement-view.tsx",
  ];
  it("reads through the invoker client only: no admin client, no service role, no RPC, no write, no Stripe", () => {
    for (const f of files) {
      const src = read(f);
      expect(src, f).not.toMatch(/createAdminClient|service_role|SERVICE_ROLE|\.rpc\(|\.insert\(|\.update\(|\.upsert\(|\.delete\(|from "stripe"|@\/lib\/stripe/);
    }
  });
  it("the page is never cached", () => {
    expect(read("app/(app)/financials/statement/page.tsx")).toContain('export const dynamic = "force-dynamic"');
  });
  it("/financials (FIN-01A) is untouched by this surface: none of its files imports or links the statement", () => {
    for (const f of ["app/(app)/financials/page.tsx", "app/(app)/financials/financial-spine.tsx", "lib/finance/financial-briefing.ts", "lib/finance/financial-briefing-model.ts"]) {
      expect(read(f), f).not.toMatch(/finance\/statement|financials\/statement|\.\/statement/);
    }
  });
  it("no print, export, download or mutation surface exists on the statement", () => {
    const src = files.map(read).join("\n");
    expect(src).not.toMatch(/window\.print|text\/csv|download=|Content-Disposition|"use server"/i);
    // The ONE permitted form is the month picker, which is the shared MonthControls (a GET to this page with a single month field and one submit button).
    // The statement view itself carries no form, button or input of its own.
    const view = read("app/(app)/financials/statement/statement-view.tsx");
    expect(view).not.toMatch(/<form\b|<button\b|<input\b|<textarea|<select|onSubmit|formAction/i);
    expect(view).toMatch(/<MonthControls base="\/financials\/statement"/);
    const chrome = read("app/(app)/financials/statements/statements-chrome.tsx");
    // HON-109: the month picker is the shared PendingGetForm in NATIVE mode, which renders the same navigation-only GET form (the browser submits and
    // the history entry is the browser's) and only adds a pending flag. The chrome itself must still hold exactly ONE form and ONE submit control, and
    // neither may be a plain post: the form's markup is pinned in the component that renders it.
    expect(chrome.match(/<form\b/gi)).toBeNull();
    expect(chrome.match(/<PendingGetForm\b/g)?.length).toBe(1);
    expect(chrome).toMatch(/<PendingGetForm native action=\{base\}/);
    expect(chrome.match(/<button\b/gi)).toBeNull();
    expect(chrome.match(/<PendingSubmit\b/g)?.length).toBe(1);
    // Code only: the component's header comment talks about `<form method="get">` in prose.
    const pendingForm = read("components/pending-get-form.tsx").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    expect(pendingForm.match(/<form\b/g)?.length).toBe(1);
    expect(pendingForm).toMatch(/<form key=\{appliedAddress\} \{\.\.\.rest\} action=\{action\} method="get"/);
    expect(pendingForm.match(/<button\b/g)?.length).toBe(1);
    expect(pendingForm).toMatch(/<button type="submit"/);
    expect(pendingForm).not.toMatch(/method="post"|"use server"|<input\b|<textarea|<select/i);
    // `formaction` appears only as a read of the submitter (a submitter with its own formaction is left to the browser), never as a prop it sets.
    expect(pendingForm.match(/formaction/gi)?.length).toBe(1);
    expect(pendingForm).toMatch(/hasAttribute\("formaction"\)/);
    const picker = read("app/(app)/financials/statements/month-picker-input.tsx");
    expect(picker.match(/<input\b/gi)?.length).toBe(1);
    expect(picker).toMatch(/type="month"\s+name="month"/);
    // the only other input is the hidden view field the client statement's month form carries; nothing here posts, uploads or reads free text
    expect(src).not.toMatch(/method="post"|method='post'|formAction|<textarea|<select|type="(file|password|text)"/i);
  });
  it("the money tables it reads are exactly the owner-readable ones, plus appointments, sessions and services", () => {
    const src = read("lib/finance/statement-read.ts");
    const tables = [...src.matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]).sort();
    // The money tables are read through the ONE shared reader (statement-money-read.ts: card, settlements, legacy fees AND the split-payments ledger), so the studio statement cannot
    // omit what the client statement and analytics show (HON-123, Codex P1). This file itself reads only appointments, practitioners and services.
    expect([...new Set(tables)]).toEqual(["appointments", "practitioners", "services"]);
    expect(src).toMatch(/readMoneyForAppointments\(supabase, studio\.id, ids\)/);
    const shared = [...read("lib/finance/statement-money-read.ts").matchAll(/\.from\("([a-z_]+)"\)/g)].map((m) => m[1]);
    expect([...new Set(shared)].sort()).toEqual(expect.arrayContaining(["appointment_settlements", "manual_fee_charge_attempts", "payment_charge_attempts", "payment_refund_reviews", "payment_refunds", "sessions", "visit_bills", "visit_external_payments"]));
  });
});

describe("month range (Insurance P1): an absurd month never reaches date arithmetic or a query", () => {
  const owner = { role: "owner" };
  const studio = { id: "s1", timezone: "America/Toronto" };
  const noQuery = { from: () => { throw new Error("no query may run for an out-of-range month"); } } as unknown as SupabaseClient;
  it("9999-12, 0000-01, 0001-01 and 1999-12 are refused as out of range, with no throw and no query", async () => {
    const { loadStatementView } = await import("@/lib/finance/statement-read");
    for (const m of ["9999-12", "0000-01", "0001-01", "1999-12", "3000-01"]) {
      expect(await loadStatementView(owner, studio, m, "cad", noQuery), m).toEqual({ access: "granted", ok: false, reason: "month_out_of_range" });
    }
  });
  it("isStatementMonth accepts 2000-01 through the current month and nothing else", async () => {
    const { isStatementMonth } = await import("@/lib/finance/statement-period");
    expect(isStatementMonth("2000-01", "2026-11")).toBe(true);
    expect(isStatementMonth("2026-11", "2026-11")).toBe(true);
    for (const m of ["2026-12", "9999-12", "0000-01", "0001-12", "1999-12", "2026-13", "2026-1", "abc", undefined]) expect(isStatementMonth(m, "2026-11"), String(m)).toBe(false);
  });
});

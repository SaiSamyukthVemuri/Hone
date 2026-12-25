// @vitest-environment jsdom
import { createHmac, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { act as render, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { adminQuery, asRole, closePool } from "./helpers/harness";
import { act, call, copay, insure, on, pay, position, raw, sent, studio, studios, visit, type Studio } from "./helpers/insurance";

// What the client is asked for on a $200 visit with a $30 copay, in every place that asks: the portal, the statement, the payment form, the owner's
// unpaid list and the receipt email. The app's own readers run against the database. An amount belongs to the client only when somebody recorded it as theirs.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const API = process.env.E2E_SUPABASE_URL ?? "http://127.0.0.1:54321";
const SECRET = process.env.HONE_LOCAL_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
const S = vi.hoisted(() => ({ server: null as unknown, admin: null as unknown, studioId: "" }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/stripe/server", async (actual) => ({ ...(await actual<object>()), inferStripeLivemode: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => S.server }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => S.admin }));
vi.mock("@/lib/supabase/queries", async (actual) => ({ ...(await actual<object>()), getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p", role: "owner", active: true }, studio: { id: S.studioId, timezone: "America/Toronto" } }) }));

const { listPortalPartPaidVisits } = await import("@/lib/portal/part-paid");
const { loadOwnerClientStatement } = await import("@/lib/finance/owner-client-statement");
const { loadUnpaidAttention } = await import("@/lib/dashboard/unpaid-attention");
const { getSplitStateAction } = await import("@/app/(app)/visit-payment-actions");
const { SplitVisitPayments } = await import("@/components/split-visit-payments");
const { loadOwnerRecordedPaymentReceiptView } = await import("@/lib/billing/owner-recorded-payment-receipt-view");
const { withoutTreatmentRows } = await import("@/lib/billing/receipt-number");
const { renderReceiptEmail } = await import("@/lib/email/templates/payment-receipt");

function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ iss: "supabase-demo", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}`;
  return `${body}.${createHmac("sha256", SECRET).update(body).digest("base64url")}`;
}
const rest = (claims: Record<string, unknown>): SupabaseClient =>
  createClient(API, jwt({ role: "anon" }), { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${jwt(claims)}` } } });

let us: Studio;
beforeAll(async () => {
  us = await studio("usd");
  S.studioId = us.id; S.server = rest({ role: "authenticated", sub: us.ownerUser }); S.admin = rest({ role: "service_role" });
  vi.stubEnv("HONE_DASHBOARD_UNPAID_ENABLED", "true");
}, 60_000);
afterAll(async () => { vi.unstubAllEnvs(); for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

// A client of their own for each case, because a statement adds up all of a client's visits.
type Case = { s: Studio; plan: string; second: string | null; v: string };
let day = 0;
async function insured(x: { second?: boolean } = {}): Promise<Case> {
  const client = (await adminQuery(`insert into public.clients (studio_id, name, date_of_birth, address) values ($1, 'Synthetic Client', '1990-01-02', '1 Example Street') returning id`, [us.id])).rows[0].id as string;
  const s = { ...us, client }, plan = await insure(s, { copay_minor: 3000 });
  const second = x.second ? await insure(s, { rank: "secondary", details: { member_id: "S2" } }) : null;
  const v = await visit(s, on(-(1 + (day++ % 20))));
  expect(await copay(s, v, 3000)).toEqual(["created", "recorded"]);
  return { s, plan, second, v };
}
const saved = async (r: Promise<{ result: string }>) => expect((await r).result).toBe("saved");

async function filledIn({ s, v }: Case): Promise<number> {
  const got = await getSplitStateAction(v);
  if (!got.state) return 0;
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  render(() => root.render(createElement(SplitVisitPayments, { appointmentId: v, currency: s.currency, country: "US", state: got.state!, insurance: got.insurance ?? null, onChanged: () => {} })));
  const value = host.querySelector<HTMLInputElement>("#split-add-payment input[inputmode=decimal]")?.value ?? "";
  render(() => root.unmount()); host.remove();
  return value === "" ? 0 : Math.round(Number(value) * 100);
}
async function asked(c: Case) {
  const { s, v } = c, now = new Date();
  const portal = await listPortalPartPaidVisits({ studioId: s.id, clientId: s.client });
  const unpaid = await loadUnpaidAttention({ studioId: s.id, studioTimezone: "America/Toronto", viewerIsOwner: true, now, windowDays: null });
  const statement = await loadOwnerClientStatement({ practitioner: { id: s.owner, role: "owner" } as never, studio: { id: s.id, name: "Synthetic", timezone: "America/Toronto" } as never, clientId: s.client, monthParam: undefined, viewParam: "history", now });
  if (!portal || !unpaid.ok || !statement.ok) throw new Error("a reader failed");
  const row = unpaid.items.find((x) => x.appointmentId === v);
  const due = statement.document.balanceDue;
  return {
    portal: portal.find((x) => x.id === v)?.money?.owedCents ?? 0,
    unpaidList: row?.balance.kind === "owed" ? row.balance.outstandingCents : 0,
    statement: due.kind === "established" ? due.cents : 0,
    paymentForm: await filledIn(c),
  };
}
const nothing = { portal: 0, unpaidList: 0, statement: 0, paymentForm: 0 };
// The form may also stay empty: a person then types the amount.
async function asksFor(c: Case, cents: number) {
  const { paymentForm, ...places } = await asked(c);
  // The portal shows no balance of an insured visit at all: what is open there holds the insurer's part.
  expect.soft(places).toEqual({ portal: 0, unpaidList: cents, statement: cents });
  expect.soft([0, cents]).toContain(paymentForm);
}

describe("while nobody has recorded the client's share", () => {
  it("before a claim exists", async () => expect(await asked(await insured())).toEqual(nothing));
  it("while the claim waits", async () => { const c = await insured(); await sent(c.s, c.v, c.plan); expect(await asked(c)).toEqual(nothing); });
  it.each(["rejected", "denied", "corrected", "closed"])("when the claim is %s", async (status) => {
    const c = await insured();
    await saved(act(c.s, await sent(c.s, c.v, c.plan), status, { reason: "Synthetic" }));
    expect(await asked(c)).toEqual(nothing);
  });
  it("when the insurer paid a part", async () => {
    const c = await insured();
    await saved(pay(c.s, await sent(c.s, c.v, c.plan), { paid: 10000 }));
    expect(await position(c.s, c.v)).toEqual({ total: 20000, kept: 13000, open: 7000 });
    expect(await asked(c)).toEqual(nothing);
  });
});

describe("a recorded share, and nothing more", () => {
  it.each([[3000, 0], [0, 0], [5000, 2000]])("the insurer paid $100, share of %i cents, $30 paid: asks for %i", async (share, open) => {
    const c = await insured();
    await saved(pay(c.s, await sent(c.s, c.v, c.plan), { paid: 10000, share }));
    await asksFor(c, open);
  });
  it.each([[3000, 0], [0, 0], [5000, 2000]])("the insurer answered and none of its money is here, share of %i cents: asks for %i", async (share, open) => {
    const c = await insured();
    await saved(pay(c.s, await sent(c.s, c.v, c.plan), { paid: 0, off: 1000, share }));
    expect(await position(c.s, c.v)).toEqual({ total: 19000, kept: 3000, open: 16000 });
    await asksFor(c, open);
  });
  it.each([[3000, 0], [0, 0], [5000, 2000], [20000, 17000]])("a denied claim, share of %i cents, $170 of $200 open: asks for %i", async (share, open) => {
    const c = await insured(), claim = await sent(c.s, c.v, c.plan);
    await saved(act(c.s, claim, "denied", { reason: "Synthetic" }));
    await saved(act(c.s, claim, "client_share", { client_minor: share }));
    expect(await position(c.s, c.v)).toEqual({ total: 20000, kept: 3000, open: 17000 });
    await asksFor(c, open);
  });
});

describe("a second insurer, after the first paid $100 and left the client the $30 they paid", () => {
  async function two() {
    const c = await insured({ second: true });
    const a = await sent(c.s, c.v, c.plan), b = await sent(c.s, c.v, c.second!);
    await saved(pay(c.s, a, { paid: 10000, share: 3000 }));
    return { c, b };
  }
  it("that has not answered: asks for nothing", async () => expect(await asked((await two()).c)).toEqual(nothing));
  it("that denied, with nobody named for the rest: asks for nothing", async () => {
    const { c, b } = await two();
    await saved(act(c.s, b, "denied", { reason: "Synthetic" }));
    expect(await asked(c)).toEqual(nothing);
  });
  it("that pays the rest: asks for nothing", async () => {
    const { c, b } = await two();
    await saved(pay(c.s, b, { paid: 7000, share: 3000 }));
    expect(await position(c.s, c.v)).toMatchObject({ open: 0 });
    expect(await asked(c)).toEqual(nothing);
  });
  it("that pays a part, with the same share: asks for nothing", async () => {
    const { c, b } = await two();
    await saved(pay(c.s, b, { paid: 4000, share: 3000 }));
    expect(await position(c.s, c.v)).toMatchObject({ open: 3000 });
    expect(await asked(c)).toEqual(nothing);
  });
});

describe("later corrections", () => {
  it("an insurer payment taken back leaves the client's own payment alone and asks for nothing", async () => {
    const c = await insured(), id = randomUUID();
    await saved(pay(c.s, await sent(c.s, c.v, c.plan), { paid: 15000, off: 2000, share: 3000, id }));
    expect(await asked(c)).toEqual(nothing);
    expect(await call(us.ownerUser, "insurance_reverse_payment", { p_studio_id: us.id, p_payment_id: id, p_reason: "Synthetic" })).toBe("saved");
    expect(await position(c.s, c.v)).toEqual({ total: 20000, kept: 3000, open: 17000 });
    expect(await asked(c)).toEqual(nothing);
  });
  it("the client's copay handed back does not make the insurer's part theirs", async () => {
    const c = await insured();
    await sent(c.s, c.v, c.plan);
    const own = (await adminQuery(`select id from public.visit_external_payments where appointment_id = $1`, [c.v])).rows[0].id as string;
    const back = await call<{ status: string }>(us.ownerUser, "request_payment_refund", { p_studio_id: us.id, p_appointment_id: c.v, p_attempt_id: null, p_external_payment_id: own, p_amount_cents: 3000, p_kind: "payment_reversal", p_reason: "Synthetic", p_submission_id: randomUUID() });
    expect(back.status).toBe("succeeded");
    const { paymentForm, ...places } = await asked(c);
    expect(places).toEqual({ portal: 0, unpaidList: 0, statement: 0 });
    expect(paymentForm).toBeLessThanOrEqual(3000);
  });
  it("an insurer's payment can't be refunded to the client", async () => {
    const c = await insured();
    await saved(pay(c.s, await sent(c.s, c.v, c.plan), { paid: 15000 }));
    const theirs = (await adminQuery(`select external_payment_id as id from public.insurance_payments where appointment_id = $1`, [c.v])).rows[0].id as string;
    const args = { p_studio_id: us.id, p_appointment_id: c.v, p_attempt_id: null, p_external_payment_id: theirs, p_amount_cents: 15000, p_kind: "payment_reversal", p_reason: "Synthetic", p_submission_id: randomUUID() };
    await call(us.ownerUser, "request_payment_refund", args).catch(() => undefined);
    expect((await adminQuery(`select count(*)::int as n from public.payment_refunds where appointment_id = $1`, [c.v])).rows[0].n).toBe(0);
  });
});

it("the client's receipt and its email name the copay, ask for nothing, and never show what the insurer paid", async () => {
  const c = await insured(), claim = await sent(c.s, c.v, c.plan);
  const email = async (id: string) => {
    const view = await loadOwnerRecordedPaymentReceiptView({ viewer: { role: "owner" }, studioId: c.s.id, clientId: c.s.client, reference: { source: "visit_external_payment", id } });
    return view.ok ? renderReceiptEmail(withoutTreatmentRows(view.document)).text : null;
  };
  const own = (await adminQuery(`select id from public.visit_external_payments where appointment_id = $1`, [c.v])).rows[0].id as string;
  const before = await email(own);
  await saved(pay(c.s, claim, { paid: 10000, share: 3000 }));
  const theirs = (await adminQuery(`select external_payment_id as id from public.insurance_payments where appointment_id = $1`, [c.v])).rows[0].id as string;
  for (const text of [before, await email(own)]) {
    expect(text).toContain("$30.00");
    expect(text).not.toMatch(/170\.00|100\.00|70\.00|balance|owe|amount due/i);
  }
  expect(await email(theirs)).toBeNull();
  const shown = await asRole("service_role", async (q) => {
    await q(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    return (await q(`select payment_id from public.list_client_payment_receipts($1, $2)`, [us.id, c.s.client])).rows as { payment_id: string }[];
  });
  expect(shown.map((r) => r.payment_id)).toEqual([own]);
});

import { createHmac, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { loadQuickbooksExport, type QuickbooksExport } from "@/lib/finance/quickbooks-read";
import { adminQuery, adminTx, closePool, seedStudio, type SeededStudio } from "./helpers/harness";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
// Money tables are not granted to the service role, so read as the studio owner through RLS, as tests/db/statement-reads.db.test.ts does.
const LOCAL_JWT_SECRET = process.env.HONE_LOCAL_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ iss: "supabase-demo", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...claims });
  const sig = createHmac("sha256", LOCAL_JWT_SECRET).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}
function restAs(userId: string): SupabaseClient {
  return createClient(E2E_SUPABASE_URL, jwt({ role: "anon" }), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt({ role: "authenticated", sub: userId })}` } },
  });
}

// Acceptance for PD-P17-02: keep the visit-date export and add a transaction-date export.
// exportFor is the one place these tests choose the basis. Point it at the option OPS builds.
type Basis = "visit" | "transaction";
async function exportFor(from: string, to: string, basis: Basis): Promise<QuickbooksExport> {
  const load = loadQuickbooksExport as unknown as (...a: unknown[]) => Promise<QuickbooksExport>;
  return load({ role: "owner" }, { id: S.studioId, timezone: "America/Toronto" }, "cad", from, to, restAs(S.userId), { dateBasis: basis });
}
const rowsOf = (r: QuickbooksExport) => {
  if (r.access !== "granted" || !r.ok) throw new Error(`export failed: ${JSON.stringify(r)}`);
  return r.rows.map((x) => ({ date: x.localDate, type: x.type, cents: x.cents }));
};

let S: SeededStudio;
beforeAll(async () => {
  S = await seedStudio("qa-acc-p17-02");
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [S.studioId]);
  const appt = randomUUID();
  await adminQuery(`insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
    values ($1,$2,$3,$4,'2026-11-20T15:00:00Z','2026-11-20T16:00:00Z',60,'completed')`, [appt, S.studioId, S.practitionerId, S.clientId]);
  const bill = randomUUID();
  const paid = randomUUID();
  await adminQuery(`insert into public.visit_bills (id, studio_id, appointment_id, currency, total_cents, created_by_practitioner_id, created_at)
    values ($1,$2,$3,'cad',10000,$4,'2026-11-20T16:00:00Z')`, [bill, S.studioId, appt, S.practitionerId]);
  await adminQuery(`insert into public.visit_external_payments (id, studio_id, appointment_id, bill_id, method, amount_cents, currency, state, submission_id,
      recorded_by_practitioner_id, recorded_at, confirmed_by_practitioner_id, confirmed_at)
    values ($1,$2,$3,$4,'paid_cash',10000,'cad','confirmed',gen_random_uuid(),$5,'2026-11-20T16:05:00Z',$5,'2026-11-20T16:05:00Z')`,
    [paid, S.studioId, appt, bill, S.practitionerId]);
  await adminQuery(`insert into public.payment_refunds (studio_id, appointment_id, external_payment_id, amount_cents, currency, kind, reason, status, submission_id,
      requested_by_practitioner_id, requested_at, confirmed_by_practitioner_id, confirmed_at)
    values ($1,$2,$3,3000,'cad','payment_reversal','Synthetic partial refund','succeeded',gen_random_uuid(),$4,'2026-12-16T03:00:00Z',$4,'2026-12-16T03:00:00Z')`,
    [S.studioId, appt, paid, S.practitionerId]);
  // The guard triggers stamp these times with now() on insert, so backdate them with triggers off.
  await adminTx(async (q) => {
    await q("set local session_replication_role = replica");
    await q(`update public.visit_external_payments set recorded_at = '2026-11-20T16:05:00Z', confirmed_at = '2026-11-20T16:05:00Z' where id = $1`, [paid]);
    await q(`update public.payment_refunds set requested_at = '2026-12-16T03:00:00Z', confirmed_at = '2026-12-16T03:00:00Z' where external_payment_id = $1`, [paid]);
  });
});
afterAll(async () => { await closePool(); });

describe("PD-P17-02 acceptance: visit-date export is kept", () => {
  it("November by visit date holds the payment and the December refund, both dated by the visit", async () => {
    expect(rowsOf(await exportFor("2026-11-01", "2026-11-30", "visit"))).toEqual([
      { date: "2026-11-20", type: "Payment", cents: 10000 },
      { date: "2026-11-20", type: "Refund", cents: -3000 },
    ]);
  });
});

describe("PD-P17-02 acceptance: transaction-date export", () => {
  it("November by transaction date holds only the payment", async () => {
    expect(rowsOf(await exportFor("2026-11-01", "2026-11-30", "transaction"))).toEqual([{ date: "2026-11-20", type: "Payment", cents: 10000 }]);
  });
  it("December by transaction date holds the refund on the studio's local day it was recorded", async () => {
    expect(rowsOf(await exportFor("2026-12-01", "2026-12-31", "transaction"))).toEqual([{ date: "2026-12-15", type: "Refund", cents: -3000 }]);
  });
  it("the two bases add up to the same money over a range that covers both dates", async () => {
    const sum = (r: QuickbooksExport) => rowsOf(r).reduce((n, x) => n + x.cents, 0);
    const byVisit = sum(await exportFor("2026-11-01", "2026-12-31", "visit"));
    const byTxn = sum(await exportFor("2026-11-01", "2026-11-30", "transaction")) + sum(await exportFor("2026-12-01", "2026-12-31", "transaction"));
    expect(byTxn).toBe(byVisit);
  });
});

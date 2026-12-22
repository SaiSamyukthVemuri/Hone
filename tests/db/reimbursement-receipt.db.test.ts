import { createHmac } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadReimbursementReceipt } from "@/lib/finance/reimbursement-receipt-read";
import { localDateString } from "@/lib/booking/tz";
import { adminQuery, asUser, closePool, seedMember } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({ getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "CA", currency: "cad" } }) }));

// The receipt's reads through the real REST layer as a signed-in user, so row-level security decides every row. Synthetic data only.
const API = process.env.E2E_SUPABASE_URL ?? "http://127.0.0.1:54321";
const SECRET = process.env.HONE_LOCAL_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ iss: "supabase-demo", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...claims })}`;
  return `${body}.${createHmac("sha256", SECRET).update(body).digest("base64url")}`;
}
const restAs = (userId: string): SupabaseClient => createClient(API, jwt({ role: "anon" }), {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { headers: { Authorization: `Bearer ${jwt({ role: "authenticated", sub: userId })}` } },
});

let a: PaymentScenario;
let b: PaymentScenario;
let day: string;
let now: Date;
let timezone: string;

beforeAll(async () => {
  const bookedService = { name: "Electrolysis", priceCents: 4500 };
  a = await seedEligibleQuickCheckoutScenario({ label: "insreceipt-a", bookedService });
  b = await seedEligibleQuickCheckoutScenario({ label: "insreceipt-b", bookedService });
  const recorded = await asUser(a.practitionerUserId, async (q) => (await q(`select * from public.record_appointment_settlement($1,$2,$3,$4,$5,$6)`, [a.studioId, a.appointmentId, "paid_cash", 4500, null, true])).rows[0] as { result: string });
  expect(recorded.result).toBe("recorded");
  const row = (await adminQuery(`select a.starts_at, s.timezone from public.appointments a join public.studios s on s.id = a.studio_id where a.id = $1`, [a.appointmentId])).rows[0] as { starts_at: string; timezone: string };
  timezone = row.timezone;
  now = new Date(Math.max(Date.now(), new Date(row.starts_at).getTime()));
  day = localDateString(new Date(row.starts_at), timezone);
}, 120_000);

afterAll(async () => {
  for (const s of [a, b]) if (s) await cleanupPaymentScenario(s.studioId).catch(() => undefined);
  await closePool();
}, 120_000);

const load = (userId: string, clientId: string, role = "owner") => loadReimbursementReceipt({
  practitioner: { role }, clientId, from: day, to: day, now, supabaseClient: restAs(userId),
  studio: { id: a.studioId, name: "Studio A", timezone, legal_entity_name: null, address: null, owner_email: "owner@example.com", postcare_contact_email: null },
});

describe("the insurer receipt through the real REST layer", () => {
  it("lists the owner's paid visit, with tax unknown when none was recorded", async () => {
    expect(await load(a.practitionerUserId, a.clientId)).toMatchObject({ ok: true, receipt: { visits: [{ appointmentId: a.appointmentId, serviceName: "Electrolysis", paidCents: 4500, taxCents: null }], leftOut: [] } });
  });
  it("names the practitioner set on the chart instead of the one the visit was booked with", async () => {
    const performer = await seedMember({ studioId: a.studioId, userId: a.practitionerUserId, practitionerId: a.practitionerId, clientId: a.clientId }, "performer");
    await asUser(a.practitionerUserId, (q) => q(`select public.set_session_performer($1::uuid, $2::uuid, $3::uuid)`, [a.sessionId, a.clientId, performer.practitionerId]));
    expect(await load(a.practitionerUserId, a.clientId)).toMatchObject({ ok: true, receipt: { visits: [{ appointmentId: a.appointmentId, practitioners: [{ id: performer.practitionerId, name: "Member performer" }] }] } });
  });
  it("finds nothing for another studio's client, or for another studio's owner", async () => {
    expect(await load(a.practitionerUserId, b.clientId)).toEqual({ ok: false, refusal: "not_found" });
    expect(await load(b.practitionerUserId, a.clientId)).toEqual({ ok: false, refusal: "not_found" });
  });
  it("refuses a role that is not the owner", async () => {
    expect(await load(a.practitionerUserId, a.clientId, "practitioner")).toEqual({ ok: false, refusal: "not_owner" });
  });
});

import { createHmac, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { cleanupPaymentScenario, seedQuickCheckoutScenario, type PaymentScenario } from "./helpers/payment-seed";

vi.mock("server-only", () => ({}));

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
// F27-01: the sales tax report reads through the owner's row-level security, as the app does. Synthetic studios only.
const LOCAL_JWT_SECRET = process.env.HONE_LOCAL_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long";
function jwt(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const head = b64({ alg: "HS256", typ: "JWT" });
  const body = b64({ iss: "supabase-demo", aud: "authenticated", exp: Math.floor(Date.now() / 1000) + 3600, ...claims });
  return `${head}.${body}.${createHmac("sha256", LOCAL_JWT_SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
const restAs = (userId: string): SupabaseClient => createClient(E2E_SUPABASE_URL, jwt({ role: "anon" }), {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { headers: { Authorization: `Bearer ${jwt({ role: "authenticated", sub: userId })}` } },
});

const ACTOR = randomUUID();
const created: string[] = [];
type Visit = PaymentScenario & { serviceId: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
type Q = (t: string, p?: unknown[]) => Promise<{ rows: Row[] }>;
const one = (s: Visit, sql: string, params: unknown[]) =>
  (asUser(s.practitionerUserId, ((q: Q) => q(sql, params)) as never) as Promise<{ rows: Row[] }>).then((r) => r.rows[0]);

async function taxedVisit(at: string): Promise<Visit> {
  const s = (await seedQuickCheckoutScenario({ appointmentStatus: "completed", withSession: true, attempt: "none",
    bookedService: { name: "Synthetic service", priceCents: 8000 } })) as Visit;
  created.push(s.studioId);
  await adminQuery(`update public.studios set timezone = 'America/Toronto' where id = $1`, [s.studioId]);
  await adminQuery(`update public.services set active = false where studio_id = $1 and id <> $2`, [s.studioId, s.serviceId]);
  await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'studio_taxes' and mode = 'off'`);
  await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('studio_taxes', $1) on conflict do nothing`, [s.studioId]);
  await adminQuery(`update public.appointments set starts_at = $2::timestamptz, ends_at = $2::timestamptz + interval '1 hour' where id = $1`, [s.appointmentId, at]);
  await one(s, `select * from public.set_studio_tax_settings($1,0,$2,'2020-01-01'::date)`, [s.studioId, "123456789RT0001"]);
  await adminQuery(`select * from public.record_studio_tax_rules($1,1,'visit_date',true,true,'Synthetic accountant','2026-12-01'::date,'REF-1',$2,'support@example.test')`,
    [s.studioId, ACTOR]);
  const tax = (await one(s, `select * from public.create_studio_tax($1,'HST',13000,'2020-01-01'::date,true)`, [s.studioId])).studio_tax_id;
  expect((await one(s, `select * from public.set_studio_tax_service_choice($1,$2,'named_tax',$3,'exclusive')`, [s.studioId, s.serviceId, tax])).result).toBe("saved");
  expect((await one(s, `select * from public.set_studio_tax_collection($1,2,true)`, [s.studioId])).result).toBe("on");
  return s;
}
const settle = (s: Visit, cents: number) => one(s, `select * from public.record_appointment_settlement($1,$2,'paid_cash',$3,null,false)`, [s.studioId, s.appointmentId, cents]);
const load = async (s: Visit, userId = s.practitionerUserId, role = "owner") => {
  const { loadQuickbooksSalesTax } = await import("@/lib/finance/quickbooks-sales-tax-read");
  return loadQuickbooksSalesTax({ role }, { id: s.studioId, timezone: "America/Toronto" }, "cad", "2027-01-01", "2027-01-31", restAs(userId));
};

let A: Visit;
let B: Visit;
beforeAll(async () => {
  A = await taxedVisit("2027-01-15T17:00:00Z");
  B = await taxedVisit("2027-01-15T17:00:00Z");
  expect((await settle(A, 9040)).result).toBe("recorded");
  const b = await settle(B, 9040);
  expect(b.result).toBe("recorded");
  expect((await one(B, `select * from public.supersede_appointment_settlement($1,$2,'paid_cash',4520,'typo',null,false)`, [B.studioId, b.settlement_id])).result).toBe("corrected");
});
afterAll(async () => {
  for (const id of created) await cleanupPaymentScenario(id).catch(() => undefined);
  await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'studio_taxes' and studio_id = any($1::uuid[])`, [created]).catch(() => undefined);
  await closePool();
});

describe("F27-01: the sales tax report reads the posted tax lines as the owner", () => {
  it("writes the studio's taxed sale with its label, rate, net, tax and gross, dated by the visit", async () => {
    const r = await load(A);
    expect(r).toMatchObject({ access: "granted", ok: true });
    if (r.access !== "granted" || !r.ok) return;
    expect(r.rows).toEqual([expect.objectContaining({ localDate: "2027-01-15", type: "Sale", serviceName: "Synthetic service", label: "HST", rateMilliPct: 13000,
      netCents: 8000, taxCents: 1040, grossCents: 9040 })]);
  });
  it("a corrected settlement is left out and only the correction counts", async () => {
    const r = await load(B);
    if (r.access !== "granted" || !r.ok) throw new Error(JSON.stringify(r));
    expect(r.rows.map((x) => [x.type, x.netCents, x.taxCents, x.grossCents])).toEqual([["Sale", 4000, 520, 4520]]);
  });
  it("never shows another studio's sales, even with the other studio's id", async () => {
    const r = await load(A, B.practitionerUserId);
    if (r.access !== "granted") throw new Error("refused");
    expect(r.ok ? r.rows : []).toEqual([]);
  });
  it("a non-owner gets nothing", async () => {
    expect(await load(A, A.practitionerUserId, "practitioner")).toEqual({ access: "refused" });
  });
});

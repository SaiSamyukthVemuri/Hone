import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { clientParts } from "@/lib/insurance/client-part";
import { insurerPaymentIds } from "@/lib/insurance/insurer-payments";
import { adminQuery, asUser, closePool } from "./helpers/harness";
import { act, call, copay, insure, on, pay, prepare, raw, save, sent, studio, studios, visit, type Studio } from "./helpers/insurance";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

// The application's own reader, against the real database as the signed-in person.
const as = (user: string) => ({
  rpc: async (name: string, args: { p_studio_id: string; p_appointment_ids: string[] }) => ({ data: (await asUser(user, (q) => q(`select * from public.${name}($1, $2)`, [args.p_studio_id, args.p_appointment_ids]))).rows, error: null }),
  from: (table: string) => ({ select: (columns: string) => {
    const where: string[] = [], values: unknown[] = [];
    const q = {
      eq: (c: string, v: unknown) => { values.push(v); where.push(`${c} = $${values.length}`); return q; },
      in: (c: string, v: unknown[]) => { values.push(v); where.push(`${c} = any ($${values.length})`); return q; },
      limit: () => q,
      then: (done: (v: unknown) => unknown, failed: (e: unknown) => unknown) => asUser(user, (run) => run(`select ${columns} from public.${table} where ${where.join(" and ")}`, values)).then((r) => done({ data: r.rows, error: null }), failed),
    };
    return q;
  } }),
});
const parts = async (s: Studio, v: string, user = s.ownerUser) => (await clientParts(as(user) as never, s.id, [v]))?.get(v);
const server = async <T>(sql: string, x: unknown[]) => (await adminQuery(sql, x)).rows[0] as T;
const covered = async (s: Studio, v: string) => (await server<{ covered: boolean }>(`select covered from public.insurance_visit_copay($1,$2)`, [s.id, v])).covered;
const inParts = async (s: Studio, v: string) => (await server<{ ok: boolean }>(`select public.visit_takes_bill_payments($1,$2) as ok`, [s.id, v])).ok;
const seen = async (user: string, table: string, v: string) => (await asUser(user, (q) => q(`select 1 from public.${table} where appointment_id = $1`, [v]))).rows.length;
const revision = async (s: Studio) => (await server<{ revision: number }>(`select revision from public.insurance_settings where studio_id = $1`, [s.id])).revision;

const OFF = {
  "the owner turns insurance off": async (s: Studio) => expect((await save(s, s.ownerUser, "settings", s.id, await revision(s), { enabled: false })).result).toBe("saved"),
  "the rollout is turned off for the studio": async (s: Studio) => { await adminQuery(`delete from public.platform_rollout_studios where rollout_key = 'insurance' and studio_id = $1`, [s.id]); },
};

describe.each(Object.entries(OFF))("0672: after %s", (_, off) => {
  let s: Studio, k: string;
  const v: Record<string, string> = {};
  beforeAll(async () => {
    s = await studio("usd"); k = await insure(s, { copay_minor: 3000, amounts_in: "usd" });
    for (const [i, name] of ["sent", "draft", "answered", "undecided", "closed", "closedShare", "none"].entries()) v[name] = await visit(s, on(-1 - i));
    await sent(s, v.sent, k);
    await prepare(s, v.draft, k);
    await copay(s, v.answered, 1000);
    expect((await pay(s, await sent(s, v.answered, k), { paid: 10000, share: 3000 })).result).toBe("saved");
    expect((await pay(s, await sent(s, v.undecided, k), { paid: 10000 })).result).toBe("saved");
    await act(s, await sent(s, v.closed, k), "closed", { reason: "Not going on" });
    const c = await sent(s, v.closedShare, k);
    await pay(s, c, { paid: 10000, share: 3000 });
    await act(s, c, "closed", { reason: "Done" });
    expect(await parts(s, v.none)).toBe("waiting");
    await off(s);
  }, 60_000);

  it("a visit with an open claim is still insured at checkout and is paid in parts", async () => {
    for (const name of ["sent", "draft", "answered", "undecided", "closed", "closedShare"]) expect([name, await covered(s, v[name]), await inParts(s, v[name])]).toEqual([name, true, true]);
  });
  it("nothing is asked of the client while a claim waits, and only the rest of the share after it", async () => {
    expect([await parts(s, v.sent), await parts(s, v.draft), await parts(s, v.undecided)]).toEqual(["waiting", "waiting", "waiting"]);
    expect([await parts(s, v.answered), await parts(s, v.closedShare)]).toEqual([2000, 3000]);
  });
  it("a visit without a claim is an ordinary visit", async () => expect([await covered(s, v.none), await parts(s, v.none)]).toEqual([false, undefined]));
  it("a claim closed without a share asks the client for nothing", async () => expect(await parts(s, v.closed)).toBe("waiting"));
  it("an insurer's payment is still told apart from the client's own", async () => {
    const ext = (await adminQuery(`select external_payment_id as id from public.insurance_payments where appointment_id = $1`, [v.answered])).rows[0].id as string;
    expect([...(await insurerPaymentIds(as(s.ownerUser), s.id, [ext]))]).toEqual([ext]);
  });
  it("only the owner reads the claims, and nobody can write while it is off", async () => {
    const other = await studio();
    for (const table of ["insurance_claims", "insurance_visits"]) {
      expect(await seen(s.ownerUser, table, v.sent)).toBe(1);
      for (const u of [s.dovUser, other.ownerUser]) expect(await seen(u, table, v.sent)).toBe(0);
    }
    expect(await seen(s.dovUser, "insurance_payments", v.answered)).toBe(0);
    expect((await asUser(s.dovUser, (q) => q(`select * from public.insurance_visit_money($1, $2)`, [s.id, [v.answered]]))).rows).toEqual([]);
    expect((await prepare(s, v.none, k)).result).toBe("not_authorized");
    expect((await call<{ role: string | null }>(s.ownerUser, "insurance_access", { p_studio_id: s.id })).role).toBeNull();
    await expect(asUser(s.ownerUser, (q) => q(`select public.insurance_claim_holds($1, $2)`, [s.id, v.sent]))).rejects.toThrow(/permission denied/);
  });
});

describe("0672: with insurance on", () => {
  it.each([["the insurer paid a part", true], ["no answer from the insurer", false]])("a claim closed without a share after %s asks the client for nothing until the visit is self-pay", async (_, paid) => {
    const s = await studio("usd"), k = await insure(s), v = await visit(s, on(-1)), c = await sent(s, v, k);
    await copay(s, v, 3000);
    if (paid) expect((await pay(s, c, { paid: 10000 })).result).toBe("saved");
    expect((await act(s, c, "closed", { reason: "Done" })).result).toBe("saved");
    expect([await covered(s, v), await parts(s, v)]).toEqual([true, "waiting"]);
    const row = await server<{ revision: number }>(`select revision from public.insurance_visits where appointment_id = $1`, [v]);
    expect((await call<{ result: string }>(s.ownerUser, "insurance_set_visit", { p_studio_id: s.id, p_appointment_id: v, p_revision: row.revision, p_data: { coverage: "self_pay" } })).result).toBe("saved");
    expect([await covered(s, v), await parts(s, v)]).toEqual([false, undefined]);
  }, 30_000);
  it("a visit that is changed to self-pay after its claim was closed is the client's own", async () => {
    const s = await studio("usd"), k = await insure(s), v = await visit(s, on(-1)), c = await sent(s, v, k);
    await pay(s, c, { paid: 10000, share: 3000 });
    await act(s, c, "closed", { reason: "Done" });
    expect([await covered(s, v), await parts(s, v)]).toEqual([true, 3000]);
    const row = await server<{ revision: number }>(`select revision from public.insurance_visits where appointment_id = $1`, [v]);
    expect((await call<{ result: string }>(s.ownerUser, "insurance_set_visit", { p_studio_id: s.id, p_appointment_id: v, p_revision: row.revision, p_data: { coverage: "self_pay" } })).result).toBe("saved");
    expect([await covered(s, v), await parts(s, v)]).toEqual([false, undefined]);
  }, 30_000);
});

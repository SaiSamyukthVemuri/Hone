import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminQuery, asRole, closePool } from "./helpers/harness";
import { act, copay, insure, on, pay, raw, save, sent, studio, studios, visit, type Studio } from "./helpers/insurance";

// The portal's own reader against the database: a $200 visit with $30 paid never shows the client the $170, or the $70 an insurer left open.
vi.mock("server-only", () => ({}));
const S = vi.hoisted(() => ({ fail: "" }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: async (name: string, args: Record<string, unknown>) => {
  if (S.fail === name) return { data: null, error: { code: "57014" } };
  const keys = Object.keys(args);
  const { rows } = await asRole("service_role", async (q) => {
    await q(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    return q(`select * from public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")})`, keys.map((k) => args[k]));
  });
  return { data: rows, error: null };
} }) }));
const { listPortalPartPaidVisits } = await import("@/lib/portal/part-paid");

let s: Studio, plan: string, day = 0;
beforeAll(async () => { s = await studio("usd"); plan = await insure(s, { copay_minor: 3000, amounts_in: "usd" }); }, 60_000);
beforeEach(() => { S.fail = ""; vi.spyOn(console, "error").mockImplementation(() => {}); });
afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

const paidCopay = async (x: Studio = s) => { const v = await visit(x, on(-1 - (day++ % 20))); expect(await copay(x, v, 3000)).toEqual(["created", "recorded"]); return v; };
const open = async (v: string) => (await adminQuery(`select owed_cents from public.list_client_part_paid_visits($1, $2) where appointment_id = $3`, [s.id, s.client, v])).rows[0]?.owed_cents;
const shown = async (x: Studio = s) => (await listPortalPartPaidVisits({ studioId: x.id, clientId: x.client }))?.map((p) => [p.id, p.money?.owedCents]);
const settings = async (enabled: boolean) => {
  const { revision } = (await adminQuery(`select revision from public.insurance_settings where studio_id = $1`, [s.id])).rows[0];
  expect((await save(s, s.ownerUser, "settings", s.id, revision, { enabled })).result).toBe("saved");
};

describe("the client portal on an insured visit", () => {
  it("shows no balance while the claim waits, after the insurer paid a part, with a share, and once it is closed", async () => {
    const waits = await paidCopay(), part = await paidCopay(), share = await paidCopay(), closed = await paidCopay();
    await sent(s, waits, plan);
    expect((await pay(s, await sent(s, part, plan), { paid: 10000 })).result).toBe("saved");
    expect((await pay(s, await sent(s, share, plan), { paid: 10000, share: 5000 })).result).toBe("saved");
    const c = await sent(s, closed, plan);
    expect((await pay(s, c, { paid: 10000, share: 3000 })).result).toBe("saved");
    expect((await act(s, c, "closed", { reason: "Done" })).result).toBe("saved");
    expect([await open(waits), await open(part), await open(share), await open(closed)]).toEqual([17000, 7000, 7000, 7000]);
    expect(await shown()).toEqual([]);

    await settings(false);
    expect(await open(waits)).toBe(17000);
    expect(await shown()).toEqual([]);
    await settings(true);
  });
  it("shows no amount at all when it cannot be read whether a visit is insured", async () => {
    await paidCopay();
    S.fail = "insurance_visit_copay";
    expect(await shown()).toBeUndefined();
  });
  it("still shows what is left on a visit without insurance", async () => {
    const other = await studio("usd"), v = await visit(other, on(-1));
    await adminQuery(`update public.platform_rollouts set mode = 'pilot' where key = 'split_payments' and mode = 'off'`);
    await adminQuery(`insert into public.platform_rollout_studios (rollout_key, studio_id) values ('split_payments', $1) on conflict do nothing`, [other.id]);
    expect(await copay(other, v, 3000)).toEqual(["created", "recorded"]);
    expect(await shown(other)).toEqual([[v, 17000]]);
  }, 30_000);
});

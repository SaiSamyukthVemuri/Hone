// 0635: the two lists for Admin. Synthetic studios only.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { adminQuery, adminTx, asRole, closePool, seedStudio, userQuery } from "./helpers/harness";
import { cleanupPaymentScenario, seedEligibleQuickCheckoutScenario } from "./helpers/payment-seed";
import { OPERATOR } from "./helpers/studio-offers";

afterAll(closePool);
const op = [OPERATOR.id, OPERATOR.email];
const server = (sql: string, p: unknown[] = []) => adminTx(async (q) => { await q("set local role service_role"); return (await q(sql, p)).rows[0].r; });
const list = (group: string, page = 1) => server("select public.hone_support_overview($1,$2) as r", [group, page]);
type Row = { id: string; studio: string; studio_id: string; state: string; views: unknown[] };
const has = (answer: { rows: Row[] }, id: string) => answer.rows.find((row) => row.id === id);

describe("0635", () => {
  it("moves a request through the groups as its owner answers, with the studio's name", async () => {
    const s = await seedStudio("support-list");
    const { id } = await server("select public.request_support_access($1,'The booking page shows no free times',array['schedule'],30,$2,$3) as r", [s.studioId, ...op]);
    const waiting = await list("waiting");
    expect(has(waiting, id)).toMatchObject({ studio_id: s.studioId, state: "waiting", studio: expect.any(String), views: [] });
    await userQuery(s.userId, "select public.answer_support_request($1,$2,true)", [s.studioId, id]);
    await server("select public.open_support_part($1,$2,'schedule',$3,$4) as r", [s.studioId, id, ...op]);
    const open = await list("open");
    expect(has(open, id)).toMatchObject({ state: "open", views: [{ part: "schedule" }] });
    expect(open.counts.open).toBeGreaterThanOrEqual(1);
    expect(has(await list("waiting"), id)).toBeUndefined();
    await userQuery(s.userId, "select public.stop_my_support_access($1,$2)", [s.studioId, id]);
    expect(has(await list("stopped"), id)).toMatchObject({ state: "stopped", stopped_side: "studio" });
    await expect(list("everything")).rejects.toThrow("not_a_group");
  });
  it("shows 20 at a time and none twice", async () => {
    const s = await seedStudio("support-pages");
    for (let i = 0; i < 21; i++) {
      const { id } = await server("select public.request_support_access($1,'The booking page shows no free times',array['schedule'],30,$2,$3) as r", [s.studioId, ...op]);
      await server("select public.stop_support_access($1,$2,$3,$4) as r", [s.studioId, id, ...op]);
    }
    const [one, two] = [await list("not_allowed"), await list("not_allowed", 2)];
    expect(one.rows).toHaveLength(20);
    expect(one.counts.not_allowed).toBeGreaterThanOrEqual(21);
    expect(one.rows.some((row: Row) => has(two, row.id))).toBe(false);
  });
  it("answers the newest number of a studio and every request, without a provider id", async () => {
    const s = await seedStudio("texting-list");
    const hex = () => randomUUID().replace(/-/g, ""), phone = "+1604555" + String(Math.floor(1000 + Math.random() * 9000));
    await adminQuery(`insert into public.studio_sms_senders (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
      provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
      values ($1,'twilio','active','CA',$2,$2,$3,$4,$5,now(),$6,1,now(),now())`, [s.studioId, phone, "PN" + hex(), "MG" + hex(), "hone-sms-" + hex(), s.practitionerId]);
    const { senders, requests } = await server("select public.hone_texting_records() as r");
    expect(senders.filter((row: Row) => row.studio_id === s.studioId)).toEqual([{ studio_id: s.studioId, status: "active", country: "CA", phone_number: phone }]);
    expect(Array.isArray(requests)).toBe(true);
  });
  it("adds up card payments that went through, test and live apart, and only in the period", async () => {
    const volume = async (live: boolean, from: string, to: string) => adminTx(async (q) => {
      await q("set local role service_role");
      const { rows } = await q(`select * from public.hone_studio_card_volume($1, now() ${from}, now() ${to})`, [live]);
      return rows.reduce((sum: { payments: number; cents: number }, row) => ({ payments: sum.payments + Number(row.payments), cents: sum.cents + Number(row.cents) }), { payments: 0, cents: 0 });
    });
    const [test, live, old] = [await volume(false, "- interval '1 day'", "+ interval '1 day'"), await volume(true, "- interval '1 day'", "+ interval '1 day'"), await volume(false, "- interval '9 days'", "- interval '1 day'")];
    const paid = await seedEligibleQuickCheckoutScenario({ attempt: "succeeded" });
    const open = await seedEligibleQuickCheckoutScenario({ attempt: "ready" });
    const cents = Number((await adminQuery("select amount_cents from public.payment_charge_attempts where studio_id=$1", [paid.studioId])).rows[0].amount_cents);
    expect(await volume(false, "- interval '1 day'", "+ interval '1 day'")).toEqual({ payments: test.payments + 1, cents: test.cents + cents });
    expect(await volume(true, "- interval '1 day'", "+ interval '1 day'")).toEqual(live);
    expect(await volume(false, "- interval '9 days'", "- interval '1 day'")).toEqual(old);
    for (const { studioId } of [paid, open]) await cleanupPaymentScenario(studioId);
  });
  it("answers nobody but the server", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.hone_support_overview('open',1)"))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q("select public.hone_texting_records()"))).rejects.toMatchObject({ code: "42501" });
      await expect(asRole(role, (q) => q("select * from public.hone_studio_card_volume(true, now(), now())"))).rejects.toMatchObject({ code: "42501" });
    }
  });
});

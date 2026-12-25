import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { commandFor, packetOf } from "@/lib/insurance/clearinghouse/apply";
import { simulatedClearinghouse as sim } from "@/lib/insurance/clearinghouse/simulated";
import type { Claim } from "@/lib/insurance/claims";
import { adminQuery, closePool } from "./helpers/harness";
import { act, call, claimRow, copay, insure, on, position, raw, sent, studio, studios, visit, type Studio } from "./helpers/insurance";

vi.mock("server-only", () => ({}));

let us: Studio;
beforeAll(async () => { us = await studio("usd"); }, 60_000);
afterAll(async () => { for (const id of studios) await raw(`delete from public.studios where id = $1`, [id]).catch(() => undefined); await closePool(); });

let day = 0;
async function claimFor(member: string) {
  await raw(`update public.insurance_cases set archived_at = now() where studio_id = $1`, [us.id]);
  const c = await insure(us, { details: { member_id: member } });
  const v = await visit(us, on(-40 + day++));
  await copay(us, v, 3000);
  return { v, claim: await sent(us, v, c) };
}
async function play(id: string): Promise<string[]> {
  const c = (await claimRow(id)) as unknown as Claim, out: string[] = [];
  for (const e of await sim.eventsFor(id, packetOf(c, "r"))) {
    const next = commandFor(sim.name, us.id, { id, revision: (await claimRow(id)).revision, money_currency: c.money_currency }, e, { simulated: true, livemode: true });
    if ("refused" in next) throw new Error(next.refused);
    out.push((await call<{ result: string }>(us.ownerUser, next.name, next.args)).result);
  }
  return out;
}
const events = async (id: string) => (await adminQuery(`select action, source from public.insurance_claim_events where claim_id = $1 and source = 'simulated' order by id`, [id])).rows.map((r) => r.action);

describe("the made-up insurer, through the same commands a person uses", () => {
  it("pays most of it, writes some off, and leaves the client's copay settled", async () => {
    const { v, claim } = await claimFor("SIM-PAID");
    expect(await play(claim)).toEqual(["saved", "saved"]);
    expect(await position(us, v)).toEqual({ total: 18000, kept: 18000, open: 0 });
    expect((await claimRow(claim)).status).toBe("answered");
    expect(await events(claim)).toEqual(["pending", "answered"]);
  });
  it("records a notice that arrives twice once", async () => {
    const { v, claim } = await claimFor("SIM-TWICE");
    expect(await play(claim)).toEqual(["saved", "saved", "saved"]);
    expect(await play(claim)).toEqual(expect.arrayContaining(["saved"]));
    expect(await position(us, v)).toEqual({ total: 18000, kept: 18000, open: 0 });
    expect((await adminQuery(`select count(*)::int as n from public.insurance_payments where appointment_id = $1`, [v])).rows[0].n).toBe(1);
  });
  it("denies, then pays the corrected claim, and both versions stay", async () => {
    const { v, claim } = await claimFor("SIM-DENIED");
    expect(await play(claim)).toEqual(["saved", "saved"]);
    expect(await position(us, v)).toMatchObject({ kept: 3000, open: 17000 });
    const again = (await act(us, claim, "corrected", { reason: "Added the referral" })).claim_id;
    await act(us, again, "ready"); await act(us, again, "submitted", { on: on(0), by: "other" });
    expect(await play(again)).toEqual(["saved", "saved"]);
    expect(await position(us, v)).toMatchObject({ kept: 18000, open: 0 });
    expect([(await claimRow(claim)).status, (await claimRow(again)).status]).toEqual(["corrected", "answered"]);
  });
  it("keeps what the insurer paid above the open amount as credit, and leaves an unanswered rest with nobody", async () => {
    const extra = await claimFor("SIM-EXTRA"), part = await claimFor("SIM-PART");
    await play(extra.claim); await play(part.claim);
    expect(await position(us, extra.v)).toMatchObject({ kept: 20000, open: 0 });
    expect((await adminQuery(`select paid_minor, posted_minor, credit_minor from public.insurance_payments where appointment_id = $1`, [extra.v])).rows).toEqual([{ paid_minor: 25000, posted_minor: 17000, credit_minor: 8000 }]);
    expect(await position(us, part.v)).toMatchObject({ kept: 13000, open: 7000 });
    expect((await claimRow(part.claim)).client_minor).toBeNull();
  });
});

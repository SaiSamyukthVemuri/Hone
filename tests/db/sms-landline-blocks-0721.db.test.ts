import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "@/e2e/helpers/nanp-test-number";
import { adminQuery, adminTx, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

// 0721: Twilio's error 30006 is a landline, or a carrier that can't be reached. It blocks the number for every sender of that studio, for 90
// days; 30005 blocks nothing.
const SENDER = "+16045550164";
const OTHER_SENDER = "+18445550164";
const DOWN = readFileSync("supabase/rollbacks/0721_sms_landline_blocks.down.sql", "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const one = async (sql: string, params: unknown[]) => (await adminQuery(sql, params)).rows[0]!.r as unknown;

let A: SeededStudio;
let B: SeededStudio;
beforeAll(async () => {
  [A, B] = [await seedStudio("landline-a"), await seedStudio("landline-b")];
});
afterAll(async () => {
  await adminQuery("delete from public.sms_destination_blocks where studio_id = any($1::uuid[])", [[A.studioId, B.studioId]]);
  await closePool();
});

let hours = 30;
/** A text that Twilio took and then reported with this error. Answers what the block command said. */
async function reported(s: SeededStudio, phone: string, code: number, sender = SENDER): Promise<unknown> {
  const visit = await adminQuery(
    `insert into public.appointments (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status)
     values (gen_random_uuid(), $1, $2, $3, now() + make_interval(hours => $4), now() + make_interval(hours => $4, mins => 45), 45, 'confirmed') returning id`,
    [s.studioId, s.practitionerId, s.clientId, (hours += 2)],
  );
  const message = await one("select public.begin_appointment_sms_message($1, $2, 'appointment_reminder_24h') as r", [s.studioId, visit.rows[0]!.id]);
  const sid = `SM${randomUUID().replace(/-/g, "")}`;
  await one("select public.note_sms_send_destination($1, $2, $3) as r", [message, sender, phone]);
  await adminQuery("select public.settle_sms_message($1, 'accepted', $2, null, null)", [message, sid]);
  await adminQuery("select * from public.record_sms_delivery_status($1, $2, 'undelivered', $3)", [message, sid, code]);
  return one("select public.record_sms_destination_block($1) as r", [message]);
}
const blocked = (s: SeededStudio, phone: string, sender = SENDER) => one("select public.sms_destination_blocked($1, $2, $3) as r", [s.studioId, sender, phone]);
const landline = (s: SeededStudio, phone: string) => one("select public.sms_destination_is_landline($1, $2) as r", [s.studioId, phone]);

describe("0721", () => {
  it("a landline is blocked for every sender of that studio, and for no other studio and no other number", async () => {
    const phone = randomNanpTestNumber("604");
    expect(await reported(A, phone, 30006)).toBe("blocked");
    expect([await blocked(A, phone), await blocked(A, phone, OTHER_SENDER), await landline(A, phone)]).toEqual([true, true, true]);
    expect([await blocked(B, phone), await landline(B, phone)]).toEqual([false, false]);
    expect([await blocked(A, randomNanpTestNumber("604")), await blocked(A, phone.slice(2))]).toEqual([false, true]);
  });
  it("30005 blocks nothing, and 30034 still blocks only the sender that was refused and is no landline", async () => {
    const [off, us] = [randomNanpTestNumber("604"), randomNanpTestNumber("212")];
    expect(await reported(A, off, 30005)).toBe("not_blocking");
    expect(await blocked(A, off)).toBe(false);
    expect(await reported(A, us, 30034)).toBe("blocked");
    expect([await blocked(A, us), await blocked(A, us, OTHER_SENDER), await landline(A, us)]).toEqual([true, false, false]);
  });
  it("a number once known as a landline stays one when another error follows", async () => {
    const phone = randomNanpTestNumber("212");
    await reported(A, phone, 30034);
    await reported(A, phone, 30006);
    await reported(A, phone, 30034);
    expect(await landline(A, phone)).toBe(true);
  });
  it("the block ends after 90 days, the next 30006 begins it again, and a 30034 does not end", async () => {
    const [phone, us] = [randomNanpTestNumber("604"), randomNanpTestNumber("212")];
    const lastBlocked = (daysAgo: number, number: string) =>
      adminQuery("update public.sms_destination_blocks set first_blocked_at = now() - make_interval(days => $1), last_blocked_at = now() - make_interval(days => $1) where studio_id = $2 and destination_digest = public.sms_destination_digest($3)", [daysAgo, A.studioId, number]);
    const all = async () => [await blocked(A, phone), await blocked(A, phone, OTHER_SENDER), await landline(A, phone)];
    await reported(A, phone, 30006);
    await lastBlocked(89, phone);
    expect(await all()).toEqual([true, true, true]);
    await lastBlocked(91, phone);
    expect(await all()).toEqual([false, false, false]);
    await reported(A, phone, 30006);
    expect(await all()).toEqual([true, true, true]);
    await reported(A, us, 30034);
    await lastBlocked(400, us);
    expect(await blocked(A, us)).toBe(true);
  });
  it("a carrier's 30034 after the 90 days takes the place of the old landline", async () => {
    const phone = randomNanpTestNumber("212");
    await reported(A, phone, 30006);
    await adminQuery("update public.sms_destination_blocks set first_blocked_at = now() - interval '91 days', last_blocked_at = now() - interval '91 days' where studio_id = $1 and destination_digest = public.sms_destination_digest($2)", [A.studioId, phone]);
    await reported(A, phone, 30034);
    expect([await blocked(A, phone), await blocked(A, phone, OTHER_SENDER), await landline(A, phone)]).toEqual([true, false, false]);
  });
  it.each(["anon", "authenticated"] as const)("%s cannot ask", async (role) => {
    await expect(asRole(role, (q) => q("select public.sms_destination_is_landline($1, $2)", [A.studioId, SENDER]))).rejects.toMatchObject({ code: "42501" });
  });
  it("the way back is refused without the exact count, and with it 0449 blocks 30034 as before", async () => {
    const [phone, us] = [randomNanpTestNumber("604"), randomNanpTestNumber("212")];
    await reported(A, phone, 30006);
    await reported(A, us, 30034);
    await expect(
      adminTx(async (q) => {
        await q(DOWN);
        throw new Error("the way back was not refused");
      }),
    ).rejects.toMatchObject({ code: "55000" });
    await inRolledBackTx(async (q) => {
      const { n } = (await q("select count(*)::text as n from public.sms_destination_blocks where reason = 'landline_30006'")).rows[0] as { n: string };
      await q("select pg_catalog.set_config('hone.confirm_0721_landline_count', $1, true)", [n]);
      await q(DOWN);
      const after = (await q("select public.sms_destination_blocked($1, $2, $3) as landline, public.sms_destination_blocked($1, $2, $4) as us", [A.studioId, SENDER, phone, us])).rows[0];
      expect(after).toEqual({ landline: false, us: true });
    });
    expect(await landline(A, phone)).toBe(true);
  });
});

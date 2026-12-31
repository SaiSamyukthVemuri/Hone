import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deliveryPage, type DeliveryCursor } from "@/lib/sms/owner-delivery-history";
import { adminQuery, adminTx, asUser, closePool, seedMember, seedStudio, type SeededStudio } from "./helpers/harness";

const query = "select * from public.owner_delivery_history($1,$2,$3,$4)";
let s: SeededStudio;
let other: SeededStudio;
let staff: { userId: string };
let appointment: string;
const provider = "SM" + randomUUID().replaceAll("-", "");
const emailProvider = randomUUID();

async function history(attention: boolean, cursor: DeliveryCursor | null = null) {
  const result = await asUser(s.userId, q => q(query, [s.studioId, attention, cursor?.at ?? null, cursor?.key ?? null]));
  const page = deliveryPage(result.rows, attention, cursor);
  expect(page).not.toBeNull();
  return page!;
}

beforeAll(async () => {
  s = await seedStudio("delivery-0735");
  other = await seedStudio("other-delivery-0735");
  staff = await seedMember(s, "delivery-history-staff");
  appointment = randomUUID();
  await adminTx(async q => {
    await q(`insert into public.appointments
      (id, studio_id, practitioner_id, client_id, starts_at, ends_at, duration_minutes, status, cancellation_token_hash)
      values ($1,$2,$3,$4,now()+interval '40 hours',now()+interval '41 hours',60,'confirmed',$5)`,
      [appointment,s.studioId,s.practitionerId,s.clientId,randomUUID().replaceAll("-", "").repeat(2)]);
    await q(`insert into public.sms_outbound_messages(studio_id,purpose,appointment_id,status,skip_reason)
      select $1,'appointment_reminder_2h',$2,'skipped','private_internal_reason' from generate_series(1,38)`,
      [s.studioId,appointment]);
    const msg = (await q("select public.begin_appointment_sms_message($1,$2,'appointment_confirmation') as id",
      [s.studioId,appointment])).rows[0]!.id;
    await q("select public.settle_sms_message($1,'accepted',$2,null,null)", [msg,provider]);
    await q("select * from public.record_sms_delivery_status($1,$2,'undelivered',30034)", [msg,provider]);
    await q(`insert into public.email_outbound_messages(studio_id,purpose,appointment_id,status,provider_email_id,provider_reason)
      values ($1,'appointment_confirmation',$2,'bounced',$3,'private_internal_reason'),
             ($1,'appointment_postcare',$2,'bounced',gen_random_uuid(),'private_internal_reason')`,
      [s.studioId,appointment,emailProvider]);
    await q("select set_config('hone.admission_mode_studio_id',$1,true)", [s.studioId]);
    await q("update public.studios set new_client_admission_mode='waitlist',new_client_admission_mode_set_at=now() where id=$1", [s.studioId]);
    const wait = (await q(`select * from public.join_new_client_waitlist_with_phone_and_sms_answer(
      $1,'Fictional client',$2,'604-555-0159',false,false)`, [s.studioId,randomUUID()+"@harness.local"])).rows[0]!;
    expect(wait.result).toBe("created");
    await q(`insert into public.sms_outbound_messages(studio_id,purpose,waitlist_entry_id,status,skip_reason)
      values ($1,'waitlist_join_acknowledgement',$2,'skipped','opted_out')`, [s.studioId,wait.entry_id]);
  });
});
afterAll(closePool);

describe("owner_delivery_history 0735", () => {
  it("only lets the owner read the selected studio and rejects a partial cursor", async () => {
    for (const role of ["anon", "authenticated", "service_role"]) {
      const r = await adminQuery(`select has_function_privilege($1,
        'public.owner_delivery_history(uuid,boolean,timestamptz,text)','execute') as ok`, [role]);
      expect(r.rows).toEqual([{ ok: role === "authenticated" }]);
    }
    for (const id of [other.userId,staff.userId,randomUUID()]) {
      await expect(asUser(id, q => q(query, [s.studioId,false,null,null]))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asUser(s.userId, q => q(query, [s.studioId,false,null,"s"+"a".repeat(64)]))).rejects.toMatchObject({ code: "22023" });
    expect((await asUser(other.userId, q => q(query, [other.studioId,false,null,null]))).rows).toEqual([]);
  });

  it("separates provider failure from refusal, excludes postcare and never projects free-form evidence", async () => {
    const page = await history(true);
    expect(page.items.map(({ channel,status,reason }) => ({ channel,status,reason }))).toEqual([
      { channel: "sms", status: "undelivered", reason: "carrier" },
      { channel: "email", status: "bounced", reason: null },
    ]);
    const rendered = JSON.stringify(page);
    for (const secret of [provider,emailProvider,appointment,s.clientId,s.studioId,"private_internal_reason","@","604-555"]) {
      expect(rendered.includes(secret)).toBe(false);
    }
    expect(page.next).toBeNull();
  });

  it("handles identical timestamps, mixed channels and a later arrival without repeats or losing the lookahead", async () => {
    const first = await history(false);
    expect(first.items).toHaveLength(20);
    expect(first.next).not.toBeNull();
    await adminQuery("insert into public.sms_outbound_messages(studio_id,purpose,appointment_id,status,provider_message_sid) values($1,'appointment_confirmation',$2,'accepted',$3)",
      [s.studioId,appointment,"SM" + randomUUID().replaceAll("-", "")]);
    const second = await history(false, first.next);
    expect(second.items).toHaveLength(20);
    expect(second.next).not.toBeNull();
    const last = await history(false, second.next);
    expect(last.items).toHaveLength(1);
    expect(last.next).toBeNull();
    const all = [...first.items,...second.items,...last.items];
    expect(new Set(all.map(r => r.tie)).size).toBe(41);
    expect(new Set(all.map(r => r.attempted_at)).size).toBe(1);
    expect(all.some(r => r.purpose === "waitlist_join_acknowledgement" && r.reason === "permission")).toBe(true);
    expect(all.filter(r => r.reason === "held")).toHaveLength(38);
    expect((await history(false)).items[0]?.status).toBe("accepted");
  });
});

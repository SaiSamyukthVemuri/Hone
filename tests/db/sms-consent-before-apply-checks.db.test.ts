import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../e2e/helpers/nanp-test-number";
import { inRolledBackTx } from "./helpers/deploy-first";
import { closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";

const CHECKS = readFileSync("scripts/ops/sms-consent-before-apply-checks.sql", "utf8").split(/;\s*$/m).map((s) => s.trim()).filter(Boolean);
let studios: SeededStudio[];
beforeAll(async () => { studios = await Promise.all([1, 2, 3, 4].map((n) => seedStudio(`before-apply-${n}`))); });
afterAll(closePool);

const counts = async (q: UserQuery) => {
  const out: Record<string, number> = {};
  for (const check of CHECKS) {
    const r = await q(check);
    expect(r.rows).toHaveLength(1);
    for (const [name, value] of Object.entries(r.rows[0]!)) out[name] = Number(value);
  }
  return out;
};

async function sender(q: UserQuery, s: SeededStudio, phone: string, status: string) {
  const hex = randomUUID().replace(/-/g, "");
  const live = status === "active";
  return (await q(
    `insert into public.studio_sms_senders (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid,
       provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at, last_error_code, last_error_at)
     values ($1,'twilio',$2,'CA',$3,$4,$5,$6,$7,now(),$8,1,case when $9 then now() end,case when $9 then now() end,$10,case when $10::text is not null then now() end) returning id, messaging_service_sid as mg`,
    [s.studioId, status, phone, live ? phone : null, live ? `PN${hex}` : null, live ? `MG${hex}` : null, `hone-sms-${hex}`, s.practitionerId, live,
      status === "error" ? "provider_error" : null])).rows[0] as { id: string; mg: string };
}

it("the four checks read only, return counts only, and count what was added", () => inRolledBackTx(async (q) => {
  expect(CHECKS).toHaveLength(4);
  for (const check of CHECKS) expect(check.replace(/^--.*$/gm, "").trim()).toMatch(/^select count\(/);
  const before = await counts(q);
  await q("set local session_replication_role = replica");
  const [a, b, c, d] = studios as [SeededStudio, SeededStudio, SeededStudio, SeededStudio];
  const tail = String(Math.floor(Math.random() * 10_000)).padStart(4, "0");
  const tollFree = `+1844555${tail}`, local = randomNanpTestNumber("555");
  const s1 = await sender(q, a, tollFree, "active");
  await q("insert into public.studio_sms_sender_registrations (studio_id,sender_id,phone_number,kind,status) values ($1,$2,$3,'toll_free_verification','approved')", [a.studioId, s1.id, tollFree]);
  const s2 = await sender(q, b, local, "active");
  await q(`insert into public.studio_sms_sender_campaign_bindings (studio_id,sender_id,phone_number,messaging_service_sid,campaign_sid,campaign_status,context,checked_at,verified_at)
           values ($1,$2,$3,$4,$5,'verified','evidence',now(),now())`, [b.studioId, s2.id, local, s2.mg, "QE" + "9".repeat(32)]);
  await sender(q, c, randomNanpTestNumber("555"), "provisioning");
  await sender(q, d, randomNanpTestNumber("555"), "error");

  // One number with one STOP on a client and on a waitlist entry is one ledger row; a studio-recorded withdrawal is none.
  const stopped = randomNanpTestNumber("555"), at = "2026-11-02 10:00:00.5+00";
  const person = (phone: string, source: string) => q(
    "insert into public.clients(studio_id,name,phone,sms_opted_out_at,sms_opt_out_source) values ($1,'Check fixture',$2,$3,$4)", [a.studioId, phone, at, source]);
  await person(stopped, "twilio_stop");
  await person(randomNanpTestNumber("555"), "twilio_stop");
  await person(randomNanpTestNumber("555"), "practitioner");
  const entry = (studioId: string, more: { stop?: boolean; phone?: string; attestedBy?: string }) => q(
    `insert into public.new_client_waitlist_entries(studio_id,name,email,phone,sms_opted_out_at,sms_opt_out_source,sms_consent_at,sms_consent_source,
       sms_consent_recorded_by_practitioner_id,sms_consent_scope,sms_consent_evidence_ref,sms_consent_given_on)
     values ($1,'Check fixture',$2,$3,case when $4 then $5::timestamptz end,case when $4 then 'twilio_stop' end,
       case when $6::uuid is not null then now() end,case when $6::uuid is not null then 'practitioner' end,$6::uuid,
       case when $6::uuid is not null then 'waitlist_operational' end,case when $6::uuid is not null then 'paper form' end,case when $6::uuid is not null then current_date end)`,
    [studioId, `${randomUUID()}@harness.local`, more.phone ?? randomNanpTestNumber("555"), more.stop ?? false, at, more.attestedBy ?? null]);
  await entry(a.studioId, { stop: true, phone: stopped });
  await q("update public.studios set send_waitlist_invitation_sms=true where id=$1", [a.studioId]);
  await entry(a.studioId, { attestedBy: a.practitionerId });
  await entry(a.studioId, { attestedBy: a.practitionerId, stop: true });
  await entry(b.studioId, { attestedBy: b.practitionerId });
  await q("set local session_replication_role = origin");

  const after = await counts(q);
  expect(Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - before[k]!]))).toEqual({
    approved_toll_free: 1, verified_campaign: 1, approved_senders: 2,
    client_stamps: 2, waitlist_stamps: 2, stops_to_copy: 3,
    being_set_up: 1, waiting_for_another_try: 1, mid_provisioning: 2,
    recorded_by_the_studio: 3, texted_today: 1,
  });
}));

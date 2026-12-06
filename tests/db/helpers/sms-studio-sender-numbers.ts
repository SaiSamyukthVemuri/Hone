import { randomUUID } from "node:crypto";
import { adminQuery, seedStudio } from "./harness";

// HON-93 / 0427: sms_send_permission_facts reports a keyword event's sender only when that number is some studio's own sender
// (a studio_sms_senders row); any other number (Hone's shared number) reads as an unknown sender, whose STOP blocks every sender.
// Suites that exercise PER-SENDER STOP scope therefore register their fixture numbers as studio senders first. Idempotent: a number
// that already has a sender row is left alone. The rows are 'active' with no campaign binding, so they resolve no approved sender.
export async function registerStudioSenderNumbers(label: string, numbers: readonly string[]): Promise<void> {
  for (const phone of numbers) {
    const existing = await adminQuery(
      `select 1 from public.studio_sms_senders where phone_number = $1 or claimed_phone_number = $1 limit 1`,
      [phone],
    );
    if (existing.rowCount) continue;
    const studio = await seedStudio(`${label}-${phone.slice(-4)}`);
    const hex = randomUUID().replace(/-/g, "");
    await adminQuery(
      `insert into public.studio_sms_senders
         (studio_id, provider, status, country, claimed_phone_number, phone_number, phone_number_sid,
          messaging_service_sid, provisioning_claim_key, provisioning_claim_at,
          provisioning_claim_by_practitioner_id, provisioning_lease_generation, provisioned_at, last_test_ok_at)
       values ($1, 'twilio', 'active', 'CA', $2, $2, $3, $4, $5, now(), $6, 1, now(), now())`,
      [studio.studioId, phone, `PN${hex}`, `MG${hex}`, `hone-sms-${hex}`, studio.practitionerId],
    );
  }
}

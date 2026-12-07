import { randomUUID } from "node:crypto";
import { adminQuery, purgeAppointmentAudit, type SeededStudio } from "./harness";
// Security: local harness only, never production; cleanup is by id, never truncation.
const SYNTH_EMAIL_DOMAIN = "@synth.local";
export type SynthPractitioner = {
  userId: string;
  practitionerId: string;
  role: "owner" | "practitioner";
  email: string;
};
export type SynthStudio = SeededStudio & {
  label: "A" | "B" | "C";
  name: string;
  ownerEmail: string;
  practitioners: SynthPractitioner[];
};
export type SynthFailureMode =
  | "provisioning"
  | "payment"
  | "revoked_oauth"
  | "provider_rejection"
  | "export"
  | "cancellation"
  | "legal_hold"
  | "purge"
  | "stale_worker_claim"
  | "retry_dead_letter";
async function seedAuthUser(email: string): Promise<string> {
  const userId = randomUUID();
  await adminQuery(`insert into auth.users (id, email) values ($1, $2)`, [
    userId,
    email,
  ]);
  return userId;
}
async function seedPractitioner(
  studioId: string,
  label: string,
  role: "owner" | "practitioner",
  n: number,
): Promise<SynthPractitioner> {
  const email = `synth-${label.toLowerCase()}-${role}-${n}-${randomUUID().slice(0, 8)}${SYNTH_EMAIL_DOMAIN}`;
  const userId = await seedAuthUser(email);
  const practitionerId = randomUUID();
  await adminQuery(
    `insert into public.practitioners
       (id, studio_id, user_id, display_name, email, role, active)
     values ($1, $2, $3, $4, $5, $6, true)`,
    [practitionerId, studioId, userId, `SYNTH-${label} ${role} ${n}`, email, role],
  );
  return { userId, practitionerId, role, email };
}
async function seedStudioShell(
  label: "A" | "B" | "C",
  practitionerCount: number,
): Promise<SynthStudio> {
  const studioId = randomUUID();
  const name = `SYNTH-${label}`;
  const ownerEmail = `synth-${label.toLowerCase()}-owner-0-${randomUUID().slice(0, 8)}${SYNTH_EMAIL_DOMAIN}`;
  const ownerUserId = await seedAuthUser(ownerEmail);
  const ownerPractitionerId = randomUUID();
  await adminQuery(
    `insert into public.studios (id, name, owner_email) values ($1, $2, $3)`,
    [studioId, name, ownerEmail],
  );
  await adminQuery(
    `insert into public.practitioners
       (id, studio_id, user_id, display_name, email, role, active)
     values ($1, $2, $3, $4, $5, 'owner', true)`,
    [ownerPractitionerId, studioId, ownerUserId, `SYNTH-${label} owner`, ownerEmail],
  );
  const practitioners: SynthPractitioner[] = [
    { userId: ownerUserId, practitionerId: ownerPractitionerId, role: "owner", email: ownerEmail },
  ];
  for (let i = 1; i < practitionerCount; i++) {
    practitioners.push(await seedPractitioner(studioId, label, "practitioner", i));
  }
  const clientId = randomUUID();
  await adminQuery(
    `insert into public.clients (id, studio_id, name) values ($1, $2, $3)`,
    [clientId, studioId, `SYNTH-${label} client`],
  );
  return {
    studioId,
    userId: ownerUserId,
    practitionerId: ownerPractitionerId,
    clientId,
    label,
    name,
    ownerEmail,
    practitioners,
  };
}
export function seedSynthStudioA(): Promise<SynthStudio> {
  return seedStudioShell("A", 1);
}
export function seedSynthStudioB(): Promise<SynthStudio> {
  return seedStudioShell("B", 3);
}
export async function seedSynthStudioC(
  failureMode: SynthFailureMode = "provisioning",
): Promise<SynthStudio & { failureMode: SynthFailureMode }> {
  const studio = await seedStudioShell("C", 1);
  return { ...studio, failureMode };
}
export async function seedStudioWideOpenAllWeek(
  studioId: string,
  open = "00:00",
  close = "23:59",
): Promise<void> {
  for (let dow = 0; dow <= 6; dow++) {
    await adminQuery(
      `insert into public.studio_availability_default
         (id, studio_id, practitioner_id, day_of_week, is_open, open_time, close_time)
       values (gen_random_uuid(), $1, null, $2, true, $3, $4)
       on conflict on constraint studio_availability_default_scope_key
       do update set is_open = true, open_time = excluded.open_time, close_time = excluded.close_time`,
      [studioId, dow, open, close],
    );
  }
}
export async function dropSynthStudio(studio: SynthStudio): Promise<void> {
  await purgeAppointmentAudit(studio.studioId);
  await adminQuery(`delete from public.studios where id = $1`, [studio.studioId]);
  for (const p of studio.practitioners) {
    await adminQuery(`delete from auth.users where id = $1`, [p.userId]);
  }
}

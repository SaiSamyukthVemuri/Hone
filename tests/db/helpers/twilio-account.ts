import { randomBytes } from "node:crypto";
import { adminQuery, seedStudio, type SeededStudio } from "./harness";

// Since 0650 a number is set up only for a studio with an active Twilio subaccount of its own.
export async function seedStudioWithTwilioAccount(label: string): Promise<SeededStudio> {
  const studio = await seedStudio(label);
  await adminQuery(`insert into public.studio_twilio_accounts (studio_id, account_sid, state) values ($1, $2, 'active')`, [studio.studioId, `AC${randomBytes(16).toString("hex")}`]);
  return studio;
}

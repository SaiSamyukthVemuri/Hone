import { studioSmsDisplayName } from "./studio-display-name";

// HON-93 (Sam's decisions 2 and 3, 6 Dec 2026; HELP contact = Sam's option A, 6 Dec 2026): who a HELP reply names. The number a person
// texted (Twilio's `To`) is a studio's own sender (0423: one live sender per studio; found through 0426's studio_for_sms_sender_number), so
// the reply names that studio by the display name its texts carry.
//
// THE CONTACT. A studio's address appears in HELP only once the OWNER has explicitly confirmed a texting support contact during setup
// (studio-senders adds it with #2012). Until then HELP points to Hone support. `postcare_contact_email` and `owner_email` are NEVER used:
// the first was set for post-care replies, not for anyone who texts the number or for the carrier registration (Privacy addendum C.5).
// `confirmedSmsHelpContact` is the ONE seam the confirmed field plugs into.
//
// Reads only studio configuration, never a client. Anything other than exactly one active sender for that number, or any read error,
// gives null: the reply that names no studio. It never guesses a studio.

type Db = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
  from(table: string): { select(cols: string): { eq(col: string, v: string): { maybeSingle(): PromiseLike<{ data: unknown; error: unknown }> } } };
};

/**
 * THE SEAM (Sam's option A). The owner-confirmed texting support contact, or null. PROPOSED column names, for studio-senders to keep or
 * rename here when #2012 adds them: `sms_help_contact_email` (the address) and `sms_help_contact_confirmed_at` (when the owner confirmed
 * it). A contact without a confirmation, or one that is not a plain address, is null, and HELP falls back to Hone support. Pure.
 */
export function confirmedSmsHelpContact(row: Record<string, unknown> | null | undefined): string | null {
  if (!row) return null;
  const email = typeof row.sms_help_contact_email === "string" ? row.sms_help_contact_email.trim() : "";
  const confirmedAt = row.sms_help_contact_confirmed_at;
  if (!email || typeof confirmedAt !== "string" || !confirmedAt.trim()) return null;
  return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email) ? email : null;
}

export type HelpReplyStudio = { studioName: string; contactEmail: string | null };

export async function resolveHelpReplyStudio(db: unknown, toNumber: string): Promise<HelpReplyStudio | null> {
  const to = toNumber.trim();
  if (!/^\+[1-9]\d{6,14}$/.test(to)) return null;
  try {
    const admin = db as Db;
    // 0426's service_role-only definer: 0191 revoked studio_sms_senders from service_role, so the table itself is never read here.
    const found = await admin.rpc("studio_for_sms_sender_number", { p_phone_number: to });
    if (found.error) return null;
    const studioId = found.data;
    if (typeof studioId !== "string" || !studioId) return null;
    // `*` so the owner-confirmed short name rides along once #2012's column exists, without naming a column this tree may not have.
    const studio = await admin.from("studios").select("*").eq("id", studioId).maybeSingle();
    if (studio.error || !studio.data || typeof studio.data !== "object") return null;
    const row = studio.data as { name?: string | null; sms_display_name?: string | null };
    if (!(row.name ?? "").trim() && !(row.sms_display_name ?? "").trim()) return null;
    return { studioName: studioSmsDisplayName(row), contactEmail: confirmedSmsHelpContact(studio.data as Record<string, unknown>) };
  } catch {
    return null;
  }
}

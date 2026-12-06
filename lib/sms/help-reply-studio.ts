import { studioSmsDisplayName } from "./studio-display-name";

// HON-93 (Sam's decisions 2 and 3; HELP contact = Sam's option A, 6 Dec 2026; Privacy addenda C.5 and D): what a HELP reply names.
// The number a person texted (Twilio's `To`) is a studio's own sender, so the reply names that studio. The studio comes from 0426's
// service_role-only definer sms_help_studio_for_number: 0191 revoked studio_sms_senders from service_role, so a direct read always failed.
// The definer does not go through the paused resolver, so HELP keeps answering while a studio's texts are paused (0427).
//
// THE CONTACT. A studio's contact appears in HELP only once the OWNER has confirmed a texting support contact (#2012's 0429
// studio_sms_identities: an email address or an E.164 number). The definer returns it only when confirmed; this seam keeps it only when it
// is still a well-formed email or E.164 number, and appointmentSmsHelpReply keeps the reply to one segment (else Hone support). Until then
// HELP points to Hone support. The post-care address and the owner's account address are never used.
//
// Reads only studio configuration, never a client. Anything other than exactly one active sender for that number, or any read error,
// gives null: the reply that names no studio. It never guesses a studio.

type Db = { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

export type HelpReplyStudio = { studioName: string; contact: string | null };

/** The shape of #2012's readStudioSmsIdentity result: the confirmed display name and texting contact, or null when none is confirmed. */
export type StudioSmsIdentity = { displayName: string | null; helpContact: string | null };

const PLAIN_ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
/** E.164, as 0429's studio_sms_identities check allows it. appointmentSmsHelpReply formats it for reading. */
const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * THE SEAM. The studio's name, replaced by the confirmed display name when there is one, and the confirmed texting contact (an email
 * address or an E.164 number, as 0429 allows) or null (null -> HELP points to Hone support). No identity, or one without a usable contact, falls back. Pure.
 */
export function helpReplyStudioFrom(studioName: string, identity?: StudioSmsIdentity | null): HelpReplyStudio {
  const contact = (identity?.helpContact ?? "").trim();
  return {
    studioName: (identity?.displayName ?? "").trim() || studioSmsDisplayName({ name: studioName }),
    contact: contact && (PLAIN_ADDRESS.test(contact) || E164.test(contact)) ? contact : null,
  };
}

export async function resolveHelpReplyStudio(db: unknown, toNumber: string): Promise<HelpReplyStudio | null> {
  const to = toNumber.trim();
  if (!/^\+[1-9]\d{6,14}$/.test(to)) return null;
  try {
    const found = await (db as Db).rpc("sms_help_studio_for_number", { p_phone_number: to });
    if (found.error || !Array.isArray(found.data) || found.data.length !== 1) return null;
    const row = found.data[0] as { studio_name?: unknown; display_name?: unknown; help_contact?: unknown };
    const name = typeof row.studio_name === "string" ? row.studio_name.trim() : "";
    if (!name) return null;
    return helpReplyStudioFrom(name, {
      displayName: typeof row.display_name === "string" ? row.display_name : null,
      helpContact: typeof row.help_contact === "string" ? row.help_contact : null,
    });
  } catch {
    return null;
  }
}

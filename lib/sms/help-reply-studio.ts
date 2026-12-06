import { studioSmsDisplayName } from "./studio-display-name";

// HON-93 (Sam's decisions 2 and 3, 6 Dec 2026): who a HELP reply names. The number a person texted (Twilio's `To`) is a studio's own sender
// (0423: one live sender per studio), so the reply names that studio, by the display name its texts carry, with the studio's PUBLISHED
// contact: `postcare_contact_email`, the client-facing contact the studio sets in Settings and that its clients already see on postcare
// emails. The studio's account address (`owner_email`) is not published to clients and is never used here. No published contact -> the
// reply points to Hone support (lib/sms/appointment-sms-copy.ts appointmentSmsHelpReply).
//
// Reads only studio configuration, never a client. Anything other than exactly one live sender row for that number, or any read error,
// gives null: the reply that names no studio. It never guesses a studio.

type Db = {
  from(table: string): {
    select(cols: string): {
      eq(col: string, v: string): {
        eq?(col: string, v: string): unknown;
        limit?(n: number): PromiseLike<{ data: unknown; error: unknown }>;
        maybeSingle?(): PromiseLike<{ data: unknown; error: unknown }>;
      };
    };
  };
};

export type HelpReplyStudio = { studioName: string; contactEmail: string | null };

export async function resolveHelpReplyStudio(db: unknown, toNumber: string): Promise<HelpReplyStudio | null> {
  const to = toNumber.trim();
  if (!/^\+[1-9]\d{6,14}$/.test(to)) return null;
  try {
    const admin = db as Db;
    const senders = await (admin
      .from("studio_sms_senders")
      .select("studio_id")
      .eq("phone_number", to) as unknown as {
      eq(col: string, v: string): { limit(n: number): PromiseLike<{ data: unknown; error: unknown }> };
    })
      .eq("status", "active")
      .limit(2);
    if (senders.error || !Array.isArray(senders.data) || senders.data.length !== 1) return null;
    const studioId = (senders.data[0] as { studio_id?: unknown }).studio_id;
    if (typeof studioId !== "string") return null;
    // `*` so the owner-confirmed short name rides along once #2012's column exists, without naming a column this tree may not have.
    const studio = await (admin.from("studios").select("*").eq("id", studioId) as unknown as {
      maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
    }).maybeSingle();
    if (studio.error || !studio.data || typeof studio.data !== "object") return null;
    const row = studio.data as { name?: string | null; sms_display_name?: string | null; postcare_contact_email?: string | null };
    if (!(row.name ?? "").trim() && !(row.sms_display_name ?? "").trim()) return null;
    const contact = typeof row.postcare_contact_email === "string" ? row.postcare_contact_email.trim() : "";
    return { studioName: studioSmsDisplayName(row), contactEmail: contact || null };
  } catch {
    return null;
  }
}

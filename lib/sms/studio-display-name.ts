// HON-93 (Sam, 6 Dec): the ONE string a client sees as the sender of a studio's texts. It is the owner-confirmed short name
// `studios.sms_display_name` (text, 1-30, nullable; added by #2012's migration 0425) when it is set, otherwise the studio's own name.
// The same string heads the texts, the HELP reply, the v3 opt-in box and every page a text links to, so a carrier reviewer sees one brand.
//
// DEFENSIVE READ. This tree may run without 0425 (the column arrives with #2012). `readStudioSmsDisplayName` asks for the column alone and
// treats "no such column" as unset, so nothing here fails because #2012 has not landed; every other error is also "unset" (the studio's own
// name is always a safe fallback, never a guess).

/** The longest display name the column allows (0425's check). A longer value read from anywhere is ignored, never truncated. */
export const SMS_DISPLAY_NAME_MAX = 30;

/** The neutral words used when a studio has no usable name at all. */
export const STUDIO_NAME_FALLBACK = "your studio";

/** The name to show: the confirmed short name when usable, otherwise the studio's name, otherwise the neutral fallback. Pure. */
export function studioSmsDisplayName(studio: { name?: string | null; sms_display_name?: string | null } | null | undefined): string {
  const short = (studio?.sms_display_name ?? "").trim();
  if (short.length >= 1 && short.length <= SMS_DISPLAY_NAME_MAX) return short;
  const name = (studio?.name ?? "").trim();
  return name.length > 0 ? name : STUDIO_NAME_FALLBACK;
}

type DisplayNameDb = {
  from(table: "studios"): {
    select(cols: string): {
      eq(col: string, v: string): { maybeSingle(): PromiseLike<{ data: unknown; error: unknown }> };
    };
  };
};

/** The confirmed short name for one studio, or null when unset, absent (no 0425 yet) or unreadable. */
export async function readStudioSmsDisplayName(db: unknown, studioId: string): Promise<string | null> {
  try {
    const { data, error } = await (db as DisplayNameDb).from("studios").select("sms_display_name").eq("id", studioId).maybeSingle();
    if (error || !data || typeof data !== "object") return null;
    const v = (data as { sms_display_name?: unknown }).sms_display_name;
    if (typeof v !== "string") return null;
    const t = v.trim();
    return t.length >= 1 && t.length <= SMS_DISPLAY_NAME_MAX ? t : null;
  } catch {
    return null;
  }
}

/**
 * The name a studio's TEXT carries (Sam's decision 3): its confirmed short name when set (read here if the row in hand lacks the column),
 * otherwise its name. Never throws; a failed read falls back to the name.
 */
export async function resolveStudioSmsName(
  db: unknown,
  studio: { id: string; name?: string | null; sms_display_name?: string | null },
): Promise<string> {
  if (typeof studio.sms_display_name === "string" && studio.sms_display_name.trim()) return studioSmsDisplayName(studio);
  const short = await readStudioSmsDisplayName(db, studio.id);
  return studioSmsDisplayName({ name: studio.name ?? null, sms_display_name: short });
}

// HON-93 (Sam, 6 Dec): the ONE string a client sees as the sender of a studio's texts. The same string heads the texts, the HELP reply,
// the v3 opt-in box and every page a text links to, so a carrier reviewer sees one brand.
//
// That string is the owner-confirmed texting name (0429's studio_sms_identities, service_role SELECT only, read through
// readStudioSmsIdentity), falling back to the studio's own name (`studios.name`) and then to neutral words. The studios table has no
// display-name column: owners can update studios rows directly, so the name lives where only the owner's confirmed setup writes it
// (tests/components/sms/studio-link-header.test.ts guards that no product code selects such a column).

import { readStudioSmsIdentity } from "./sms-identity";

/** The neutral words used when a studio has no usable name at all. */
export const STUDIO_NAME_FALLBACK = "your studio";

/** The studio's name, otherwise the neutral fallback. Pure. */
export function studioSmsDisplayName(studio: { name?: string | null } | null | undefined): string {
  const name = (studio?.name ?? "").trim();
  return name.length > 0 ? name : STUDIO_NAME_FALLBACK;
}

/**
 * THE SEAM for the name a studio's texts and link pages carry: the owner-confirmed texting name, otherwise the studio's name, otherwise
 * the neutral words. `db` is a service-role client; any read failure falls back. Never throws.
 */
export async function resolveStudioSmsName(db: unknown, studio: { id: string; name?: string | null }): Promise<string> {
  let confirmed = "";
  if (db) {
    try {
      const identity = await readStudioSmsIdentity(db as Parameters<typeof readStudioSmsIdentity>[0], studio.id);
      confirmed = (identity?.displayName ?? "").trim();
    } catch {
      confirmed = "";
    }
  }
  return confirmed.length > 0 ? confirmed : studioSmsDisplayName(studio);
}

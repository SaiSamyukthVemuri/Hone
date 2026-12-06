// HON-93 (Sam, 6 Dec): the ONE string a client sees as the sender of a studio's texts. The same string heads the texts, the HELP reply,
// the v3 opt-in box and every page a text links to, so a carrier reviewer sees one brand.
//
// On #1997 that string is the studio's own name (`studios.name`). The owner-confirmed display name lives in #2012's studio_sms_identities
// (service_role SELECT only, read by readStudioSmsIdentity); #2012 repoints `resolveStudioSmsName` to it. Nothing here reads the database:
// the studios table has no display-name column, and reading one would fail on every send (tests/components/sms/studio-link-header.test.ts
// guards that no product code names such a column).

/** The neutral words used when a studio has no usable name at all. */
export const STUDIO_NAME_FALLBACK = "your studio";

/** The studio's name, otherwise the neutral fallback. Pure. */
export function studioSmsDisplayName(studio: { name?: string | null } | null | undefined): string {
  const name = (studio?.name ?? "").trim();
  return name.length > 0 ? name : STUDIO_NAME_FALLBACK;
}

/**
 * THE SEAM for the name a studio's texts and link pages carry. On #1997: the studio's name, with no database read. #2012 repoints it to
 * the owner-confirmed display name in studio_sms_identities (falling back to the name). Never throws.
 */
export async function resolveStudioSmsName(_db: unknown, studio: { id: string; name?: string | null }): Promise<string> {
  return studioSmsDisplayName(studio);
}

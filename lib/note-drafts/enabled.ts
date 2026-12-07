export const NOTE_DRAFTS_STUDIOS_ENV = "HONE_NOTE_DRAFTS_STUDIO_IDS";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function noteDraftsEnabledFor(studioId: string, raw: string | undefined = process.env[NOTE_DRAFTS_STUDIOS_ENV]): boolean {
  if (!raw || !UUID.test(studioId)) return false;
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => UUID.test(s))
    .includes(studioId.toLowerCase());
}

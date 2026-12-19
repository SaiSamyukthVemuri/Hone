
import { readStudioSmsIdentity } from "./sms-identity";

export const STUDIO_NAME_FALLBACK = "your studio";

export function studioSmsDisplayName(studio: { name?: string | null } | null | undefined): string {
  const name = (studio?.name ?? "").trim();
  return name.length > 0 ? name : STUDIO_NAME_FALLBACK;
}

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

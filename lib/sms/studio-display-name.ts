
export const STUDIO_NAME_FALLBACK = "your studio";

export function studioSmsDisplayName(studio: { name?: string | null } | null | undefined): string {
  const name = (studio?.name ?? "").trim();
  return name.length > 0 ? name : STUDIO_NAME_FALLBACK;
}

export async function resolveStudioSmsName(_db: unknown, studio: { id: string; name?: string | null }): Promise<string> {
  return studioSmsDisplayName(studio);
}

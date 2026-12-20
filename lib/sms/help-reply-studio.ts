import { studioSmsDisplayName } from "./studio-display-name";


type Db = { rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

export type HelpReplyStudio = { studioName: string; contact: string | null };

export type StudioSmsIdentity = { displayName: string | null; helpContact: string | null };

const PLAIN_ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const E164 = /^\+[1-9]\d{7,14}$/;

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

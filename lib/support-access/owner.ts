import "server-only";
import { cache } from "react";
import { isMissingFunction } from "@/lib/auth/invitation-choices";
import { createClient } from "@/lib/supabase/server";
import { supportHistory, type SupportHistory } from "./support";

export type SupportNotice = { state: "waiting" } | { state: "open"; endsAt: string };

export const readSupportNotice = cache(async (studioId: string): Promise<SupportNotice | null> => {
  const { data, error } = await (await createClient()).rpc("my_support_notice", { p_studio: studioId });
  if (error) return null;
  const row = data as { state?: unknown; ends_at?: unknown } | null;
  if (row?.state === "waiting") return { state: "waiting" };
  return row?.state === "open" && typeof row.ends_at === "string" ? { state: "open", endsAt: row.ends_at } : null;
});

export async function readMySupport(studioId: string, before: string | null): Promise<SupportHistory | null> {
  const { data, error } = await (await createClient()).rpc("my_support_sessions", { p_studio: studioId, p_before: before });
  if (error && isMissingFunction(error)) return { sessions: [], more: false };
  if (error) return null;
  try {
    return supportHistory(data);
  } catch {
    return null;
  }
}

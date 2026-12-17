import type { createClient } from "@/lib/supabase/server";
import type { WaitlistEntryStatus } from "./admission-model";
import { dbErrorCode } from "@/lib/logging/error-class";

export const OPERATOR_QUEUE_STATUSES = [
  "waiting",
  "claimed",
  "invited",
  "expired",
  "released",
] as const satisfies ReadonlyArray<WaitlistEntryStatus>;

type UserClient = Awaited<ReturnType<typeof createClient>>;

export async function hasActiveWaitlistEntries(
  supabase: UserClient,
  studioId: string,
): Promise<boolean> {
  const { count, error } = await supabase
    .from("new_client_waitlist_entries")
    .select("id", { count: "exact", head: true })
    .eq("studio_id", studioId)
    .in("status", [...OPERATOR_QUEUE_STATUSES]);

  if (error) {
    console.error(
      JSON.stringify({
        event: "waitlist_nav_presence_failed",
        studioId,
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return false;
  }
  return (count ?? 0) > 0;
}

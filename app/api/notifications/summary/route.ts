import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { privateJson as json, requestViewer } from "@/lib/notifications/request-viewer";
import { notificationsViewer } from "@/lib/notifications/viewer";
import { FRESH_MS, SUMMARY_MAX_IDS } from "@/lib/notifications/live-poller";

export const dynamic = "force-dynamic";

export async function GET() {
  const { supabase, identity, refused } = await requestViewer();
  if (refused) return refused;

  try {
    const { data, count, error } = await scopeNotificationsToViewer(
      supabase
        .from("practitioner_notifications")
        .select("id, event_type, created_at", { count: "exact" })
        .eq("studio_id", identity.studio.id)
        .is("read_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(SUMMARY_MAX_IDS),
      identity.practitioner.role === "owner",
      identity.practitioner.id,
    );
    if (error) return json(500, { error: "unavailable" });
    const viewer = notificationsViewer(identity.studio.id, identity.practitioner.id);
    const rows = (data ?? []) as { id: string; event_type: string; created_at: string }[];
    const fresh = rows.filter((r) => Date.now() - Date.parse(r.created_at) < FRESH_MS).map((r) => ({ id: r.id, type: r.event_type }));
    return json(200, { unread: count ?? 0, ids: rows.map((r) => r.id), viewer, fresh });
  } catch {
    return json(500, { error: "unavailable" });
  }
}

import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { RECENT_MAX, type RecentNotification } from "@/lib/notifications/recent";
import { privateJson as json, requestViewer } from "@/lib/notifications/request-viewer";
import { safeInAppHref } from "@/lib/notifications/safe-href";

export const dynamic = "force-dynamic";

type Row = { id: string; title: string; body: string | null; href: string | null; created_at: string; read_at: string | null };

export async function GET() {
  const { supabase, identity, refused } = await requestViewer();
  if (refused) return refused;
  try {
    const { data, error } = await scopeNotificationsToViewer(
      supabase
        .from("practitioner_notifications")
        .select("id, title, body, href, created_at, read_at")
        .eq("studio_id", identity.studio.id)
        .order("created_at", { ascending: false })
        .limit(RECENT_MAX),
      identity.practitioner.role === "owner",
      identity.practitioner.id,
    );
    if (error) return json(500, { error: "unavailable" });
    const items: RecentNotification[] = ((data ?? []) as Row[]).map(({ read_at, href, ...n }) => ({ ...n, href: safeInAppHref(href), unread: read_at === null }));
    return json(200, { items });
  } catch {
    return json(500, { error: "unavailable" });
  }
}

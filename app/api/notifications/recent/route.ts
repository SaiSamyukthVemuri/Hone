import { todayInTz } from "@/lib/booking/tz";
import { checkDisinfectantNotices } from "@/lib/notifications/disinfectant-alerts";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { UNREAD_MAX, type BellFeed } from "@/lib/notifications/recent";
import { privateJson as json, requestViewer } from "@/lib/notifications/request-viewer";

export const dynamic = "force-dynamic";

export async function GET() {
  const { supabase, identity, refused } = await requestViewer();
  if (refused) return refused;
  const { studio, practitioner } = identity;
  try {
    const [{ data, error }, disinfectants] = await Promise.all([
      scopeNotificationsToViewer(
        supabase
          .from("practitioner_notifications")
          .select("id, title, body, created_at")
          .eq("studio_id", studio.id)
          .is("read_at", null)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(UNREAD_MAX),
        practitioner.role === "owner",
        practitioner.id,
      ),
      checkDisinfectantNotices(supabase, studio.id, todayInTz(studio.timezone)),
    ]);
    if (error) return json(500, { error: "unavailable" });
    const feed: BellFeed = {
      items: (data ?? []) as BellFeed["items"],
      alerts: disinfectants.status === "ok" ? disinfectants.alerts.map((a) => ({ id: a.id, text: `${a.contextLabel}: ${a.statusText}`, href: a.href })) : null,
    };
    return json(200, feed);
  } catch {
    return json(500, { error: "unavailable" });
  }
}

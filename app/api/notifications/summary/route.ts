import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { SUMMARY_MAX_IDS } from "@/lib/notifications/live-poller";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function GET() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json(401, { error: "unauthenticated" });

  let identity: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    identity = await getCurrentPractitionerWithStudio();
  } catch (error) {
    if (error instanceof IdentityRefusalError) return json(403, { error: "forbidden" });
    if (typeof (error as { digest?: unknown })?.digest === "string" && (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")) {
      return json(401, { error: "unauthenticated" });
    }
    return json(503, { error: "unavailable" });
  }

  try {
    const { data, count, error } = await scopeNotificationsToViewer(
      supabase
        .from("practitioner_notifications")
        .select("id", { count: "exact" })
        .eq("studio_id", identity.studio.id)
        .is("read_at", null)
        .order("created_at", { ascending: false })
        .limit(SUMMARY_MAX_IDS),
      identity.practitioner.role === "owner",
      identity.practitioner.id,
    );
    if (error) return json(500, { error: "unavailable" });
    const viewer = createHash("sha256").update(`notifications-viewer:${identity.studio.id}:${identity.practitioner.id}`).digest("hex").slice(0, 16);
    return json(200, { unread: count ?? 0, ids: (data ?? []).map((r: { id: string }) => r.id), viewer });
  } catch {
    return json(500, { error: "unavailable" });
  }
}

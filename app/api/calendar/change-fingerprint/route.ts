import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { isCalendarAnchor, isCalendarView } from "@/lib/calendar/calendar-load-range";
import { readCalendarFingerprint } from "@/lib/calendar/change-probe-read";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

function json(status: number, body: Record<string, string>) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

// Security: return only the hash, never a row, name, note or count.
export async function GET(request: NextRequest) {
  const view = request.nextUrl.searchParams.get("view");
  const anchor = request.nextUrl.searchParams.get("anchor");
  if (!isCalendarView(view) || !isCalendarAnchor(anchor)) {
    return json(400, { error: "bad_request" });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json(401, { error: "unauthenticated" });

  let studio: { id: string; timezone: string };
  try {
    ({ studio } = await getCurrentPractitionerWithStudio());
  } catch (error) {
    if (error instanceof IdentityRefusalError) return json(403, { error: "forbidden" });
    if (typeof (error as { digest?: unknown })?.digest === "string" && (error as { digest: string }).digest.startsWith("NEXT_REDIRECT")) {
      return json(401, { error: "unauthenticated" });
    }
    return json(503, { error: "unavailable" });
  }

  try {
    const fingerprint = await readCalendarFingerprint({
      studioId: studio.id,
      timezone: studio.timezone,
      view,
      anchor,
    });
    return json(200, { fingerprint });
  } catch {
    return json(500, { error: "unavailable" });
  }
}

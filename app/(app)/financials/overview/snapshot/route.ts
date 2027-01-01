import { NextResponse, type NextRequest } from "next/server";

import { loadPracticeSnapshot, practiceSnapshotView } from "@/lib/finance/practice-snapshot";
import { readPeriodsBack } from "@/lib/finance/practice-snapshot-view";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });

// Security: the studio and the role come from the session; the address only says how many periods back.
export async function GET(request: NextRequest) {
  const asked = request.nextUrl.searchParams;
  let who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    who = await getCurrentPractitionerWithStudio({ pageStudioId: asked.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    const redirected = typeof (error as { digest?: unknown })?.digest === "string" && String((error as { digest: string }).digest).startsWith("NEXT_REDIRECT");
    if (error instanceof IdentityRefusalError && error.kind === "studio-switched") return refuse(409, "studio_switched");
    return error instanceof IdentityRefusalError || redirected ? refuse(403, "forbidden") : refuse(503, "unavailable");
  }
  const { practitioner, studio } = who;
  if (practitioner.role !== "owner") return refuse(403, "forbidden");
  const back = readPeriodsBack(asked.get("back"));
  if (back === null) return refuse(400, "bad_request");
  try {
    const snapshot = await loadPracticeSnapshot(studio, practitioner, back);
    return snapshot ? NextResponse.json(practiceSnapshotView(snapshot), { headers: NO_STORE }) : refuse(403, "forbidden");
  } catch {
    console.error("[practice-snapshot] the figures could not be read");
    return refuse(503, "unavailable");
  }
}

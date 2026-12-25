import { NextResponse, type NextRequest } from "next/server";

import { todayInTz } from "@/lib/booking/tz";
import { rowsToCsv } from "@/lib/csv";
import { claimLabel } from "@/lib/insurance/claims";
import { loadBatchClaims, loadClaims, type ClaimWithMoney } from "@/lib/insurance/claims-server";
import { isUuid } from "@/lib/insurance/input";
import { monthEndFilter } from "@/lib/insurance/range";
import { insuranceAccess } from "@/lib/insurance/server";
import { WORKSHEET_HEADERS, worksheetRows } from "@/lib/insurance/worksheet";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";
const HEADERS = { "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: HEADERS });

// Security: owner only, never cached, and each download is written to the insurance history first.
export async function GET(request: NextRequest) {
  let who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    who = await getCurrentPractitionerWithStudio({ pageStudioId: new URL(request.url).searchParams.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    if (error instanceof IdentityRefusalError) return error.kind === "studio-switched" ? refuse(409, "studio_switched") : refuse(403, "forbidden");
    return String((error as { digest?: unknown })?.digest ?? "").startsWith("NEXT_REDIRECT") ? refuse(403, "forbidden") : refuse(503, "unavailable");
  }
  const { studio } = who;
  if (who.practitioner.role !== "owner" || (await insuranceAccess(studio.id)).role !== "owner") return refuse(403, "forbidden");
  try {
    const params = Object.fromEntries(request.nextUrl.searchParams), list = params.list;
    const f = monthEndFilter(params, todayInTz(studio.timezone));
    const claims: ClaimWithMoney[] = isUuid(list) ? await loadBatchClaims(studio.id, list) : (await loadClaims(studio.id, f)).filter((c) => c.status !== "draft" && c.status !== "closed");
    if (claims.length === 0) return refuse(404, "no_claims");
    const noted = await (await createClient()).rpc("insurance_note_use", { p_studio_id: studio.id, p_subject: "insurance_export", p_id: isUuid(list) ? list : crypto.randomUUID(), p_action: "exported" });
    if (noted.error || noted.data !== "saved") return refuse(503, "unavailable");
    const csv = rowsToCsv(WORKSHEET_HEADERS, worksheetRows(claims, (c) => claimLabel(c, c.split).word));
    const name = isUuid(list) ? "insurance-list" : `insurance-${f.from}-to-${f.to}`;
    return new NextResponse(csv, { status: 200, headers: { ...HEADERS, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
  } catch {
    return refuse(503, "unavailable");
  }
}

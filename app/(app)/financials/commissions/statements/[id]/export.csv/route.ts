import type { NextRequest } from "next/server";

import { csvFile, refuse } from "@/lib/commissions/csv-response";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  let who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    who = await getCurrentPractitionerWithStudio({ pageStudioId: new URL(request.url).searchParams.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    const redirected = String((error as { digest?: unknown })?.digest ?? "").startsWith("NEXT_REDIRECT");
    if (error instanceof IdentityRefusalError && error.kind === "studio-switched") return refuse(409, "studio_switched");
    return error instanceof IdentityRefusalError || redirected ? refuse(403, "forbidden") : refuse(503, "unavailable");
  }
  if (who.practitioner.role !== "owner") return refuse(403, "forbidden");
  const { id } = await params;
  return csvFile(who.studio.id, ({ source, book }) => {
    const s = source.statements.find((x) => x.id === id);
    return s ? { entries: book.entries.filter((e) => e.statement === s.id), fileName: `commission-statement-${s.period_start}-to-${s.period_end}.csv` } : null;
  });
}

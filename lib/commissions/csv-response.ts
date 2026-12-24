import "server-only";

import { NextResponse, type NextRequest } from "next/server";

import { rowsToCsv } from "@/lib/csv";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

import { openBook, type Book, type Entry, type Source } from "./book";
import { CSV_HEADERS, linesCsvRows } from "./report";
import { loadSource, loadTeam } from "./server";
import { entrySteps, entryTitle } from "./words";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;
export const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });

// Security: owner only, never cached, no client names.
export async function ownerSession(request: NextRequest): Promise<{ studioId: string } | { refusal: NextResponse }> {
  let who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    who = await getCurrentPractitionerWithStudio({ pageStudioId: request.nextUrl.searchParams.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    const redirected = String((error as { digest?: unknown })?.digest ?? "").startsWith("NEXT_REDIRECT");
    if (error instanceof IdentityRefusalError && error.kind === "studio-switched") return { refusal: refuse(409, "studio_switched") };
    return { refusal: error instanceof IdentityRefusalError || redirected ? refuse(403, "forbidden") : refuse(503, "unavailable") };
  }
  if (who.practitioner.role !== "owner") return { refusal: refuse(403, "forbidden") };
  return { studioId: who.studio.id };
}

export async function csvFile(studioId: string, pick: (x: { source: Source; book: Book; team: string[] }) => { entries: Entry[]; fileName: string } | null): Promise<NextResponse> {
  try {
    const [source, team] = await Promise.all([loadSource(studioId), loadTeam(studioId)]);
    if (!source) return refuse(403, "forbidden");
    const picked = pick({ source, book: openBook(source), team: team.map((p) => p.id) });
    if (!picked) return refuse(404, "not_found");
    const services = new Map(source.visits.map((v) => [v.id, v.service ?? ""]));
    const rows = linesCsvRows(picked.entries, new Map(team.map((p) => [p.id, p.name])), entrySteps, entryTitle, services);
    return new NextResponse(rowsToCsv(CSV_HEADERS, rows), {
      status: 200,
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${picked.fileName}"`, ...NO_STORE, "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return refuse(503, "unavailable");
  }
}

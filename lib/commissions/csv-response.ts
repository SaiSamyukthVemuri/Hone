import "server-only";

import { NextResponse } from "next/server";

import { rowsToCsv } from "@/lib/csv";

import { openBook, type Book, type Entry, type Source } from "./book";
import { CSV_HEADERS, linesCsvRows } from "./report";
import { loadServices, loadSource, loadTeam } from "./server";
import { entrySteps, entryTitle } from "./words";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;
export const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });

// Security: never cached, no client names.
export async function csvFile(studioId: string, pick: (x: { source: Source; book: Book; team: string[]; services: string[] }) => { entries: Entry[]; fileName: string } | null): Promise<NextResponse> {
  try {
    const [source, team, services] = await Promise.all([loadSource(studioId), loadTeam(studioId), loadServices(studioId)]);
    if (!source) return refuse(403, "forbidden");
    const picked = pick({ source, book: openBook(source), team: team.map((p) => p.id), services: services.map((x) => x.id) });
    if (!picked) return refuse(404, "not_found");
    const serviceOf = new Map(source.visits.map((v) => [v.id, v.service ?? ""]));
    const rows = linesCsvRows(picked.entries, new Map(team.map((p) => [p.id, p.name])), entrySteps, entryTitle, serviceOf);
    return new NextResponse(rowsToCsv(CSV_HEADERS, rows), {
      status: 200,
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${picked.fileName}"`, ...NO_STORE, "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return refuse(503, "unavailable");
  }
}

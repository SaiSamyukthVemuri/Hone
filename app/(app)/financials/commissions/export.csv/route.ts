import type { NextRequest } from "next/server";

import { csvFile, ownerSession } from "@/lib/commissions/csv-response";
import { currencies, readFilters, shown } from "@/lib/commissions/report";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const session = await ownerSession(request);
  if ("refusal" in session) return session.refusal;
  return csvFile(session.studioId, ({ source, book, team }) => {
    const services = [...new Set(source.visits.map((v) => v.service_id).filter((s): s is string => s !== null))];
    const f = readFilters(Object.fromEntries(request.nextUrl.searchParams), source.today, { practitioners: team, services });
    return { entries: currencies(source, book).flatMap((c) => shown(source, book, c, f)), fileName: `commissions-${f.period.start}-to-${f.period.end}.csv` };
  });
}

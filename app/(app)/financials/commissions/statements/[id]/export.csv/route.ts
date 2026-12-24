import type { NextRequest } from "next/server";

import { csvFile, ownerSession } from "@/lib/commissions/csv-response";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await ownerSession(request);
  if ("refusal" in session) return session.refusal;
  const { id } = await params;
  return csvFile(session.studioId, ({ source, book }) => {
    const s = source.statements.find((x) => x.id === id);
    return s ? { entries: book.entries.filter((e) => e.statement === s.id), fileName: `commission-statement-${s.period_start}-to-${s.period_end}.csv` } : null;
  });
}

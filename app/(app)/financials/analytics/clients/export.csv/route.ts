import { NextResponse, type NextRequest } from "next/server";

import { type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { localDateString } from "@/lib/booking/tz";
import { parseClientsParams } from "@/lib/business-analytics/clients-params";
import { clientsCsv, clientsCsvFileName } from "@/lib/business-analytics/clients-csv";
import { loadOverview } from "@/lib/business-analytics/server/overview-read";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });

export async function GET(request: NextRequest) {
  let who: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    who = await getCurrentPractitionerWithStudio({ pageStudioId: new URL(request.url).searchParams.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    const redirected = typeof (error as { digest?: unknown })?.digest === "string" && String((error as { digest: string }).digest).startsWith("NEXT_REDIRECT");
    if (error instanceof IdentityRefusalError && error.kind === "studio-switched") return refuse(409, "studio_switched");
    return error instanceof IdentityRefusalError || redirected ? refuse(403, "forbidden") : refuse(503, "unavailable");
  }
  const { practitioner, studio } = who;
  if (practitioner.role !== "owner") return refuse(403, "forbidden");

  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  const currency: PaymentCurrency | null = jurisdiction.ok ? jurisdiction.jurisdiction.currency : null;

  const raw: Record<string, string | string[]> = {};
  for (const key of new Set(request.nextUrl.searchParams.keys())) {
    if (key === PAGE_STUDIO_PARAM) continue;
    const all = request.nextUrl.searchParams.getAll(key);
    raw[key] = all.length === 1 ? all[0] : all;
  }
  const parsedClients = parseClientsParams(raw, { strict: true });
  if (!parsedClients.ok) return refuse(400, "bad_request");
  const now = new Date();
  const read = await loadOverview(practitioner, studio, currency, raw, { strict: true, csv: "clients", clients: parsedClients.params }, now);
  if (read.access !== "granted") return refuse(403, "forbidden");
  if (!read.ok) return read.reason === "bad_request" ? refuse(400, "bad_request") : refuse(503, "unavailable");

  let body: string;
  try {
    body = clientsCsv(read.view, { preparedOn: localDateString(now, studio.timezone) });
  } catch {
    return refuse(503, "unavailable");
  }
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${clientsCsvFileName(read.view.currentRange)}"`,
      ...NO_STORE,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

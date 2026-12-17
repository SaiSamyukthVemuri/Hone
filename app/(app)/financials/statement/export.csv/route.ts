import { NextResponse, type NextRequest } from "next/server";

import { type PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { parseQuickbooksDateBasis, quickbooksCsv, quickbooksCsvFileName, quickbooksDateFormat } from "@/lib/finance/quickbooks-export";
import { loadQuickbooksExport } from "@/lib/finance/quickbooks-read";
import { salesTaxCsv, salesTaxCsvFileName } from "@/lib/finance/quickbooks-sales-tax";
import { loadQuickbooksSalesTax } from "@/lib/finance/quickbooks-sales-tax-read";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });
const one = (q: URLSearchParams, key: string) => (q.getAll(key).length === 1 ? (q.get(key) ?? undefined) : undefined);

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

  const q = request.nextUrl.searchParams;
  if (q.has("report")) {
    if (q.getAll("report").length !== 1 || q.get("report") !== "sales_tax" || q.has("basis")) return refuse(400, "bad_request");
    return salesTaxResponse(practitioner, studio, one(q, "from"), one(q, "to"));
  }
  const basis = q.getAll("basis").length > 1 ? null : parseQuickbooksDateBasis(q.get("basis"));
  if (!basis) return refuse(400, "bad_request");
  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  const currency: PaymentCurrency | null = jurisdiction.ok ? jurisdiction.jurisdiction.currency : null;

  let body: string;
  let fileName: string;
  try {
    const read = basis === "transaction"
      ? await loadQuickbooksExport(practitioner, studio, currency, one(q, "from"), one(q, "to"), undefined, { dateBasis: "transaction" })
      : await loadQuickbooksExport(practitioner, studio, currency, one(q, "from"), one(q, "to"));
    if (read.access !== "granted") return refuse(403, "forbidden");
    if (!read.ok) {
      if (read.reason === "bad_request") return refuse(400, "bad_request");
      if (read.reason === "too_many_appointments") return refuse(422, "range_too_large");
      return refuse(503, "unavailable");
    }
    body = quickbooksCsv(read.rows, read.currency, quickbooksDateFormat(jurisdiction.ok ? jurisdiction.jurisdiction.country : null));
    fileName = quickbooksCsvFileName(read.range, basis);
  } catch {
    return refuse(503, "unavailable");
  }

  return csvResponse(body, fileName);
}

type Who = Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;

async function salesTaxResponse(practitioner: Who["practitioner"], studio: Who["studio"], from: string | undefined, to: string | undefined) {
  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  const currency: PaymentCurrency | null = jurisdiction.ok ? jurisdiction.jurisdiction.currency : null;
  try {
    const read = await loadQuickbooksSalesTax(practitioner, studio, currency, from, to);
    if (read.access !== "granted") return refuse(403, "forbidden");
    if (!read.ok) {
      if (read.reason === "bad_request") return refuse(400, "bad_request");
      if (read.reason === "too_many_rows") return refuse(422, "range_too_large");
      return refuse(503, "unavailable");
    }
    return csvResponse(salesTaxCsv(read.rows, read.currency, quickbooksDateFormat(jurisdiction.ok ? jurisdiction.jurisdiction.country : null)), salesTaxCsvFileName(read.range));
  } catch {
    return refuse(503, "unavailable");
  }
}

function csvResponse(body: string, fileName: string) {
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      ...NO_STORE,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

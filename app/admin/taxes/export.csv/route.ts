import { businessCsv } from "@/lib/admin/business/csv-response";
import { one } from "@/lib/admin/business/period";
import { taxRecordsCsv, taxSummaryCsv } from "@/lib/admin/business/tax-csv";

export const dynamic = "force-dynamic";
export const GET = (request: Request) => {
  const records = new URL(request.url).searchParams.get("records") === "1";
  return businessCsv(request, records ? "hone-tax-records" : "hone-tax-summary", ({ book, filters, params }) => (records ? taxRecordsCsv : taxSummaryCsv)(book, filters, one(params.place) || null));
};

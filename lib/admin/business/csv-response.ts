import "server-only";
import { NextResponse } from "next/server";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { loadBook, pageClock, type LoadedBook } from "./book-reads";
import { readFilters, type Filters, type RawParams } from "./period";

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

// Security: the operator check runs before any read, and each export is on the operator audit log.
export async function businessCsv(request: Request, name: string, make: (page: LoadedBook & { filters: Filters; params: RawParams }) => string): Promise<Response> {
  const user = await requirePlatformAdmin();
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const filters = readFilters(params, await pageClock());
  const loaded = await loadBook(filters);
  if (loaded.book.unread.length > 0) return new NextResponse("The figures could not be read in full, so there is no file. Go back and try again.", { status: 503 });
  const { period, currency } = filters;
  const { mode } = loaded.book;
  await logAdminAction({ actorUserId: user.id, actorEmail: user.email, targetType: "hone_business", action: "hone_business_exported", outcome: "succeeded", metadata: { name, from: period.from, to: period.to, currency, data: mode } });
  return new NextResponse(BYTE_ORDER_MARK + make({ ...loaded, filters, params }), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}-${period.from}-to-${period.to}-${currency}${mode === "live" ? "" : "-" + mode}.csv"`, "Cache-Control": "no-store" },
  });
}

import { NextResponse, type NextRequest } from "next/server";

import { loadOwnerClientStatement } from "@/lib/finance/owner-client-statement";
import { parseStatementCsvFormat, statementCsv, statementCsvFileName } from "@/lib/finance/statement-csv";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "no-store, private" } as const;
const refuse = (status: number, error: string) => NextResponse.json({ error }, { status, headers: NO_STORE });

export async function GET(request: NextRequest, { params }: { params: Promise<{ clientId: string }> }) {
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

  const { clientId } = await params;
  if (!UUID.test(clientId)) return refuse(404, "not_found");

  const q = request.nextUrl.searchParams;
  const format = parseStatementCsvFormat(q.getAll("format"));
  if (format === null) return refuse(400, "bad_request");
  let result: Awaited<ReturnType<typeof loadOwnerClientStatement>>;
  try {
    result = await loadOwnerClientStatement({
      practitioner,
      studio,
      clientId,
      monthParam: q.getAll("month").length > 1 ? "invalid" : (q.get("month") ?? undefined),
      viewParam: q.getAll("view").length > 1 ? "invalid" : (q.get("view") ?? undefined),
      strict: true,
      now: new Date(),
    });
  } catch {
    return refuse(503, "unavailable");
  }
  if (!result.ok) {
    if (result.refusal === "not_owner") return refuse(403, "forbidden");
    if (result.refusal === "bad_request") return refuse(400, "bad_request");
    if (result.refusal === "not_found") return refuse(404, "not_found");
    return refuse(503, "unavailable");
  }

  let body: string;
  try {
    body = statementCsv(result.document, result.offDocumentWithMoney, format);
  } catch {
    return refuse(503, "unavailable");
  }

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${statementCsvFileName(result.document.scope, format)}"`,
      ...NO_STORE,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

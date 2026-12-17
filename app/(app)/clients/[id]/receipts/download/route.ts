import { getRequiredAppOrigin } from "@/lib/app-origin";
import { localDateString } from "@/lib/booking/tz";
import { readRecordedPaymentReceiptIdentity } from "@/lib/billing/owner-recorded-payment-receipt-view";
import { loadOwnerRecordedPaymentCollection, loadOwnerRecordedPaymentReceipts } from "@/lib/billing/owner-recorded-payment-receipts";
import type { RecordedPaymentReference } from "@/lib/billing/recorded-payment-receipt";
import { receiptReferenceKey } from "@/lib/billing/receipt-number";
import { issueReceipts } from "@/lib/billing/receipt-number-issue";
import { buildIssuedRecordedReceipt } from "@/lib/billing/receipt-snapshot";
import { type ReceiptDocument } from "@/lib/billing/receipt-document";
import { loadOwnerCardReceipts } from "@/lib/billing/owner-card-receipts";
import { describeReceiptPeriodDownload, PERIOD_RECEIPT_PDF_MAX_BYTES, PERIOD_RECEIPT_PDF_MAX_RECEIPTS, resolveReceiptPeriod, type ReceiptPeriod } from "@/lib/billing/receipt-period";
import { loadPaymentReceiptCollectionView, loadPaymentReceiptView } from "@/lib/billing/payment-receipt-view";
import { renderReceiptCollectionPdf } from "@/lib/billing/receipt-pdf";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import { dbErrorCode } from "@/lib/logging/error-class";
import { PAGE_STUDIO_PARAM } from "@/lib/studio/page-studio";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

export const dynamic = "force-dynamic";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const refuse = (status: number, message: string) => new Response(message, { status, headers: PRIVATE_HEADERS });

function pdfResponse(pdf: Uint8Array, filename: string): Response {
  return new Response(new Uint8Array(pdf), {
    headers: {
      ...PRIVATE_HEADERS,
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

const SHORTER_PERIOD = "This period is too large for one PDF. Choose a shorter receipt period.";

type OwnerScope = { viewer: { role: string }; studioId: string; clientId: string };

function parseRecordedReference(value: FormDataEntryValue): RecordedPaymentReference | null {
  if (typeof value !== "string") return null;
  const [source, id, extra] = value.split(":");
  if (extra !== undefined || (source !== "settlement" && source !== "visit_external_payment") || !isReceiptRouteId(id)) return null;
  return { source, id: id.toLowerCase() };
}

async function recordedDocuments(scope: OwnerScope, references: readonly RecordedPaymentReference[]): Promise<ReceiptDocument[] | null> {
  if (!references.length) return [];
  const result = await loadOwnerRecordedPaymentCollection({ ...scope, references });
  if (!result.ok || result.payments.length !== references.length) return null;
  const identity = await readRecordedPaymentReceiptIdentity(scope.studioId, scope.clientId);
  if (!identity.ok) return null;
  const issued = await issueReceipts(scope.studioId, result.payments);
  if (!issued) return null;
  const documents = result.payments.map((payment) =>
    buildIssuedRecordedReceipt(payment, issued.get(receiptReferenceKey(payment))!, payment, identity.identity));
  return documents.every(Boolean) ? (documents as ReceiptDocument[]) : null;
}

async function downloadReceiptPeriod(form: FormData, scope: OwnerScope & { studioTimezone: string }): Promise<Response> {
  const field = (name: string) => {
    const values = form.getAll(name);
    if (!values.length) return undefined;
    return values.length === 1 && typeof values[0] === "string" ? values[0] : [];
  };
  const resolved = resolveReceiptPeriod({
    receipt_period: field("receipt_period"),
    receipt_month: field("receipt_month"),
    receipt_year: field("receipt_year"),
    receipt_from: field("receipt_from"),
    receipt_to: field("receipt_to"),
  }, localDateString(new Date(), scope.studioTimezone));
  if (!resolved.ok) return refuse(400, resolved.message);
  const { period } = resolved;
  const descriptor = describeReceiptPeriodDownload(period);
  if (!descriptor) return refuse(400, "Choose a month, year, custom dates or full history to download.");

  return downloadReceiptSet(scope, period, descriptor.label);
}

async function downloadReceiptSet(
  scope: OwnerScope & { studioTimezone: string },
  period: ReceiptPeriod,
  label: string,
  appointmentIds?: readonly string[],
): Promise<Response> {
  const criteria = appointmentIds ? { ...scope, period, appointmentIds } : { ...scope, period };
  const [cards, recorded] = await Promise.all([
    loadOwnerCardReceipts(criteria),
    loadOwnerRecordedPaymentReceipts(criteria),
  ]);
  if (!cards.ok || !recorded.ok) {
    if ((!cards.ok && cards.reason === "too_many") || (!recorded.ok && recorded.reason === "too_many")) return refuse(413, SHORTER_PERIOD);
    return refuse(503, "The complete set of receipts could not be read. Try again.");
  }
  if (appointmentIds) {
    const visitIds = new Set([...cards.rows.map((row) => row.appointment_id), ...recorded.rows.map((row) => row.appointmentId)]);
    if (appointmentIds.some((id) => !visitIds.has(id))) {
      return refuse(404, "One or more selected visits have no available receipts.");
    }
  }
  const count = cards.rows.length + recorded.rows.length;
  if (!count) return refuse(404, "No payment receipts are available for this period.");
  if (count > PERIOD_RECEIPT_PDF_MAX_RECEIPTS) return refuse(413, SHORTER_PERIOD);

  const [cardView, recordedView] = await Promise.all([
    cards.rows.length
      ? loadPaymentReceiptCollectionView({ ...scope, includeRefunds: true, attemptIds: cards.rows.map((row) => row.id) })
      : Promise.resolve({ ok: true as const, documents: [] }),
    recordedDocuments(scope, recorded.rows),
  ]);
  if (!cardView.ok || !recordedView || cardView.documents.length + recordedView.length !== count) {
    return refuse(503, "The complete set of receipts could not be prepared. Try again.");
  }
  const documents = [...cardView.documents, ...recordedView].sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());
  if ("startLocal" in period && documents.some((doc) => {
    const day = localDateString(doc.issuedAt, scope.studioTimezone);
    return day < period.startLocal || day >= period.endLocalExclusive;
  })) return refuse(503, "The receipts changed. Reopen this period and try again.");

  const pdf = await renderReceiptCollectionPdf(documents, `Payment receipts | ${label}`);
  if (pdf.byteLength > PERIOD_RECEIPT_PDF_MAX_BYTES) return refuse(413, SHORTER_PERIOD);
  return pdfResponse(pdf, appointmentIds ? "visit-payment-receipts.pdf" : "period-payment-receipts.pdf");
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== getRequiredAppOrigin()) return refuse(403, "Open the client's receipts in Hone.");
  const url = new URL(request.url);

  let identity: Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;
  try {
    identity = await getCurrentPractitionerWithStudio({ pageStudioId: url.searchParams.get(PAGE_STUDIO_PARAM) });
  } catch (error) {
    if (error instanceof IdentityRefusalError && error.kind === "studio-switched") {
      return refuse(409, "Your studio changed. Reopen this client's receipts to download the PDF.");
    }
    const hint = (error as { digest?: unknown } | null)?.digest;
    if (error instanceof IdentityRefusalError || (typeof hint === "string" && hint.startsWith("NEXT_REDIRECT"))) {
      return refuse(403, "Only studio owners can download these receipts.");
    }
    return refuse(503, "The receipts could not be prepared. Try again.");
  }
  const { practitioner, studio } = identity;
  if (practitioner.role !== "owner") return refuse(403, "Only studio owners can download these receipts.");

  const { id } = await params;
  if (!isReceiptRouteId(id)) return refuse(404, "Receipts unavailable.");
  if (request.headers.get("content-type") !== "application/x-www-form-urlencoded") {
    return refuse(400, "Select the receipts to download in Hone.");
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse(400, "Select the receipts to download in Hone.");
  }
  const scope = { viewer: { role: practitioner.role }, studioId: studio.id, clientId: id };
  const selection = form.getAll("attempt");
  const recordedFields = form.getAll("recorded");
  const visits = form.getAll("visit");
  if (form.has("receipt_period")) {
    if (selection.length || recordedFields.length || visits.length) return refuse(400, "Choose one way to select receipts.");
    try {
      return await downloadReceiptPeriod(form, { ...scope, studioTimezone: studio.timezone });
    } catch (error) {
      console.error(JSON.stringify({ event: "owner_receipt_period_download_failed", code: dbErrorCode(error) }));
      return refuse(503, "The receipts could not be prepared. Try again.");
    }
  }
  if (visits.length) {
    if (selection.length || recordedFields.length || visits.length > 10 || !visits.every(isReceiptRouteId)) {
      return refuse(400, "Select one to ten visits to download.");
    }
    const ids = [...new Set(visits.map((visit) => visit.toLowerCase()))];
    try {
      return await downloadReceiptSet({ ...scope, studioTimezone: studio.timezone }, { kind: "history" }, "Selected visits", ids);
    } catch (error) {
      console.error(JSON.stringify({ event: "owner_visit_receipt_download_failed", code: dbErrorCode(error) }));
      return refuse(503, "The receipts could not be prepared. Try again.");
    }
  }
  const selectedCount = selection.length + recordedFields.length;
  const references = recordedFields.map(parseRecordedReference);
  if (!selectedCount || selectedCount > 10 || !selection.every(isReceiptRouteId) || !references.every((reference) => reference !== null)) {
    return refuse(400, "Select one to ten receipts to download.");
  }
  const attemptIds = [...new Set(selection.map((attempt) => attempt.toLowerCase()))];
  const recorded = [...new Map(references.map((reference) => [`${reference.source}:${reference.id}`, reference])).values()];
  try {
    const [cardReceipts, otherReceipts] = await Promise.all([
      Promise.all(attemptIds.map((attemptId) => loadPaymentReceiptView({ ...scope, attemptId, includeRefunds: true }))),
      recordedDocuments(scope, recorded),
    ]);
    if (!otherReceipts || !cardReceipts.every((receipt) => receipt.ok)) {
      return refuse(404, "One or more selected receipts are unavailable.");
    }
    const pdf = await renderReceiptCollectionPdf([...cardReceipts.map((receipt) => receipt.document), ...otherReceipts]);
    return pdfResponse(pdf, "selected-payment-receipts.pdf");
  } catch {
    return refuse(503, "The receipts could not be prepared. Try again.");
  }
}

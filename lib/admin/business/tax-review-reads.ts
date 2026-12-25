import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadStudios } from "../studios";
import { loadSample } from "./book-reads";
import { sampleReviews, type InvoiceOutcome, type RegistrationReview, type TaxInvoice, type TaxReviews } from "./tax-reviews";

type InvoiceRow = { invoice_id: string; studio_id: string | null; currency: string; total_cents: number; paid_at: string; outcome: InvoiceOutcome | null; note: string | null; reviewed_at: string | null };
type RegistrationRow = { id: number; country: string; region: string | null; selling_entity: string; registration_type: string; registration_number: string; effective_on: string; confirmed_with: string; reviewed_at: string };
const iso = (at: string) => new Date(at).toISOString();

async function rows<Row>(read: string, page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>, key: (row: Row) => string): Promise<Row[] | null> {
  let reason: unknown = null;
  try {
    const { data, error } = await fetchAllRows<Row>(async (a, b) => { const r = await page(a, b); return { data: r.data as Row[] | null, error: r.error }; }, { rowKey: key });
    if (data) return data;
    reason = error;
  } catch (error) {
    reason = error;
  }
  console.error(JSON.stringify({ event: "admin_business_read_failed", read, reason: dbErrorCode(reason), timestamp: new Date().toISOString() }));
  return null;
}

export async function loadTaxReviews(): Promise<TaxReviews & { sample: boolean }> {
  await requirePlatformAdmin();
  const sample = await loadSample();
  if (sample) return { ...sampleReviews(sample.book, sample), sample: true };
  const admin = createAdminClient();
  const [{ studios }, invoices, registrations] = await Promise.all([
    loadStudios(),
    rows<InvoiceRow>("invoices without tax", (a, b) => admin.rpc("hone_invoices_without_tax", { p_live: !onSyntheticKappa() }).order("invoice_id").range(a, b), (r) => r.invoice_id),
    rows<RegistrationRow>("registration reviews", (a, b) => admin.from("hone_tax_registration_reviews").select("id, country, region, selling_entity, registration_type, registration_number, effective_on, confirmed_with, reviewed_at").order("id").range(a, b), (r) => String(r.id)),
  ]);
  const names = new Map(studios.map((s) => [s.id, s.name]));
  const newest = new Map((registrations ?? []).map((r): [string, RegistrationReview] => {
    const place = r.country + (r.region ? "-" + r.region : "");
    return [place, { place, entity: r.selling_entity, type: r.registration_type, number: r.registration_number, effectiveOn: r.effective_on, confirmedWith: r.confirmed_with, at: iso(r.reviewed_at) }];
  }));
  return {
    sample: false, registrations: registrations && [...newest.values()],
    invoices: invoices && invoices.map((r): TaxInvoice => ({
      invoice: r.invoice_id, studioId: r.studio_id, studio: (r.studio_id && names.get(r.studio_id)) || "Removed studio", currency: r.currency.toUpperCase(), totalCents: Number(r.total_cents), paidAt: iso(r.paid_at),
      review: r.outcome && r.reviewed_at ? { outcome: r.outcome, note: r.note, at: iso(r.reviewed_at) } : null,
    })).sort((a, b) => a.paidAt.localeCompare(b.paidAt)),
  };
}

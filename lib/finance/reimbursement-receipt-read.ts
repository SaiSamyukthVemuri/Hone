import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { PaymentCurrency } from "@/lib/billing/payment-jurisdiction";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { EXTERNALLY_COLLECTED_METHODS } from "@/lib/billing/settlement-types";
import { receiptRegistration, type TaxRegistrationSnapshot } from "@/lib/billing/tax/receipt-registration";
import { localDateString } from "@/lib/booking/tz";
import { insurerDocumentName } from "@/lib/clients/identity";
import { readLegalIdentity } from "@/lib/clients/legal-identity";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { loadClientStatementRead } from "@/lib/finance/client-statement-read";
import { buildStatementDocument } from "@/lib/finance/statement-document";
import { visitsPaidByInsurer } from "@/lib/insurance/insurer-payments";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { buildReimbursementReceipt, resolveReimbursementRange, type ReceiptPractitioner, type ReimbursementReceipt, type VisitRecord, type VisitSale } from "./reimbursement-receipt";

type ReceiptStudio = Pick<Studio, "id" | "name" | "timezone" | "legal_entity_name" | "address" | "owner_email" | "postcare_contact_email">;

export type ReimbursementRead =
  | { ok: true; receipt: ReimbursementReceipt; currency: PaymentCurrency }
  | { ok: false; refusal: "not_owner" | "not_found" | "bad_range" | "currency_unknown" | "too_many" | "unavailable" };

type SaleRow = TaxRegistrationSnapshot & { appointment_id: string | null; amount_cents: number | null; tax_cents: number | null; tax_settings_id: string | null };
const SALE_COLUMNS = "appointment_id, amount_cents, tax_cents, tax_settings_id";
const REGISTRATION_COLUMNS = "(id, studio_id, registration_number)";

async function readVisitSales(supabase: SupabaseClient, studioId: string, ids: readonly string[]): Promise<Map<string, VisitSale> | null> {
  const [cards, settlements] = await Promise.all([
    readInChunks<SaleRow>(ids, (chunk) =>
      supabase.from("payment_charge_attempts").select(`${SALE_COLUMNS}, receipt_settings:studio_tax_settings!payment_charge_attempts_tax_settings_fk${REGISTRATION_COLUMNS}`).eq("studio_id", studioId).eq("charge_reason", "session_payment").eq("status", "succeeded").eq("stripe_livemode", true).is("visit_bill_id", null).in("appointment_id", chunk).overrideTypes<SaleRow[], { merge: false }>(),
    ),
    readInChunks<SaleRow>(ids, (chunk) =>
      supabase.from("appointment_settlements").select(`${SALE_COLUMNS}, receipt_settings:studio_tax_settings!appointment_settlements_tax_settings_fk${REGISTRATION_COLUMNS}`).eq("studio_id", studioId).is("superseded_at", null).in("method", EXTERNALLY_COLLECTED_METHODS).in("appointment_id", chunk).overrideTypes<SaleRow[], { merge: false }>(),
    ),
  ]);
  if (!cards.ok || !settlements.ok) return null;
  const sales = new Map<string, VisitSale>();
  for (const id of ids) {
    const rows = [...cards.rows, ...settlements.rows].filter((r) => r.appointment_id === id);
    if (rows.length !== 1) continue;
    const { amount_cents: totalCents, tax_cents: taxCents, tax_settings_id: settingsId } = rows[0];
    if (typeof totalCents === "number" && typeof taxCents === "number") sales.set(id, { totalCents, taxCents, registration: settingsId ? receiptRegistration(rows[0], studioId, settingsId) : null });
  }
  return sales;
}

type RecordRow = {
  id: string;
  practitioner_id: string | null;
  service: { name: string | null } | null;
  sessions: Array<{ practitioner_id: string | null; performed_by_practitioner_id: string | null; deleted_at: string | null }> | null;
};

async function readVisitRecords(supabase: SupabaseClient, studioId: string, ids: readonly string[]): Promise<Map<string, VisitRecord> | null> {
  const [visits, team] = await Promise.all([
    readInChunks<RecordRow>(ids, (chunk) =>
      supabase.from("appointments").select("id, practitioner_id, service:services(name), sessions(practitioner_id, performed_by_practitioner_id, deleted_at)").eq("studio_id", studioId).in("id", chunk).overrideTypes<RecordRow[], { merge: false }>(),
    ),
    supabase.from("practitioners").select("id, display_name").eq("studio_id", studioId).overrideTypes<Array<{ id: string; display_name: string | null }>, { merge: false }>(),
  ]);
  if (!visits.ok || team.error || !team.data) return null;
  const names = new Map(team.data.map((p) => [p.id, text(p.display_name)]));
  const records = new Map<string, VisitRecord>();
  for (const v of visits.rows) {
    const charts = (v.sessions ?? []).filter((s) => s.deleted_at === null);
    const performers = charts.length > 0 ? charts.map((s) => s.performed_by_practitioner_id ?? s.practitioner_id) : [v.practitioner_id];
    const practitioners: ReceiptPractitioner[] = [...new Set(performers)].flatMap((id) => (id ? [{ id, name: names.get(id) ?? null }] : []));
    practitioners.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.id.localeCompare(b.id));
    records.set(v.id, { serviceName: text(v.service?.name), practitioners });
  }
  return ids.every((id) => records.has(id)) ? records : null;
}

const text = (v: string | null | undefined) => v?.trim() || null;

export async function loadReimbursementReceipt(args: {
  practitioner: { readonly role: string };
  studio: ReceiptStudio;
  clientId: string;
  from: string | string[] | undefined;
  to: string | string[] | undefined;
  now: Date;
  supabaseClient?: SupabaseClient;
}): Promise<ReimbursementRead> {
  const { practitioner, studio, clientId, now } = args;
  if (practitioner.role !== "owner") return { ok: false, refusal: "not_owner" };
  const today = localDateString(now, studio.timezone);
  const resolved = resolveReimbursementRange(args.from, args.to, today);
  if (!resolved.ok) return { ok: false, refusal: "bad_range" };

  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  if (!jurisdiction.ok) return { ok: false, refusal: "currency_unknown" };
  const { currency } = jurisdiction.jurisdiction;
  const supabase = args.supabaseClient ?? (await createClient());
  const read = await loadClientStatementRead(practitioner, studio, currency, clientId, now, supabase);
  if (read.access !== "granted") return { ok: false, refusal: "not_owner" };
  if (!read.ok) {
    if (read.reason === "client_not_found" || read.reason === "invalid_client") return { ok: false, refusal: "not_found" };
    return { ok: false, refusal: read.reason === "too_many_appointments" ? "too_many" : "unavailable" };
  }
  const built = buildStatementDocument({
    studioId: studio.id,
    identity: { studioName: studio.name, legalEntityName: null, address: null, contactEmail: null },
    client: read.client,
    scope: { kind: "range", ...resolved.range },
    currency,
    preparedOn: today,
    visits: read.visits,
    feeItems: read.feeItems,
  });
  if (!built.ok) return { ok: false, refusal: "unavailable" };

  const visitIds = built.document.visits.map((v) => v.appointmentId);
  const [legal, client, records, sales, insurerPaid] = await Promise.all([
    readLegalIdentity(supabase, clientId),
    supabase.from("clients").select("name, date_of_birth").eq("id", clientId).eq("studio_id", studio.id).maybeSingle(),
    readVisitRecords(supabase, studio.id, visitIds),
    readVisitSales(supabase, studio.id, visitIds),
    visitsPaidByInsurer(supabase, studio.id, visitIds).catch(() => null),
  ]);
  if (!legal.ok || client.error || !client.data || !records || !sales || !insurerPaid) return { ok: false, refusal: "unavailable" };
  const row = client.data as { name: string | null; date_of_birth: string | null };

  return {
    ok: true,
    currency,
    receipt: buildReimbursementReceipt({
      document: built.document,
      range: resolved.range,
      studio: { name: studio.name, legalName: text(studio.legal_entity_name), address: text(studio.address), contactEmail: studioClientContactEmail(studio) },
      client: { id: clientId, documentName: insurerDocumentName({ name: row.name, ...legal.value }), dateOfBirth: row.date_of_birth },
      records,
      sales,
      insurerPaid,
    }),
  };
}

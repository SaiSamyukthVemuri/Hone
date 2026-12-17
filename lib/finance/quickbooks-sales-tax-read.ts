import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { parseQuickbooksRange, type QuickbooksRange } from "./quickbooks-export";
import { salesTaxRows, type SaleKind, type SalesTaxInput, type SalesTaxRow } from "./quickbooks-sales-tax";

const LINE_CAP = 5000;

export type QuickbooksSalesTax =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "bad_request" | "currency_unknown" | "read_failed" | "too_many_rows" }
  | { access: "granted"; ok: true; range: QuickbooksRange; currency: string; rows: SalesTaxRow[] };

type LineDb = { sale_kind: SaleKind; sale_id: string; label: string; rate_milli_pct: number; tax_date: string; taxable_cents: number; tax_cents: number };
type RefundDb = { id: string; appointment_id: string; attempt_id: string | null; amount_cents: number; reversed_tax_cents: number; confirmed_at: string | null; stripe_refund_id: string | null };
type SaleDb = { id: string; appointment_id: string | null; superseded_at?: string | null; status?: string; stripe_livemode?: boolean | null };

const LINE_COLS = "sale_kind, sale_id, label, rate_milli_pct, tax_date, taxable_cents, tax_cents";

export async function loadQuickbooksSalesTax(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  studioCurrency: string | null,
  from: string | string[] | undefined,
  to: string | string[] | undefined,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<QuickbooksSalesTax> {
  if (practitioner.role !== "owner") return { access: "refused" };
  const parsed = parseQuickbooksRange(from, to);
  if (!parsed.ok) return { access: "granted", ok: false, reason: "bad_request" };
  if (!studioCurrency) return { access: "granted", ok: false, reason: "currency_unknown" };
  const { range } = parsed;
  const failed = { access: "granted", ok: false, reason: "read_failed" } as const;
  const supabase = supabaseClient ?? (await createClient());
  const sid = studio.id;
  const startUtc = utcInstantFromLocal(range.startLocal, "00:00", studio.timezone).toISOString();
  const endUtc = utcInstantFromLocal(range.endLocalExclusive, "00:00", studio.timezone).toISOString();

  const [inRange, refundRead] = await Promise.all([
    supabase.from("sale_tax_lines").select(LINE_COLS).eq("studio_id", sid).gte("tax_date", range.startLocal).lte("tax_date", range.endLocalInclusive)
      .order("id", { ascending: true }).limit(LINE_CAP),
    supabase.from("payment_refunds").select("id, appointment_id, attempt_id, amount_cents, reversed_tax_cents, confirmed_at, stripe_refund_id").eq("studio_id", sid)
      .eq("status", "succeeded").gt("reversed_tax_cents", 0).gte("confirmed_at", startUtc).lt("confirmed_at", endUtc).order("id", { ascending: true }).limit(LINE_CAP),
  ]);
  if (inRange.error || refundRead.error) return failed;
  const lines = (inRange.data ?? []) as unknown as LineDb[];
  const refunds = (refundRead.data ?? []) as unknown as RefundDb[];
  if (lines.length >= LINE_CAP || refunds.length >= LINE_CAP) return { access: "granted", ok: false, reason: "too_many_rows" };

  if (refunds.length) {
    const firstBills = await readInChunks<SaleDb>([...new Set(refunds.map((r) => r.appointment_id))], (chunk) =>
      supabase.from("visit_bills").select("id, appointment_id").eq("studio_id", sid).is("supersedes_id", null).in("appointment_id", chunk));
    if (!firstBills.ok) return failed;
    const saleIds = [...new Set([...firstBills.rows.map((b) => b.id), ...refunds.flatMap((r) => (r.attempt_id ? [r.attempt_id] : []))])];
    const known = new Set(lines.map((l) => `${l.sale_kind}:${l.sale_id}`));
    const extra = await readInChunks<LineDb>(saleIds, (chunk) => supabase.from("sale_tax_lines").select(LINE_COLS).eq("studio_id", sid).in("sale_id", chunk));
    if (!extra.ok) return failed;
    for (const l of extra.rows) if (!known.has(`${l.sale_kind}:${l.sale_id}`)) lines.push({ ...l, tax_date: l.tax_date });
  }

  const idsOf = (k: SaleKind) => [...new Set(lines.filter((l) => l.sale_kind === k).map((l) => l.sale_id))];
  const [bills, settlements, attempts] = await Promise.all([
    readInChunks<SaleDb>(idsOf("visit_bill"), (c) => supabase.from("visit_bills").select("id, appointment_id").eq("studio_id", sid).in("id", c)),
    readInChunks<SaleDb>(idsOf("settlement"), (c) => supabase.from("appointment_settlements").select("id, appointment_id, superseded_at").eq("studio_id", sid).in("id", c)),
    readInChunks<SaleDb>(idsOf("charge_attempt"), (c) => supabase.from("payment_charge_attempts").select("id, appointment_id, status, stripe_livemode").eq("studio_id", sid).in("id", c)),
  ]);
  if (!bills.ok || !settlements.ok || !attempts.ok) return failed;
  const sale = new Map<string, { appointmentId: string | null; inForce: boolean }>();
  for (const b of bills.rows) sale.set(`visit_bill:${b.id}`, { appointmentId: b.appointment_id, inForce: true });
  for (const s of settlements.rows) sale.set(`settlement:${s.id}`, { appointmentId: s.appointment_id, inForce: s.superseded_at === null });
  for (const a of attempts.rows) sale.set(`charge_attempt:${a.id}`, { appointmentId: a.appointment_id, inForce: a.status === "succeeded" && a.stripe_livemode === true });

  const inputLines: Array<SalesTaxInput["lines"][number]> = [];
  for (const l of lines) {
    const s = sale.get(`${l.sale_kind}:${l.sale_id}`);
    if (!s || !s.appointmentId) return failed;
    inputLines.push({ saleKind: l.sale_kind, saleId: l.sale_id, appointmentId: s.appointmentId, inForce: s.inForce, label: l.label, rateMilliPct: l.rate_milli_pct,
      taxDate: l.tax_date, taxableCents: l.taxable_cents, taxCents: l.tax_cents, reference: l.sale_id });
  }
  const inputRefunds: Array<SalesTaxInput["refunds"][number]> = [];
  for (const r of refunds) {
    if (!r.confirmed_at) return failed;
    inputRefunds.push({ appointmentId: r.appointment_id, attemptId: r.attempt_id, localDate: localDateString(new Date(r.confirmed_at), studio.timezone),
      amountCents: r.amount_cents, reversedTaxCents: r.reversed_tax_cents, reference: r.stripe_refund_id ?? r.id });
  }

  const apptIds = [...new Set([...inputLines.filter((l) => l.inForce).map((l) => l.appointmentId), ...inputRefunds.map((r) => r.appointmentId)])];
  const appts = await readInChunks<{ id: string; client_id: string | null; service_id: string | null }>(apptIds, (c) =>
    supabase.from("appointments").select("id, client_id, service_id").eq("studio_id", sid).in("id", c));
  if (!appts.ok) return failed;
  const clientIds = [...new Set(appts.rows.flatMap((a) => (a.client_id ? [a.client_id] : [])))];
  const serviceIds = [...new Set(appts.rows.flatMap((a) => (a.service_id ? [a.service_id] : [])))];
  const [clients, services] = await Promise.all([
    readInChunks<{ id: string; name: string | null; preferred_name: string | null }>(clientIds, (c) => supabase.from("clients").select("id, name, preferred_name").eq("studio_id", sid).in("id", c)),
    readInChunks<{ id: string; name: string }>(serviceIds, (c) => supabase.from("services").select("id, name").eq("studio_id", sid).in("id", c)),
  ]);
  if (!clients.ok || !services.ok) return failed;
  const clientName = new Map(clients.rows.map((c) => [c.id, clientDisplayName({ name: c.name ?? "", preferred_name: c.preferred_name })]));
  const serviceName = new Map(services.rows.map((s) => [s.id, s.name]));
  const visits = new Map(appts.rows.map((a) => [a.id, {
    clientName: (a.client_id && clientName.get(a.client_id)) || "Client",
    serviceName: a.service_id ? serviceName.get(a.service_id) ?? null : null,
  }]));

  const rows = salesTaxRows({ lines: inputLines, refunds: inputRefunds, visits, range });
  return { access: "granted", ok: true, range, currency: studioCurrency, rows };
}

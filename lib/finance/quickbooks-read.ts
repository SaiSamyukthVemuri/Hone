import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { buildStatement } from "./statement";
import { readAppointmentsKeyset, readAppointmentsWithMoneyBetween, readMoneyForAppointments, readVisitNames } from "./statement-money-read";
import { parseQuickbooksRange, quickbooksRows, type QuickbooksDateBasis, type QuickbooksRange, type QuickbooksRow, type QuickbooksVisit } from "./quickbooks-export";

export type QuickbooksExport =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "bad_request" | "currency_unknown" | "read_failed" | "too_many_appointments" }
  | { access: "granted"; ok: true; range: QuickbooksRange; currency: string; rows: QuickbooksRow[] };

export async function loadQuickbooksExport(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  studioCurrency: string | null,
  from: string | string[] | undefined,
  to: string | string[] | undefined,
  supabaseClient: SupabaseClient | undefined = undefined,
  opts: { dateBasis?: QuickbooksDateBasis } = {},
): Promise<QuickbooksExport> {
  if (practitioner.role !== "owner") return { access: "refused" };
  const parsed = parseQuickbooksRange(from, to);
  if (!parsed.ok) return { access: "granted", ok: false, reason: "bad_request" };
  if (!studioCurrency) return { access: "granted", ok: false, reason: "currency_unknown" };
  const { range } = parsed;
  const failed = { access: "granted", ok: false, reason: "read_failed" } as const;

  const supabase = supabaseClient ?? (await createClient());
  const startUtc = utcInstantFromLocal(range.startLocal, "00:00", studio.timezone).toISOString();
  const endUtc = utcInstantFromLocal(range.endLocalExclusive, "00:00", studio.timezone).toISOString();

  const byTransaction = opts.dateBasis === "transaction";
  const appts = byTransaction ? await readAppointmentsWithMoneyBetween(supabase, studio.id, { startUtc, endUtc }) : await readAppointmentsKeyset(supabase, studio.id, { startUtc, endUtc });
  if (!appts.ok) return appts.reason === "too_many_appointments" ? { access: "granted", ok: false, reason: "too_many_appointments" } : failed;
  if (appts.rows.length === 0) return { access: "granted", ok: true, range, currency: studioCurrency, rows: [] };

  const money = await readMoneyForAppointments(supabase, studio.id, appts.rows.map((a) => a.id), { references: true, timestamps: byTransaction });
  if (!money.ok) return failed;
  const statement = buildStatement({
    studioCurrency,
    appointments: appts.rows.map((a) => ({ id: a.id, practitionerId: a.practitionerId, startsAt: a.startsAt })),
    cardRows: money.cardRows,
    settlementRows: money.settlementRows,
    legacyFeeRows: money.legacyFeeRows,
  });

  const withMoney = new Set(statement.visits.map((v) => v.appointmentId));
  const visitAppts = appts.rows.filter((a) => withMoney.has(a.id));
  const clientIds = [...new Set(visitAppts.map((a) => a.clientId))];
  const clients = clientIds.length
    ? await readInChunks<{ id: string; name: string | null; preferred_name: string | null }>(clientIds, (chunk) =>
        supabase.from("clients").select("id, name, preferred_name").eq("studio_id", studio.id).in("id", chunk),
      )
    : { ok: true as const, rows: [] };
  if (!clients.ok) return failed;
  const clientName = new Map(clients.rows.map((c) => [c.id, clientDisplayName({ name: c.name ?? "", preferred_name: c.preferred_name })]));
  const { serviceNames } = await readVisitNames(supabase, studio.id, visitAppts);

  const visits = new Map<string, QuickbooksVisit>();
  for (const a of visitAppts) {
    visits.set(a.id, {
      localDate: localDateString(new Date(a.startsAt), studio.timezone),
      clientName: clientName.get(a.clientId) || "Client",
      serviceName: a.serviceId ? serviceNames.get(a.serviceId) ?? null : null,
    });
  }
  const rows = byTransaction ? quickbooksRows(statement, visits, { dateBasis: "transaction", timezone: studio.timezone, range }) : quickbooksRows(statement, visits);
  return { access: "granted", ok: true, range, currency: studioCurrency, rows };
}

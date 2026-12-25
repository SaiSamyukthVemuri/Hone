import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { clientParts } from "@/lib/insurance/client-part";
import { clientDisplayName } from "@/lib/clients/identity";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { assembleClientInputs } from "./statement-document-assemble";
import { readAppointmentsKeyset, readMoneyForAppointments, readVisitNames } from "./statement-money-read";
import { classifyVisit, type ClientShare, type DocumentVisitInput, type FeeItemInput } from "./statement-document";

export { MAX_PAGES } from "./statement-money-read";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ClientStatementRead =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "read_failed" | "too_many_appointments" | "currency_unknown" | "invalid_client" | "client_not_found" }
  | {
      access: "granted";
      ok: true;
      client: { id: string; name: string };
      timezone: string;
      studioCurrency: string;
      visits: DocumentVisitInput[];
      feeItems: FeeItemInput[];
      offDocumentWithMoney: number;
    };

export async function loadClientStatementRead(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  studioCurrency: string | null,
  clientId: string,
  now: Date,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<ClientStatementRead> {
  if (practitioner.role !== "owner") return { access: "refused" };
  if (!studioCurrency) return { access: "granted", ok: false, reason: "currency_unknown" };
  if (typeof clientId !== "string" || !UUID.test(clientId)) return { access: "granted", ok: false, reason: "invalid_client" };

  const supabase = supabaseClient ?? (await createClient());
  const failed = { access: "granted", ok: false, reason: "read_failed" } as const;

  const { data: clientRow, error: clientError } = await supabase
    .from("clients")
    .select("id, name, preferred_name")
    .eq("id", clientId)
    .eq("studio_id", studio.id)
    .maybeSingle();
  if (clientError) return failed;
  if (!clientRow) return { access: "granted", ok: false, reason: "client_not_found" };
  const clientName = clientDisplayName({ name: (clientRow as { name: string | null }).name ?? "", preferred_name: (clientRow as { preferred_name: string | null }).preferred_name });

  const apptRead = await readAppointmentsKeyset(supabase, studio.id, { clientId });
  if (!apptRead.ok) return apptRead.reason === "too_many_appointments" ? { access: "granted", ok: false, reason: "too_many_appointments" } : failed;
  const appts = apptRead.rows;
  if (appts.length === 0) return { access: "granted", ok: true, client: { id: clientId, name: clientName }, timezone: studio.timezone, studioCurrency, visits: [], feeItems: [], offDocumentWithMoney: 0 };

  const money = await readMoneyForAppointments(supabase, studio.id, appts.map((a) => a.id));
  if (!money.ok) return failed;
  const { serviceNames, practitionerNames } = await readVisitNames(supabase, studio.id, appts);

  const assembled = assembleClientInputs({
    studioCurrency,
    timezone: studio.timezone,
    nowIso: now.toISOString(),
    appointments: appts,
    cardRows: money.cardRows,
    settlementRows: money.settlementRows,
    legacyFeeRows: money.legacyFeeRows,
    serviceNames,
    practitionerNames,
  });

  const unpaid = assembled.visits.filter((v) => classifyVisit(v).state === "confirmed_unpaid").map((v) => v.appointmentId);
  const parts = await clientParts(supabase, studio.id, unpaid);
  const asked = new Set(unpaid);
  const visits = assembled.visits.map((v): DocumentVisitInput => {
    const part: ClientShare | undefined = !asked.has(v.appointmentId) ? undefined : parts ? parts.get(v.appointmentId) : "unreadable";
    return part === undefined ? v : { ...v, clientPart: part };
  });

  return {
    access: "granted",
    ok: true,
    client: { id: clientId, name: clientName },
    timezone: studio.timezone,
    studioCurrency,
    visits,
    feeItems: assembled.feeItems,
    offDocumentWithMoney: assembled.offDocumentWithMoney,
  };
}

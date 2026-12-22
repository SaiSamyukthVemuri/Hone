import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { isUsSmsNumber, normalizePhoneForSms } from "@/lib/sms/phone";
import type { SimulatorVisit } from "./TextSimulator";

const MAX_VISITS = 20;

export async function readSimulatorVisits(session: SupabaseClient, studio: { id: string; timezone: string }): Promise<SimulatorVisit[]> {
  if (!onSyntheticKappa()) return [];
  const visits = await session
    .from("appointments")
    .select("id, starts_at, client_id")
    .eq("studio_id", studio.id)
    .eq("status", "confirmed")
    .gt("starts_at", new Date().toISOString())
    .not("client_id", "is", null)
    .order("starts_at", { ascending: true })
    .limit(MAX_VISITS);
  if (visits.error || !visits.data?.length) return [];
  const clients = await session
    .from("clients")
    .select("id, name, phone")
    .eq("studio_id", studio.id)
    .not("phone", "is", null)
    .in("id", [...new Set(visits.data.map((v) => v.client_id))]);
  if (clients.error) return [];
  const names = new Map(clients.data.map((c) => [c.id, isUsSmsNumber(normalizePhoneForSms(c.phone) ?? "") ? `${c.name} (US phone)` : c.name]));
  const when = new Intl.DateTimeFormat("en-US", { timeZone: studio.timezone, dateStyle: "medium", timeStyle: "short" });
  return visits.data.flatMap((v) => (names.has(v.client_id) ? [{ id: v.id, label: `${names.get(v.client_id)}, ${when.format(new Date(v.starts_at))}` }] : []));
}

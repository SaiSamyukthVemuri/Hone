"use server";

import { clientDisplayName } from "@/lib/clients/identity";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

const PAGE_SIZE = 50;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Status = "needed" | "current" | "renewed" | "unavailable";
type RenewalRow = { client_id: string; status: Status; has_email: boolean };
export type RenewalPage = {
  clients: { id: string; displayName: string; status: Status; hasEmail: boolean }[];
  next: string | null;
};

function isRenewalRow(value: unknown): value is RenewalRow {
  if (typeof value !== "object" || !value) return false;
  const row = value as Partial<RenewalRow>;
  return typeof row.client_id === "string" && UUID.test(row.client_id) && typeof row.has_email === "boolean" &&
    (row.status === "needed" || row.status === "current" || row.status === "renewed" || row.status === "unavailable");
}

export async function readOwnerSmsRenewals(expectedStudioId: string, after: string | null): Promise<RenewalPage | null> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (!practitioner.active || practitioner.role !== "owner" || !practitioner.user_id || studio.id !== expectedStudioId) return null;
  if (after !== null && (typeof after !== "string" || !UUID.test(after))) return null;

  try {
    const db = await createClient();
    const { data, error } = await db.rpc("owner_sms_renewals", {
      p_studio_id: studio.id, p_after: after, p_limit: PAGE_SIZE + 1,
    });
    if (error || !Array.isArray(data) || data.length > PAGE_SIZE + 1 || !data.every(isRenewalRow)) return null;
    const rows: RenewalRow[] = data;
    let previous = after;
    for (const row of rows) {
      if (previous && row.client_id <= previous) return null;
      previous = row.client_id;
    }
    const page = rows.slice(0, PAGE_SIZE);
    if (!page.length) return { clients: [], next: null };
    const ids = page.map((row) => row.client_id);
    const names = await db.from("clients").select("id,name,preferred_name")
      .eq("studio_id", studio.id).is("archived_at", null).in("id", ids);
    if (names.error || !Array.isArray(names.data) || names.data.length !== page.length) return null;
    const byId = new Map(names.data.map((client) => [client.id, clientDisplayName(client)]));
    const clients: RenewalPage["clients"] = [];
    for (const row of page) {
      const displayName = byId.get(row.client_id);
      if (!displayName) return null;
      clients.push({ id: row.client_id, displayName, status: row.status, hasEmail: row.has_email });
    }
    return { clients, next: rows.length > PAGE_SIZE ? ids[PAGE_SIZE - 1] : null };
  } catch {
    return null;
  }
}

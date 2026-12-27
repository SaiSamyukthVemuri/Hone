import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import type { createClient } from "@/lib/supabase/server";
import {
  selectCurrentIntakeByClient,
  type TodayIntakeRow,
} from "@/lib/dashboard/today-intake";

export type IntakeAwaitingReview = {
  clientId: string;
  clientName: string;
  submittedAt: string;
};

export function selectClientsAwaitingIntakeReview(
  rows: ReadonlyArray<TodayIntakeRow>,
): Array<{ clientId: string; submittedAt: string }> {
  const current = selectCurrentIntakeByClient(rows);
  const newestAt = new Map<string, string>();
  for (const row of rows) {
    const at = newestAt.get(row.client_id);
    if (at === undefined || row.created_at > at) {
      newestAt.set(row.client_id, row.created_at);
    }
  }
  const out: Array<{ clientId: string; submittedAt: string }> = [];
  for (const [clientId, status] of current) {
    if (status !== "submitted") continue;
    out.push({ clientId, submittedAt: newestAt.get(clientId) ?? "" });
  }
  return out.sort((a, b) =>
    a.submittedAt === b.submittedAt
      ? a.clientId < b.clientId
        ? -1
        : 1
      : a.submittedAt < b.submittedAt
        ? 1
        : -1,
  );
}

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;
const CLIENT_CHUNK = 100;

type Supabase = Awaited<ReturnType<typeof createClient>>;

const REFUSAL = "Failed to count intakes awaiting review";

export async function getIntakesAwaitingReview(
  supabase: Supabase,
  studioId: string,
): Promise<IntakeAwaitingReview[]> {
  type Name = { id: string; name: string; preferred_name?: string | null };
  const nameById = new Map<string, string>();
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error(REFUSAL);
    const { data, error } = await readWithPreferredName((withPreferred) =>
      supabase
        .from("client_intake_forms")
        .select(`client_id, client:clients(id, ${preferredNameColumn(withPreferred)}name)`)
        .eq("studio_id", studioId)
        .eq("client.studio_id", studioId)
        .eq("status", "submitted")
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1),
    );
    if (error) throw new Error(REFUSAL);
    const batch = (data ?? []) as unknown as Array<{ client_id: string; client: Name | Name[] | null }>;
    for (const r of batch) {
      const client = Array.isArray(r.client) ? r.client[0] : r.client;
      if (client && client.id !== r.client_id) throw new Error(REFUSAL);
      nameById.set(r.client_id, client ? clientDisplayName(client) : "Client");
    }
    if (batch.length < PAGE_SIZE) break;
  }
  if (nameById.size === 0) return [];

  const rows: TodayIntakeRow[] = [];
  const ids = [...nameById.keys()];
  for (let i = 0; i < ids.length; i += CLIENT_CHUNK) {
    const chunk = ids.slice(i, i + CLIENT_CHUNK);
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new Error(REFUSAL);
      const { data, error } = await supabase
        .from("client_intake_forms")
        .select("client_id, status, created_at")
        .eq("studio_id", studioId)
        .in("client_id", chunk)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw new Error(REFUSAL);
      const batch = (data ?? []) as TodayIntakeRow[];
      rows.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }
  }

  const awaiting = selectClientsAwaitingIntakeReview(rows);
  if (awaiting.length === 0) return [];

  return awaiting.map((a) => ({
    clientId: a.clientId,
    clientName: nameById.get(a.clientId) ?? "Client",
    submittedAt: a.submittedAt,
  }));
}

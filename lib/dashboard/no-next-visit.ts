import "server-only";

import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { fetchAllRows } from "@/lib/export/paginate";
import { timed } from "@/lib/observability/perf-timing";
import { createClient } from "@/lib/supabase/server";

export const NO_NEXT_BOOKING_HREF = "/dashboard/no-next-visit";
export const NO_NEXT_BOOKING_PAGE_SIZE = 25;

export type ClientWithoutBooking = { clientId: string; name: string; lastVisit: string };

type Row = {
  id: string;
  name: string | null;
  preferred_name?: string | null;
  seen: Array<{ starts_at: string }>;
  ahead: Array<{ id: string }>;
};

export async function loadClientsWithNoNextBooking(
  viewer: { readonly role: string },
  studioId: string,
  nowIso: string,
  practitionerId: string | null = null,
): Promise<ClientWithoutBooking[] | null> {
  // Security: which clients have nothing booked is read for owners only.
  if (viewer.role !== "owner") return null;
  const supabase = await createClient();
  const { data, error } = await timed("dashboard.tiles-no-next", () =>
    readWithPreferredName((withPreferred) =>
      fetchAllRows<Row>((from, to) => {
        const base = supabase
          .from("clients")
          .select(
            `id, name, ${preferredNameColumn(withPreferred)}seen:appointments!appointments_client_same_studio_fk(starts_at), ahead:appointments!appointments_client_same_studio_fk(id)`,
          )
          .eq("studio_id", studioId)
          .is("archived_at", null)
          .is("paused_at", null)
          .eq("seen.status", "completed")
          .lte("seen.starts_at", nowIso)
          .eq("ahead.status", "confirmed")
          .gt("ahead.starts_at", nowIso);
        return (practitionerId ? base.eq("seen.practitioner_id", practitionerId) : base)
          .order("starts_at", { referencedTable: "seen", ascending: false })
          .limit(1, { referencedTable: "seen" })
          .limit(1, { referencedTable: "ahead" })
          .order("id", { ascending: true })
          .range(from, to)
          .returns<Row[]>();
      }),
    ),
  );
  if (error || !data) throw new Error("Failed to load clients with no next booking");
  return data
    .filter((c) => c.seen.length > 0 && c.ahead.length === 0)
    .map((c) => ({ clientId: c.id, name: clientDisplayName(c), lastVisit: c.seen[0]!.starts_at }))
    .sort((a, b) => Date.parse(b.lastVisit) - Date.parse(a.lastVisit) || (a.clientId < b.clientId ? -1 : 1));
}

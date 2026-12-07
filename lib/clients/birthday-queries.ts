import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { createClient } from "@/lib/supabase/server";

export type ClientBirthdayRow = {
  id: string;
  name: string;
  month: number;
  day: number;
};

export async function getClientBirthdaysForMonth(
  studioId: string,
  monthInStudioTz: number,
): Promise<ClientBirthdayRow[]> {
  const supabase = await createClient();
  const { data, error } = await readWithPreferredName((withPreferred) =>
    supabase
      .from("clients")
      .select(`id, name, ${preferredNameColumn(withPreferred)}date_of_birth`)
      .eq("studio_id", studioId)
      .is("archived_at", null)
      .not("date_of_birth", "is", null),
  );
  if (error) {
    throw new Error("Failed to load birthdays");
  }

  const out: ClientBirthdayRow[] = [];
  for (const r of (data ?? []) as unknown as {
    id: string;
    name: string;
    preferred_name?: string | null;
    date_of_birth: string;
  }[]) {
    const parts = r.date_of_birth.split("-");
    if (parts.length !== 3) continue;
    const month = parseInt(parts[1], 10);
    const day = parseInt(parts[2], 10);
    if (!Number.isFinite(month) || !Number.isFinite(day)) continue;
    if (month !== monthInStudioTz) continue;
    out.push({ id: r.id, name: clientDisplayName(r), month, day });
  }
  out.sort(
    (a, b) =>
      a.day - b.day ||
      a.name.localeCompare(b.name) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return out;
}

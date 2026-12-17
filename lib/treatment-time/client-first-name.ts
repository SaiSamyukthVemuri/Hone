import type { ClientIdentityFields } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";

type ReadClient = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => PromiseLike<{
            data: { name?: string | null; preferred_name?: string | null } | null;
            error: { code?: string | null; message?: string | null } | null;
          }>;
        };
      };
    };
  };
};

export async function loadTreatmentTimeNameFields(
  admin: unknown,
  studioId: string,
  clientId: string,
  storedName: string,
): Promise<ClientIdentityFields> {
  try {
    const { data, error } = await readWithPreferredName((includePreferred) =>
      (admin as ReadClient)
        .from("clients")
        .select(`${preferredNameColumn(includePreferred)}name`)
        .eq("id", clientId)
        .eq("studio_id", studioId)
        .maybeSingle(),
    );
    if (error || !data) return { name: storedName };
    return { name: storedName, preferred_name: data.preferred_name ?? null };
  } catch {
    return { name: storedName };
  }
}

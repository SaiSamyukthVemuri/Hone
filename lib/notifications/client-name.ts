import { clientDisplayName, type ClientIdentityFields } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";

export const GENERIC_CLIENT_LABEL = "A client";

export function notificationClientName(fields: ClientIdentityFields | null | undefined): string {
  return fields ? clientDisplayName(fields) || GENERIC_CLIENT_LABEL : GENERIC_CLIENT_LABEL;
}

type NameRead = {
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

export async function readClientNameFields(
  admin: unknown,
  studioId: string,
  clientId: string,
): Promise<{ fields: ClientIdentityFields | null; failure: { code: string | null } | null }> {
  const { data, error } = await readWithPreferredName((includePreferred) =>
    (admin as NameRead)
      .from("clients")
      .select(`${preferredNameColumn(includePreferred)}name`)
      .eq("id", clientId)
      .eq("studio_id", studioId)
      .maybeSingle(),
  );
  return {
    fields: data ? { name: data.name ?? null, preferred_name: data.preferred_name ?? null } : null,
    failure: error ? { code: error.code ?? null } : null,
  };
}

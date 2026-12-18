import { clientLegalName, type ClientIdentityFields } from "@/lib/clients/identity";
import { isMissingRelationError } from "@/lib/supabase/missing-relation";

export const LEGAL_IDENTITY_COLUMNS =
  "client_id, legal_given_name, legal_middle_name, legal_family_name";

export type LegalIdentityRow = Pick<
  ClientIdentityFields,
  "legal_given_name" | "legal_middle_name" | "legal_family_name"
> & { client_id: string };

type ReadResult<T> = { ok: true; value: T } | { ok: false };

type SupabaseLike = { from: (table: string) => unknown };
type Table = { select: (columns: string) => Builder };

type Builder = {
  eq: (column: string, value: string) => Builder;
  in: (column: string, values: string[]) => Builder;
  gt: (column: string, value: string) => Builder;
  order: (column: string, opts: { ascending: boolean }) => Builder;
  range: (from: number, to: number) => Builder;
  maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }>;
  then: PromiseLike<{ data: unknown; error: unknown }>["then"];
};

const PAGE = 1000;

export async function readLegalIdentity(
  supabase: SupabaseLike,
  clientId: string,
): Promise<ReadResult<LegalIdentityRow | null>> {
  const q = (supabase.from("client_legal_identities") as Table).select(LEGAL_IDENTITY_COLUMNS);
  const { data, error } = await q.eq("client_id", clientId).maybeSingle();
  if (error) return { ok: false };
  return { ok: true, value: (data as LegalIdentityRow | null) ?? null };
}

export async function readLegalNamesForStudio(
  supabase: SupabaseLike,
  studioId: string,
): Promise<ReadResult<Map<string, string>>> {
  const names = new Map<string, string>();
  let afterId: string | null = null;
  for (;;) {
    let q = (supabase.from("client_legal_identities") as Table).select(LEGAL_IDENTITY_COLUMNS).eq("studio_id", studioId);
    if (afterId !== null) q = q.gt("client_id", afterId);
    const { data, error } = (await q.order("client_id", { ascending: true }).range(0, PAGE - 1)) as {
      data: LegalIdentityRow[] | null;
      error: unknown;
    };
    if (error) return { ok: false };
    const rows = data ?? [];
    if (rows.length === 0) return { ok: true, value: names };
    for (const row of rows) {
      const legal = clientLegalName(row);
      if (legal) names.set(row.client_id, legal);
    }
    afterId = rows[rows.length - 1].client_id;
  }
}

export async function readLegalNamesForClients(
  supabase: SupabaseLike,
  clientIds: readonly string[],
): Promise<ReadResult<Map<string, string>>> {
  const names = new Map<string, string>();
  const unique = [...new Set(clientIds)];
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200);
    const q = (supabase.from("client_legal_identities") as Table).select(LEGAL_IDENTITY_COLUMNS);
    const { data, error } = (await q.in("client_id", chunk)) as { data: LegalIdentityRow[] | null; error: unknown };
    if (isMissingRelationError(error, "client_legal_identities")) return { ok: true, value: new Map() };
    if (error) return { ok: false };
    for (const row of data ?? []) {
      const legal = clientLegalName(row);
      if (legal) names.set(row.client_id, legal);
    }
  }
  return { ok: true, value: names };
}

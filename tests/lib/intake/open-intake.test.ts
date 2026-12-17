import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { openIntake } from "@/lib/intake/open-intake";

function fakeTable() {
  const rows: { id: string; studio_id: string; client_id: string; status: string; deleted_at: null }[] = [];
  let n = 0;
  const client = {
    from: () => ({
      insert: (row: { studio_id: string; client_id: string }) => ({
        select: () => ({
          single: async () => {
            await Promise.resolve();
            if (rows.some((r) => r.studio_id === row.studio_id && r.client_id === row.client_id && r.status === "in_progress")) {
              return { data: null, error: { code: "23505" } };
            }
            const created = { id: `intake-${++n}`, studio_id: row.studio_id, client_id: row.client_id, status: "in_progress", deleted_at: null };
            rows.push(created);
            return { data: { id: created.id }, error: null };
          },
        }),
      }),
      select: () => {
        const filters: Record<string, unknown> = {};
        const q = {
          eq: (k: string, v: unknown) => ((filters[k] = v), q),
          is: (k: string, v: unknown) => ((filters[k] = v), q),
          maybeSingle: async () => {
            const hit = rows.filter((r) => Object.entries(filters).every(([k, v]) => (r as Record<string, unknown>)[k] === v));
            return { data: hit[0] ? { id: hit[0].id } : null, error: null };
          },
        };
        return q;
      },
    }),
  };
  return { client: client as unknown as SupabaseClient, rows };
}

describe("openIntake", () => {
  it("gives every simultaneous caller the same intake, and only one row exists", async () => {
    const { client, rows } = fakeTable();
    const row = { studio_id: "s1", client_id: "c1" };
    const results = await Promise.all([openIntake(client, row), openIntake(client, row), openIntake(client, row)]);
    expect(rows).toHaveLength(1);
    expect(results.map((r) => r?.id)).toEqual(["intake-1", "intake-1", "intake-1"]);
    expect(results.filter((r) => r?.reused)).toHaveLength(2);
  });

  it("returns null for any other insert failure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = { from: () => ({ insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { code: "42501" } }) }) }) }) } as unknown as SupabaseClient;
    expect(await openIntake(client, { studio_id: "s1", client_id: "c1" })).toBeNull();
    error.mockRestore();
  });
});

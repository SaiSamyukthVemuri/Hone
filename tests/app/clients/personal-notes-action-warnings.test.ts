import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const writes = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const filters: Record<string, unknown> = {};
      let updating = false;
      const chain = {
        select: () => chain,
        eq: (k: string, v: unknown) => { filters[k] = v; return chain; },
        maybeSingle: async () => {
          if (table === "clients") return { data: { id: "client-synthetic" }, error: null };
          if (updating) {
            expect(filters).toEqual({ client_id: "client-synthetic", studio_id: "studio-synthetic", updated_at: expect.any(String) });
            if (filters.updated_at !== "prior") return { data: null, error: null };
          }
          return { data: { updated_at: "saved" }, error: null };
        },
        insert: (row: Record<string, unknown>) => { writes.push(row); return chain; },
        update: (row: Record<string, unknown>) => { updating = true; writes.push(row); return chain; },
      };
      return chain;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "practitioner-synthetic", role: "practitioner" },
    studio: { id: "studio-synthetic" },
  }),
}));
const { updateClientPersonalNotesAction } = await import("@/app/(app)/clients/[id]/personal-notes-actions");
const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};
beforeEach(() => {
  writes.length = 0;
});
describe("saving personal notes never clears private warnings it was not sent", () => {
  it("no private_warnings field: the warnings column is left out of the write", async () => {
    expect(await updateClientPersonalNotesAction(form({ client_id: "client-synthetic", personal_notes: "synthetic" }))).toEqual({ ok: true, revision: "saved" });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ personal_notes: "synthetic" });
    expect(writes[0]).not.toHaveProperty("private_warnings");
  });
  it("a sent field is written as sent, including an intentional empty value", async () => {
    await updateClientPersonalNotesAction(form({ client_id: "client-synthetic", personal_notes: "", private_warnings: "SYNTHETIC-WARNING" }));
    await updateClientPersonalNotesAction(form({ client_id: "client-synthetic", personal_notes: "", private_warnings: "" }));
    expect(writes.map((u) => u.private_warnings)).toEqual(["SYNTHETIC-WARNING", ""]);
  });
});

it("conditions a change on the original revision without sending hidden warnings", async () => {
  const change = (notes_revision: string) => updateClientPersonalNotesAction(form({client_id:"client-synthetic", personal_notes:"new", notes_revision}));
  expect(await change("prior")).toEqual({ok:true, revision:"saved"});
  expect(writes[0]).not.toHaveProperty("private_warnings");
  expect(await change("stale")).toMatchObject({ok:false, error:expect.stringContaining("changed")});
});

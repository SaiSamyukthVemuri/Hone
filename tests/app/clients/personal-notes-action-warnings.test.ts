import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const upserts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: { id: "client-synthetic" }, error: null }),
        upsert: async (row: Record<string, unknown>) => {
          if (table === "client_personal_notes") upserts.push(row);
          return { error: null };
        },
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
  upserts.length = 0;
});
describe("saving personal notes never clears private warnings it was not sent", () => {
  it("no private_warnings field: the warnings column is left out of the write", async () => {
    expect(await updateClientPersonalNotesAction(form({ client_id: "client-synthetic", personal_notes: "synthetic" }))).toEqual({ ok: true });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ personal_notes: "synthetic" });
    expect(upserts[0]).not.toHaveProperty("private_warnings");
  });
  it("a sent field is written as sent, including an intentional empty value", async () => {
    await updateClientPersonalNotesAction(form({ client_id: "client-synthetic", personal_notes: "", private_warnings: "SYNTHETIC-WARNING" }));
    await updateClientPersonalNotesAction(form({ client_id: "client-synthetic", personal_notes: "", private_warnings: "" }));
    expect(upserts.map((u) => u.private_warnings)).toEqual(["SYNTHETIC-WARNING", ""]);
  });
});

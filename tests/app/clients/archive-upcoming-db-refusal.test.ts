import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  updateError: null as { code: string; message: string } | null,
  auditCalls: 0,
}));

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "actor-A", role: "owner", active: true },
    studio: { id: "studio-A", timezone: "America/Toronto" },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit/governed-writes", () => ({
  recordClientArchiveAudit: async () => {
    state.auditCalls++;
    return { error: null };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      select: () => {
        const chain = {
          eq: () => chain, in: () => chain, gt: () => chain, order: () => chain,
          limit: async () => ({ data: [], error: null }),
          maybeSingle: async () => ({ data: { id: "client-A" }, error: null }),
        };
        return chain;
      },
      update: () => {
        const chain = { eq: () => chain, is: () => chain, then: (r: (v: unknown) => unknown) => Promise.resolve({ error: state.updateError }).then(r) };
        return chain;
      },
    }),
  }),
}));

async function archive() {
  const { archiveClientAction } = await import("@/app/(app)/clients/[id]/actions");
  const form = new FormData();
  form.set("client_id", "client-A");
  return archiveClientAction(form);
}

describe("0532: a booking that lands between the check and the archive", () => {
  beforeEach(() => {
    state.updateError = null;
    state.auditCalls = 0;
  });

  it("sends the owner back to the appointment list when the database refuses the archive", async () => {
    state.updateError = { code: "P7A01", message: "Resolve upcoming appointments before archiving the client" };
    await expect(archive()).rejects.toMatchObject({
      message: "NEXT_REDIRECT",
      digest: expect.stringContaining(";/clients/client-A/edit?archive=blocked;"),
    });
    expect(state.auditCalls).toBe(0);
  });

  it("still fails loudly for any other database error", async () => {
    state.updateError = { code: "42501", message: "permission denied" };
    await expect(archive()).rejects.toThrow(/Failed to archive client/);
    expect(state.auditCalls).toBe(0);
  });
});

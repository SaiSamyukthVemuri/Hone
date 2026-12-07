import { beforeEach, describe, expect, it, vi } from "vitest";

const writes: Array<{ values: Record<string, unknown>; id: unknown }> = [];

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "studio-b" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      update: (values: Record<string, unknown>) => ({
        eq: async (_col: string, id: unknown) => {
          writes.push({ values, id });
          return { error: null };
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/booking/client-self-service-form", () => ({ parseClientSelfServiceForm: vi.fn() }));

import { updateStudioAction } from "@/app/(app)/settings/studio/actions";

function save(renderedStudioId: string): Promise<{ ok: boolean; error?: string }> {
  const fd = new FormData();
  fd.set("name", "Studio A");
  fd.set("legal_entity_name", "Studio A Ltd");
  fd.set("rendered_studio_id", renderedStudioId);
  return updateStudioAction(fd) as Promise<{ ok: boolean; error?: string }>;
}

beforeEach(() => {
  writes.length = 0;
});

describe("studio details saved from a tab opened for another studio", () => {
  it("is refused and writes nothing when the owner has since switched to a different studio", async () => {
    const result = await save("studio-a");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/reload/i);
    expect(writes).toHaveLength(0);
  });

  it("CONTROL: the same save from a tab opened for the current studio is written to that studio", async () => {
    const result = await save("studio-b");
    expect(result).toEqual({ ok: true });
    expect(writes).toEqual([{ values: { name: "Studio A", legal_entity_name: "Studio A Ltd" }, id: "studio-b" }]);
  });
});

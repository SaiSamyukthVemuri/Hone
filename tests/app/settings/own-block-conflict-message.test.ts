import { beforeEach, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ role: "practitioner", source: "full_day_blockout" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "me", active: true, role: viewer.role },
    studio: { id: "studio", timezone: "America/Toronto", practitioner_capacity_enabled: true },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => ({ insert: async () => ({ error: { code: "23P01" } }) }) }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ data: [{ source_kind: viewer.source, starts_at: "2030-06-12T16:00:00Z", ends_at: "2030-06-12T17:00:00Z", resource_key: "r" }] }),
  }),
}));
const { createTimedBlockAction } = await import("@/app/(app)/settings/availability/actions");

const add = async () => {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ date: "2030-06-12", start_local: "12:00", end_local: "13:00", category: "other" })) fd.set(k, v);
  const result = await createTimedBlockAction(fd);
  return result.ok ? "" : result.error;
};
beforeEach(() => { viewer.role = "practitioner"; });

it.each(["full_day_blockout", "recurring_break_occurrence", "timed_block"])("%s in the way: a practitioner is not told to change what only the owner can", async (source) => {
  viewer.source = source;
  expect(await add()).toMatch(/^This overlaps .* Choose another time\. If you set this yourself, change it first\. Otherwise, ask the studio owner\.$/);
  viewer.role = "owner";
  expect(await add()).toMatch(/^This overlaps .* Edit or remove .* first\.$/);
});

import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn(async () => ({ data: [{ result: "saved" }], error: null }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ rpc })) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn(async () => ({ studio: { id: "st" } })) }));
const { saveCareProvidedAction } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/care-actions");

// Codex P2 on #2404: a chart can hold more live care actions than one save may add, because actions recorded from
// since-archived shortcuts stay. The loaded set and removals must not share the per-save selection cap.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
function form(seen: string[], add: string[], remove: string[]) {
  const fd = new FormData();
  fd.set("session_id", id(900001));
  fd.set("client_id", id(900002));
  fd.set("request_id", id(900003));
  fd.set("seen", JSON.stringify(seen));
  fd.set("add", JSON.stringify(add));
  fd.set("add_labels", JSON.stringify(add.map(() => "Shown label")));
  fd.set("remove", JSON.stringify(remove));
  return fd;
}

describe("saving care on a chart with many recorded actions", () => {
  it("saves an addition when 60 actions are already recorded", async () => {
    rpc.mockClear();
    const seen = Array.from({ length: 60 }, (_, i) => id(i + 1));
    expect(await saveCareProvidedAction(form(seen, [id(800)], []))).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("saves a removal of one of 60 recorded actions", async () => {
    rpc.mockClear();
    const seen = Array.from({ length: 60 }, (_, i) => id(i + 1));
    expect(await saveCareProvidedAction(form(seen, [], [id(5)]))).toEqual({ ok: true });
  });
  it("still refuses more additions than one save may carry", async () => {
    rpc.mockClear();
    const add = Array.from({ length: 41 }, (_, i) => id(i + 500));
    expect((await saveCareProvidedAction(form([], add, []))).ok).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});

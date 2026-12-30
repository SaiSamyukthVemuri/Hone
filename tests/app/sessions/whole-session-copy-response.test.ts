import { createClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { getWholeSessionCopySourceAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions";

const db = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: db.open }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({
  assertSessionForClient: vi.fn(async () => undefined),
  SessionLineageError: class extends Error {},
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: vi.fn(async () => ({ practitioner: { active: true }, studio: { id: "studio" } })),
}));

const tables = ["session_blocks", "session_block_areas", "electrolysis_entries"] as const;
type Table = (typeof tables)[number];
const copy = () => getWholeSessionCopySourceAction({ clientId: "client", sessionId: "target" });

// One unchanged source fingerprint can describe both the full visit and a response cut short in transit.
function source(options: { clipped?: Table; header?: "unknown" | "omitted"; noPasses?: boolean; changed?: boolean } = {}) {
  const blocks = ["one", "two"].map((id, sort_order) => ({ id, sort_order, mode: "thermo", machine_profile_id: null }));
  const rows = {
    session_blocks: blocks,
    session_block_areas: blocks.map(({ id }) => ({ session_block_id: id, area: "Chin", laterality: "left", display_order: 0 })),
    electrolysis_entries: options.noPasses ? [] : blocks.map(({ id }) => ({ block_id: id, created_at: "2026-01-03T11:00:00Z", mode: "thermo" })),
  };
  const counted: Table[] = [];
  let descriptions = 0;
  db.open.mockResolvedValue(createClient("https://fixture.invalid", "fixture", {
    global: {
      fetch: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === "/rest/v1/rpc/whole_session_copy_source_descriptor") {
          descriptions++;
          return Response.json({
            eligible: true, source_session_id: "source",
            source_fingerprint: options.changed && descriptions > 1 ? "new" : "stable",
          });
        }
        const table = path.split("/").pop() as Table;
        const batch = rows[table];
        if (!batch || init?.method !== "GET") throw new Error("Unexpected request");
        const exact = new Headers(init.headers).get("prefer")?.includes("count=exact");
        if (exact) counted.push(table);
        const clipped = options.clipped === table;
        const data = clipped ? batch.slice(0, 1) : batch;
        const span = data.length ? `0-${data.length - 1}` : "*";
        const total = !exact || (clipped && options.header === "unknown") ? "*" : batch.length;
        return Response.json(data, {
          headers: clipped && options.header === "omitted" ? {} : { "Content-Range": `${span}/${total}` },
        });
      },
    },
  }));
  return { counted, descriptions: () => descriptions };
}

it("copies both complete blocks with their own areas and first passes", async () => {
  const receipt = source();
  const result = await copy();
  expect(receipt.counted.sort()).toEqual([...tables].sort());
  expect(receipt.descriptions()).toBe(2);
  expect(result.ok && result.source.map(b => [b.blockId, b.areas, b.firstEntry?.mode])).toEqual(
    ["one", "two"].map(id => [id, [{ area: "Chin", laterality: "left" }], "thermo"]),
  );
});

it("accepts a confirmed count of zero passes", async () => {
  source({ noPasses: true });
  const result = await copy();
  expect(result.ok && result.source.map(b => b.firstEntry)).toEqual([null, null]);
});

it("keeps the final source fingerprint check even when every count matches", async () => {
  source({ changed: true });
  expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/being updated/i) });
});

it.each(tables)("does not offer a shortened %s response with a known larger count", async clipped => {
  source({ clipped });
  expect(await copy()).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
});

for (const header of ["unknown", "omitted"] as const) {
  it.each(tables)(`does not offer a shortened %s response with an ${header} count`, async clipped => {
    const receipt = source({ clipped, header });
    const result = await copy();
    expect(receipt.counted).toContain(clipped);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/try again/i) });
    expect(receipt.descriptions()).toBe(1);
  });
}

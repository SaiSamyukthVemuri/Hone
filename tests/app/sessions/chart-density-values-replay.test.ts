import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";

const h = vi.hoisted(() => ({ calls: [] as Array<{ fn: string; args: Record<string, unknown> }> }));
const at = "2026-12-22T14:01:00.000Z";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: vi.fn(async () => undefined), SessionLineageError: class extends Error {} }));
const who = { practitioner: { active: true, id: "p1" }, studio: { id: "st1" } };
vi.mock("@/lib/supabase/writing-identity", () => ({ resolveWritingIdentity: vi.fn(async () => ({ ok: true, value: who })) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn(async () => who) }));
vi.mock("@/lib/record-keeping/probe-inventory-validation", () => ({ resolveProbeInventorySelection: vi.fn(async (_c: unknown, _s: unknown, i: { probeInventoryItemId: string | null; manualLotNumber: string | null }) => ({ ok: true, probeLotNumber: i.manualLotNumber ?? (i.probeInventoryItemId ? "BS4-2608C" : null), probeInventoryItemId: i.probeInventoryItemId })) }));
vi.mock("@/lib/machines/studio-devices", () => {
  const v = (id: string) => Math.max(...MACHINE_CATALOGUE.filter((p) => p.profileId === id).map((p) => p.version));
  const u = (deviceId: string, profileId: string) => ({ deviceId, studioId: "st1", profileId, profileVersion: v(profileId), displayName: deviceId, installedOptions: [], retiredAt: null });
  return { listStudioDevices: async () => ({ source: "table", devices: [u("unit-pur", "dectro-apilus:xcell-pur"), u("unit-senior", "dectro-apilus:senior-3g"), u("unit-junior", "dectro-apilus:junior-3g")] }) };
});
vi.mock("@/lib/rollouts/charting-rollout", async (orig) => ({ ...(await orig<object>()), readChartingRollout: async () => "on" }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => { h.calls.push({ fn, args }); return { data: { block_id: "b1", entry_id: "e1", updated_at: at, setup: { submission_id: "sub-1" } }, error: null }; },
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const k of ["select", "order", "limit", "is", "eq", "in", "not"]) chain[k] = () => chain;
      for (const k of ["insert", "update", "upsert", "delete"]) chain[k] = (args: Record<string, unknown>) => { h.calls.push({ fn: table + "." + k, args }); return chain; };
      chain.then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
      const row = table === "session_blocks" ? { id: "b1", updated_at: at, probe_key: null, probe_inventory_item_id: null, probe_lot_number: null } : { id: "s1", updated_at: at };
      chain.single = async () => ({ data: row, error: null });
      chain.maybeSingle = async () => ({ data: row, error: null });
      return chain;
    },
  }),
}));
const B = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions");
const A = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/actions");
type Sent = { n: string; a: unknown[] };
type Side = { sent: Sent[]; err: string | null };
const file = process.env.CHART_REPLAY ?? join(process.cwd(), "tests/app/sessions/fixtures/chart-density-sent.json");
const seen = JSON.parse(readFileSync(file, "utf8").replaceAll('"UUID"', '"key-00000001"')) as Record<string, { before: Side; after: Side }>;
const form = (o: unknown) => { const f = new FormData(); for (const [k, v] of Object.entries(o as Record<string, string>)) f.set(k, v); return f; };
const run: Record<string, (a: unknown[]) => Promise<unknown>> = {
  createTreatmentAreaWithEntryAction: (a) => B.createTreatmentAreaWithEntryAction(a[0] as never),
  updateTreatmentAreaWithEntryAction: (a) => B.updateTreatmentAreaWithEntryAction(a[0] as never),
  addLaserEntryAction: (a) => A.addLaserEntryAction(form({ ...(a[0] as object), submission_id: "synthetic-laser" })),
};
async function stored(sent: Sent[]) {
  h.calls = [];
  const answers: unknown[] = [];
  for (const s of sent) if (run[s.n]) { const r = (await run[s.n]!(s.a)) as { ok: boolean; error?: string }; answers.push(r.ok ? "ok" : r.error); }
  return { answers, calls: h.calls };
}
beforeEach(() => { h.calls = []; });

describe("the same input on the compact chart and on main reaches the database as the same values", () => {
  for (const [name, both] of Object.entries(seen)) {
    it(name, async () => {
      const main = await stored(both.before.sent);
      const compact = await stored(both.after.sent);
      expect(main.calls.length).toBeGreaterThan(0);
      expect(compact).toEqual(main);
      expect(compact.answers.every((a) => a === "ok"), JSON.stringify(compact.answers)).toBe(true);
    });
  }
});

describe("what the MultiPlex readings become", () => {
  it.runIf("mpx/new" in seen)("both durations are stored in seconds, each on its own stage, and no upper limit refuses a flash of 5 s", async () => {
    const { calls } = await stored(seen["mpx/new"]!.after.sent);
    const groups = (calls[0]!.args.p_setup_groups ?? []) as Array<{ readings: Array<Record<string, unknown>> }>;
    const read = groups.flatMap((g) => g.readings.map((r) => [r.stage_key, r.field_key, r.value, r.native_unit]));
    expect(read).toContainEqual(["slow_thermolysis", "slow_thermolysis_duration", "2", "s"]);
    expect(read).toContainEqual(["snap", "snap_duration", "5", "s"]);
  });
});

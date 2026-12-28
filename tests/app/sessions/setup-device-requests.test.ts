import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { createTreatmentAreaWithEntryAction, type InitialSetupInput } from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions";
import { recordSetupSubmissionAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";
import { convertAreaToMultiplexAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions";
import { UNSPECIFIED_DEVICE_ID } from "@/lib/machines/unspecified-machine";
import { XCELL_ROLLOUT_OFF_MESSAGE } from "@/lib/machines/xcell-rollout-guard";

const client = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: client }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: client }));
vi.mock("@/lib/supabase/writing-identity", () => ({ resolveWritingIdentity: async () => ({ ok: true, value: user }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => user }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: async () => {}, SessionLineageError: class extends Error {} }));

const user = { practitioner: { id: "p1", active: true }, studio: { id: "st1" } };
const route = { clientId: "c1", sessionId: "s1" };
const areas = [{ area: "Chin", laterality: "left" }];
const unit = {
  id: "unit", studio_id: "st1", machine_profile_id: "dectro-apilus:xcell-pur", machine_profile_version: 1,
  display_name: "Unit", installed_options: [], retired_at: null, is_unspecified: false,
};
const placeholder = { ...unit, id: "placeholder", is_unspecified: true };
const setup: InitialSetupInput = {
  machineId: unit.id, modeKey: "multiplex", idempotencyKey: "save-key-1",
  groups: [{ groupKey: null, newGroupRef: "n1", channels: [], readings: [
    { stageKey: "snap", fieldKey: "snap_count", value: { kind: "value", value: 2 }, observationSource: "practitioner-entered" },
  ] }],
};
const old = {
  id: "11111111-1111-4111-8111-111111111111", session_id: "s1", deleted_at: null, updated_at: "2026-06-01T10:00:00Z",
  sort_order: 1, primary_area: "Chin", side: "left", machine_profile_id: null, studio_machine_id: null,
};
const create = "create_block_with_initial_setup_and_identity";
const record = "record_setup_submission_with_identity";
const receipt = { submission_id: "sub1", groups: 1, readings: 1, reused: false };

function database({ inventory = [unit, placeholder], failSnapshot = 0, rollout = true }: {
  inventory?: typeof unit[] | null;
  failSnapshot?: number;
  rollout?: boolean;
} = {}) {
  const calls: string[] = [];
  const writes: unknown[] = [];
  const failed = () => Response.json({ code: "42501", message: "read failed" }, { status: 403 });
  let snapshot = 0;
  client.mockReturnValue(createClient("https://machines.example.test", "synthetic-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: async (req, init) => {
      const url = new URL(req instanceof Request ? req.url : String(req));
      const table = url.pathname.split("/").at(-1)!;
      const q = url.searchParams;
      if (table === "studio_machines") {
        if (q.get("studio_id") !== "eq.st1") return failed();
        if (q.get("is_unspecified") === "eq.true") {
          calls.push("placeholder");
          return ++snapshot === failSnapshot ? failed() : Response.json([placeholder]);
        }
        calls.push("inventory");
        return inventory ? Response.json(inventory.filter((r) => r.studio_id === user.studio.id)) : failed();
      }
      calls.push(table);
      switch (table) {
        case "ensure_unspecified_machine": return Response.json(placeholder.id);
        case "platform_rollout_enabled_for": return Response.json(rollout);
        case "session_blocks":
          if (q.get("id") === "eq." + old.id) return Response.json([old]);
          if (q.get("select") === "*") return Response.json({ id: "b1" });
          return Response.json([{ id: "b1", studio_machine_id: unit.id, deleted_at: null }]);
        case "session_block_areas": return Response.json(areas);
        case "electrolysis_entries":
        case "treatment_setup_captures":
        case "treatment_area_create_claims": return Response.json([]);
        case "retire_multiplex_legacy_area": return Response.json("retired");
        case create:
        case record:
          writes.push(JSON.parse(String(init?.body)));
          return Response.json(table === create ? { block_id: "b1", setup: receipt } : receipt);
        default: throw new Error("Unexpected request to " + table);
      }
    } },
  }));
  return { calls, writes };
}

const saves = {
  initial: (machineId: string) => createTreatmentAreaWithEntryAction({ ...route, areas, initialSetup: { ...setup, machineId } }),
  existing: (machineId: string) => recordSetupSubmissionAction({ ...route, blockId: "b1", ...setup, machineId }),
};

describe.each(["initial", "existing"] as const)("%s settings", (kind) => {
  const save = saves[kind];
  it("uses the registered unit without requesting placeholders", async () => {
    const { calls, writes } = database();
    expect(await save(unit.id)).toMatchObject({ ok: true });
    expect(calls).toEqual(kind === "initial"
      ? ["inventory", "treatment_area_create_claims", "platform_rollout_enabled_for", create, "session_blocks"]
      : ["inventory", "session_blocks", record]);
    const groups = [{ new_group_ref: "n1", readings: [{ stage_key: "snap", field_key: "snap_count", value: "2", native_unit: "count" }] }];
    const settings = kind === "initial"
      ? { p_setup_idempotency_key: setup.idempotencyKey, p_setup_groups: groups }
      : { p_idempotency_key: setup.idempotencyKey, p_groups: groups, p_block_id: "b1" };
    expect(writes).toMatchObject([{ ...settings, p_studio_machine_id: unit.id, p_session_id: "s1", p_client_id: "c1" }]);
  });

  it.each([
    { source: "empty", inventory: [] },
    { source: "partial", inventory: [unit] },
    { source: "unreadable", inventory: null },
  ])("still finds the placeholder with $source inventory", async ({ inventory }) => {
    const { calls, writes } = database({ inventory, rollout: false });
    expect(await save(placeholder.id)).toMatchObject({ ok: true });
    expect(calls).toEqual(kind === "initial" ? ["inventory", "placeholder", create, "session_blocks"] : ["inventory", "placeholder", record]);
    expect(writes).toMatchObject([{ p_studio_machine_id: placeholder.id }]);
  });

  it("refuses a unit outside the studio after checking the fallback", async () => {
    const { calls, writes } = database({ inventory: [{ ...unit, studio_id: "other" }] });
    expect(await save(unit.id)).toMatchObject({ ok: false, error: "That machine is not available in this studio." });
    expect(calls).toEqual(["inventory", "placeholder"]);
    expect(writes).toEqual([]);
  });

  it("refuses the placeholder when its separate lookup fails", async () => {
    const { calls, writes } = database({ failSnapshot: 1 });
    expect(await save(placeholder.id)).toMatchObject({ ok: false, error: "That machine is not available in this studio." });
    expect(calls).toEqual(["inventory", "placeholder"]);
    expect(writes).toEqual([]);
  });
});

it("ensures an unspecified identity first, then saves the initial settings on their registered unit", async () => {
  const { calls, writes } = database();
  const machineIdentity = { machineId: UNSPECIFIED_DEVICE_ID, modeKey: "multiplex", profileId: unit.machine_profile_id };
  expect(await createTreatmentAreaWithEntryAction({ ...route, areas, initialSetup: setup, machineIdentity })).toMatchObject({ ok: true });
  expect(calls.slice(0, 3)).toEqual(["ensure_unspecified_machine", "inventory", "treatment_area_create_claims"]);
  expect(writes).toMatchObject([{ p_studio_machine_id: unit.id, p_machine_profile_id: null, p_setup_idempotency_key: setup.idempotencyKey }]);
});

it.each([1, 2])("keeps both identity-only snapshots when read %i fails", async (failSnapshot) => {
  const { calls, writes } = database({ failSnapshot, rollout: false });
  const machineIdentity = { machineId: placeholder.id, modeKey: "multiplex", profileId: unit.machine_profile_id };
  const out = await createTreatmentAreaWithEntryAction({ ...route, areas, machineIdentity });
  expect(calls.slice(0, 3)).toEqual(["placeholder", "inventory", "placeholder"]);
  expect(out).toMatchObject(failSnapshot === 1 ? { ok: false, error: XCELL_ROLLOUT_OFF_MESSAGE, unresolved: false } : { ok: true });
  expect(writes).toHaveLength(failSnapshot === 1 ? 0 : 1);
});

it("converts with the registered unit and the conversion key before retiring the legacy area", async () => {
  const { calls, writes } = database();
  const out = await convertAreaToMultiplexAction({
    ...route, blockId: old.id, expectedUpdatedAt: old.updated_at, legacyPassIds: [], multiplexDeviceId: unit.id, initialSetup: setup,
  });
  expect(out).toEqual({ ok: true, newBlockId: "b1" });
  expect(calls).not.toContain("placeholder");
  expect(calls.at(-1)).toBe("retire_multiplex_legacy_area");
  expect(writes).toMatchObject([{ p_studio_machine_id: unit.id, p_setup_idempotency_key: "mpx-convert-" + old.id }]);
});

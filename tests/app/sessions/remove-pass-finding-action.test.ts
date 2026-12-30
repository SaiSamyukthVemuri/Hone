import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { removePassFindingAction } from "@/app/(app)/clients/[id]/sessions/[sessionId]/remove-pass-finding-action";

const state = vi.hoisted(() => ({
  identity: vi.fn(),
  assertSession: vi.fn(),
  revalidate: vi.fn(),
  rpc: vi.fn(),
  filters: [] as unknown[][],
  block: {} as Record<string, unknown> | null,
  pass: {} as Record<string, unknown> | null,
  readError: false,
}));

vi.mock("next/cache", () => ({ revalidatePath: state.revalidate }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: state.identity }));
vi.mock("@/lib/sessions/session-lineage", () => ({ assertSessionForClient: state.assertSession }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: state.rpc,
    from(table: string) {
      const match = (key: string, value: unknown) => {
        state.filters.push([table, key, value]);
        return query;
      };
      const query = {
        eq: match, is: match, select: () => query,
        maybeSingle: async () => ({
          data: table === "session_blocks" ? state.block : state.pass,
          error: state.readError ? { message: "incomplete" } : null,
        }),
      };
      return query;
    },
  }),
}));

const custom = "Custom: Synthetic example";
const others = ["Intense redness", "Legacy unknown", "Slight edema", "Custom: Keep this"];
const input = {
  sessionId: "s1", clientId: "c1", blockId: "b2", entryId: "e2",
  expectedUpdatedAt: "2026-12-29T11:00:00.123456Z", finding: custom,
};
const note = "  No swelling.\nCustom: Synthetic example  ";
const block = {
  mode: "blend", apilus_modality: null, energy_level: 5, minutes_performed: 27,
  machine_frequency: null, probe_lot_number: "lot2", probe_lot_confirmed: true,
  probe_inventory_item_id: "probe2", primary_area: "Chin", side: null,
  custom_area_detail: "Example", probe_key: null, probe_brand: null, probe_material: null,
  probe_piece_type: null, probe_shank: null, probe_size_value: null, probe_length: null,
  probe_label: "Example", tolerance_rating: 3, reaction_type: "swelling",
  reaction_notes: "  existing  ", caution_for_next_session: true, caution_note: "  watch  ",
  numbing_status: null, numbing_notes: null,
};
const readings = {
  pulse_count: 7, pulse_delay_seconds: 0.18, comments: note, apilus_modality: null,
  energy_level: 4, minutes_performed: 3, machine_frequency: null, hairs_treated: 21,
  galvanic_ma: 0.3, galvanic_duration_seconds: 4, thermolysis_intensity_percent: 66,
  thermolysis_duration_seconds: 0.37, units_of_lye: 11,
};
const receipt = { data: [{ block_id: input.blockId, entry_id: input.entryId }], error: null };
function identity(role = "practitioner", active = true) {
  return { practitioner: { role, active }, studio: { id: "studio2" } };
}

beforeEach(() => {
  vi.resetAllMocks();
  state.identity.mockResolvedValue(identity());
  state.assertSession.mockResolvedValue(undefined);
  state.filters.length = 0;
  state.readError = false;
  state.block = { ...block, updated_at: input.expectedUpdatedAt };
  state.pass = { ...readings, mode: "blend", observation_chips: [custom, ...others] };
  state.rpc.mockImplementation(async (_, args) => {
    state.pass = { ...state.pass, observation_chips: args.p_observation_chips };
    return receipt;
  });
});

describe("remove one saved custom finding from a specific pass", () => {
  it.each(["owner", "practitioner"])("preserves every other stored field and scopes both reads for %s", async (role) => {
    state.identity.mockResolvedValue(identity(role));
    expect(await removePassFindingAction({ ...input, ...{ comments: "forged", studioId: "other" } })).toEqual({ ok: true });
    expect(state.assertSession).toHaveBeenCalledWith("studio2", "c1", "s1");
    expect(state.filters.filter(([name]) => name === "session_blocks")).toEqual(expect.arrayContaining([
      ["session_blocks", "id", "b2"], ["session_blocks", "studio_id", "studio2"],
      ["session_blocks", "session_id", "s1"], ["session_blocks", "deleted_at", null],
    ]));
    const passFilters = state.filters.filter(([name]) => name === "electrolysis_entries");
    for (const [k,v] of [["id","e2"],["block_id","b2"],["session_id","s1"],["deleted_at",null]]) {
      expect(passFilters.filter(([, key, value]) => key === k && value === v)).toHaveLength(2);
    }
    expect(state.rpc).toHaveBeenCalledTimes(1);
    expect(state.rpc).toHaveBeenCalledWith("update_block_with_entry", {
      p_session_id: "s1", p_client_id: "c1", p_block_id: "b2", p_entry_id: "e2",
      p_expected_updated_at: input.expectedUpdatedAt, p_with_entry: true, p_mode: "blend",
      p_block: block, p_block_extra: {}, p_areas: null, p_area: null, p_areas_list: null,
      p_probe_size: null, p_probe_lot_id: null, p_probe_type: null, p_observation_chips: others,
      ...Object.fromEntries(Object.entries(readings).map(([k, v]) => ["p_" + k, v])),
    });
    expect(state.revalidate).toHaveBeenCalledWith("/clients/c1/sessions/s1");
    expect(state.revalidate).toHaveBeenCalledWith("/clients/c1");
    // A replay cannot consume another chip, even with a matching version.
    expect((await removePassFindingAction(input)).ok).toBe(false);
    expect(state.rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    null, identity("owner", false), identity("receptionist"),
  ])("rejects inactive, unauthorized or unresolved memberships", async (who) => {
    state.identity.mockResolvedValue(who);
    expect((await removePassFindingAction(input)).ok).toBe(false);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it.each(["studio-switched", "studio-choice-required", "no-active-practitioner"] as const)(
    "refuses %s before reading the session or calling the command", async (reason) => {
      state.identity.mockRejectedValue(new IdentityRefusalError(reason, note));
      const result = await removePassFindingAction(input);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(note);
      expect(state.assertSession).not.toHaveBeenCalled();
      expect(state.rpc).not.toHaveBeenCalled();
    });

  it("fails closed on a different client or studio without echoing private details", async () => {
    state.assertSession.mockRejectedValue(new Error(note));
    const result = await removePassFindingAction(input);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("Synthetic");
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { finding: "Intense redness" }, { finding: "Custom: Unknown" },
    { finding: "Custom: " + "x".repeat(61) }, { finding: "Custom: " },
    { expectedUpdatedAt: "" }, { expectedUpdatedAt: input.expectedUpdatedAt.slice(0, -3) + "12Z" },
    { entryId: "" },
  ])("rejects altered, stale or absent targets", async (change) => {
    expect((await removePassFindingAction({ ...input, ...change })).ok).toBe(false);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it.each([
    () => { state.block = null; }, () => { state.pass = null; },
    () => { delete state.pass!.comments; }, () => { delete state.block!.caution_note; },
    () => { state.pass!.observation_chips = [custom, custom]; },
    () => { state.pass!.observation_chips = [custom, null]; }, () => { state.readError = true; },
  ])("leaves missing, unreadable and ambiguous records intact", async (damage) => {
    damage();
    expect((await removePassFindingAction(input)).ok).toBe(false);
    expect(state.rpc).not.toHaveBeenCalled();
  });

  it.each([
    () => ({ data: null, error: { message: "stale_block_version" } }),
    () => ({ data: null, error: { message: "signed chart" } }),
    () => ({ data: [{ block_id: "b2", entry_id: "e1" }], error: null }),
    () => { throw new Error("offline"); },
    () => receipt,
    () => { state.readError = true; return receipt; },
    () => { state.pass!.observation_chips = others; state.pass!.comments = "changed"; return receipt; },
  ])("never reports success for denied, ambiguous or inconsistent saves", async (outcome) => {
    state.rpc.mockImplementationOnce(outcome);
    expect((await removePassFindingAction(input)).ok).toBe(false);
    expect(state.rpc).toHaveBeenCalledTimes(1);
  });
});

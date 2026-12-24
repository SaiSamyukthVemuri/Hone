import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const calls: string[] = [];
let results: Array<{ data: unknown; error: unknown }> = [];
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const chain: Record<string, unknown> = {};
    const q = results.shift() ?? { data: [], error: null };
    for (const m of ["select", "eq", "is", "neq", "not", "or", "order", "in"]) {
      chain[m] = (...a: unknown[]) => {
        calls.push(`${m}:${a.map(String).join(",")}`);
        return chain;
      };
    }
    chain.limit = async () => q;
    return { from: () => chain };
  },
}));
import { readClientLastMachine } from "@/lib/sessions/client-last-machine";
beforeEach(() => {
  calls.length = 0;
  results = [];
});
describe("readClientLastMachine", () => {
  it("a most recent block with NO identity but a legacy mode is the existing xCell workflow", async () => {
    results = [{ data: [{ machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, mode: "thermo" }], error: null }];
    expect(await readClientLastMachine("c1")).toEqual({ profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null });
    expect(calls.join(" ")).toContain("or:machine_profile_id.not.is.null,mode.in.(thermo,galv,blend)");
  });
  it("a saved identity still wins as itself", async () => {
    results = [{ data: [{ machine_profile_id: "p", studio_machine_id: "u1", machine_mode_key: "flash", mode: null }], error: null }];
    expect(await readClientLastMachine("c1")).toEqual({ profileId: "p", deviceId: "u1", modeKey: "flash" });
  });
  it("scoped to one session, both queries read only that session's areas (carry-forward, HON-129)", async () => {
    results = [{ data: [{ machine_profile_id: "p", studio_machine_id: "u1", machine_mode_key: "flash", mode: null, session_id: "s1" }], error: null }];
    await readClientLastMachine("c1", "s1");
    expect(calls).toContain("eq:session_id,s1");
    calls.length = 0;
    results = [{ data: null, error: { code: "42703" } }, { data: [], error: null }];
    await readClientLastMachine("c1", "s1");
    expect(calls.filter((c) => c === "eq:session_id,s1")).toHaveLength(2);
  });
  it("says when the area was saved in the visit that is open, also for an area that names no machine", async () => {
    const saved = { machine_profile_id: "p", studio_machine_id: null, machine_mode_key: null, mode: "thermo", session_id: "s1" };
    const read = (row: object, sessionId?: string) => { results = [{ data: [row], error: null }]; return readClientLastMachine("c1", sessionId); };
    expect(await read(saved, "s1")).toEqual({ profileId: "p", deviceId: null, modeKey: null, thisVisit: true });
    expect(await read(saved, "s2")).toEqual({ profileId: "p", deviceId: null, modeKey: null });
    expect(await read(saved)).toEqual({ profileId: "p", deviceId: null, modeKey: null });
    const unnamed = { ...saved, machine_profile_id: null };
    expect(await read(unnamed, "s1")).toEqual({ profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null, thisVisit: true, unnamed: true });
    expect(await read(unnamed, "s2")).toEqual({ profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null });
  });
  it("no block at all is null (NEGATIVE CONTROL: nothing is invented)", async () => {
    results = [{ data: [], error: null }];
    expect(await readClientLastMachine("c1")).toBeNull();
  });
  it("J-2: only the legacy modes count (an empty or unknown mode is not xCell Pur history), in both queries", async () => {
    results = [{ data: [], error: null }];
    expect(await readClientLastMachine("c1")).toBeNull();
    expect(calls.join(" ")).not.toContain("mode.not.is.null");
    calls.length = 0;
    results = [
      { data: null, error: { code: "42703" } },
      { data: [], error: null },
    ];
    await readClientLastMachine("c1");
    expect(calls).toContain("in:mode,thermo,galv,blend");
    expect(calls).toContain("order:created_at,[object Object]");
  });
  it("FG-2: only a missing column (42703) falls back; any other failure offers nothing", async () => {
    results = [
      { data: null, error: { code: "57014" } },
      { data: [{ mode: "thermo" }], error: null },
    ];
    expect(await readClientLastMachine("c1")).toBeNull();
  });
  it("0301 unapplied: falls back to the legacy-only question the old schema can answer", async () => {
    results = [
      { data: null, error: { code: "42703" } },
      { data: [{ mode: "galv" }], error: null },
    ];
    expect(await readClientLastMachine("c1")).toEqual({ profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null });
    results = [
      { data: null, error: { code: "42703" } },
      { data: [], error: null },
    ];
    expect(await readClientLastMachine("c1")).toBeNull();
  });
  it("0301 unapplied: the fallback says too when the area is of the visit that is open", async () => {
    const read = (sessionId: string) => {
      results = [{ data: null, error: { code: "42703" } }, { data: [{ mode: "galv", session_id: "s1" }], error: null }];
      return readClientLastMachine("c1", sessionId);
    };
    expect(await read("s1")).toEqual({ profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null, thisVisit: true, unnamed: true });
    expect(await read("s2")).toEqual({ profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null });
    expect(calls.join(" ")).toContain("select:mode, session_id, sessions!inner(client_id)");
  });
});

import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { readStudioDefaultUnit, resolveStudioDefault, setStudioDefaultUnit } from "@/lib/machines/studio-default-unit";
import type { StudioDevice } from "@/lib/machines/selection";

const unit = (deviceId: string, over: Partial<StudioDevice> = {}): StudioDevice => ({
  deviceId, studioId: "s1", profileId: "dectro-apilus:senior-3g", profileVersion: 1, displayName: deviceId, installedOptions: [], retiredAt: null, ...over,
});
const all = () => true;

describe("the studio's default physical machine (0520, HON-129)", () => {
  it("names the owner's unit, not the lowest id of its model", () => {
    const devices = [unit("a-room-1"), unit("b-room-2")];
    expect(resolveStudioDefault({ creating: true, unitId: "b-room-2", devices, isSelectable: all, legacyOffered: false, modelDefault: { kind: "native", deviceId: "a-room-1" } }))
      .toEqual({ kind: "native", deviceId: "b-room-2" });
  });

  it("a retired, unspecified, withheld or unselectable unit is never chosen: the model default, then nothing", () => {
    const modelDefault = { kind: "native" as const, deviceId: "a-room-1" };
    const base = { creating: true, unitId: "b-room-2", isSelectable: all, legacyOffered: false, modelDefault };
    expect(resolveStudioDefault({ ...base, devices: [unit("a-room-1"), unit("b-room-2", { retiredAt: "2026-12-01T00:00:00Z" })] })).toEqual(modelDefault);
    expect(resolveStudioDefault({ ...base, devices: [unit("a-room-1"), unit("b-room-2", { isUnspecified: true })] })).toEqual(modelDefault);
    expect(resolveStudioDefault({ ...base, devices: [unit("a-room-1")] })).toEqual(modelDefault);
    expect(resolveStudioDefault({ ...base, devices: [unit("a-room-1"), unit("b-room-2")], isSelectable: (d) => d.deviceId !== "b-room-2" })).toEqual(modelDefault);
    expect(resolveStudioDefault({ ...base, modelDefault: null, devices: [unit("b-room-2", { retiredAt: "2026-12-01T00:00:00Z" })] })).toBeNull();
  });

  it("an xCell Pur unit opens the xCell choice where that is offered, and itself where it is not", () => {
    const base = { creating: true, unitId: "x", devices: [unit("x", { profileId: "dectro-apilus:xcell-pur" })], isSelectable: all, modelDefault: null };
    expect(resolveStudioDefault({ ...base, legacyOffered: true })).toEqual({ kind: "legacy" });
    expect(resolveStudioDefault({ ...base, legacyOffered: false })).toEqual({ kind: "native", deviceId: "x" });
    expect(resolveStudioDefault({ ...base, devices: [unit("x")], legacyOffered: true }), "a Senior default is untouched").toEqual({ kind: "native", deviceId: "x" });
  });

  it("an existing area never takes a default", () => {
    expect(resolveStudioDefault({ creating: false, unitId: "a", devices: [unit("a")], isSelectable: all, legacyOffered: false, modelDefault: null })).toBeNull();
  });

  it("without 0520 applied the read says 'absent' and charting keeps the model default", async () => {
    const missing = async () => ({ data: null, error: { code: "PGRST202" } });
    expect(await readStudioDefaultUnit("s1", missing)).toEqual({ kind: "absent" });
    const failed = async () => ({ data: null, error: { code: "57014" } });
    expect(await readStudioDefaultUnit("s1", failed)).toEqual({ kind: "failed" });
    const rows = async () => ({ data: [{ studio_id: "other", studio_machine_id: "x" }, { studio_id: "s1", studio_machine_id: "u1" }], error: null });
    expect(await readStudioDefaultUnit("s1", rows)).toEqual({ kind: "ok", unitId: "u1" });
    const none = async () => ({ data: [], error: null });
    expect(await readStudioDefaultUnit("s1", none)).toEqual({ kind: "ok", unitId: null });
  });

  it("setting and clearing go through the owner commands and explain a refusal", async () => {
    const calls: unknown[] = [];
    const ok = async (fn: string, args?: Record<string, unknown>) => { calls.push([fn, args]); return { data: "changed", error: null }; };
    expect(await setStudioDefaultUnit("s1", "u1", ok)).toEqual({ ok: true });
    expect(await setStudioDefaultUnit("s1", null, ok)).toEqual({ ok: true });
    expect(calls).toEqual([["set_studio_default_machine", { p_studio: "s1", p_machine: "u1" }], ["clear_studio_default_machine", { p_studio: "s1" }]]);
    const refused = async () => ({ data: "not_found", error: null });
    expect(await setStudioDefaultUnit("s1", "u1", refused)).toEqual({ ok: false, error: "That machine is retired or no longer registered. Nothing was changed." });
  });
});

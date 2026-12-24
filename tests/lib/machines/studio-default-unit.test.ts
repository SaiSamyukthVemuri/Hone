import { describe, expect, it } from "vitest";
import { readStudioDefaultUnit, resolveStudioDefault, severalOfDefaultModel } from "@/lib/machines/studio-default-unit";
import type { StudioDevice } from "@/lib/machines/selection";

const SEN = "dectro-apilus:senior-3g";
const PUR = "dectro-apilus:xcell-pur";
const unit = (deviceId: string, over: Partial<StudioDevice> = {}): StudioDevice => ({
  deviceId, studioId: "s1", profileId: SEN, profileVersion: 1, displayName: deviceId, installedOptions: [], retiredAt: null, ...over,
});
const base = { creating: true, unitId: "b-room-2" as string | null, defaultModel: SEN as string | null, isSelectable: () => true, legacyOffered: false, modelDefault: null };
const two = [unit("a-room-1"), unit("b-room-2")];
const ROOM_2 = { kind: "native", deviceId: "b-room-2" };

describe("the stored unit only breaks a tie inside the default model (HON-129)", () => {
  it("names the stored unit, not the lowest id, among several of the default model", () => {
    expect(resolveStudioDefault({ ...base, devices: two })).toEqual(ROOM_2);
    expect(resolveStudioDefault({ ...base, devices: two, unitId: null }), "nothing stored: the practitioner chooses").toBeNull();
  });

  it("never outranks the model default, and never brings in another model", () => {
    for (const modelDefault of [{ kind: "legacy" as const }, { kind: "native" as const, deviceId: "a-room-1" }])
      expect(resolveStudioDefault({ ...base, devices: two, modelDefault })).toEqual(modelDefault);
    expect(resolveStudioDefault({ ...base, devices: two, defaultModel: PUR })).toBeNull();
    expect(resolveStudioDefault({ ...base, devices: two, defaultModel: null }), "no switches, no default model").toBeNull();
    expect(resolveStudioDefault({ ...base, devices: [...two, unit("jun", { profileId: "dectro-apilus:junior-3g" })], unitId: "jun" })).toBeNull();
  });

  it("does not count or choose a retired, unspecified or unselectable unit", () => {
    for (const over of [{ retiredAt: "2026-12-01T00:00:00Z" }, { isUnspecified: true }]) {
      expect(severalOfDefaultModel([unit("a-room-1"), unit("b-room-2", over)], SEN)).toBe(false);
      expect(resolveStudioDefault({ ...base, devices: [...two.slice(0, 1), unit("c"), unit("b-room-2", over)] })).toBeNull();
    }
    expect(severalOfDefaultModel(two, SEN)).toBe(true);
    expect(resolveStudioDefault({ ...base, devices: two, isSelectable: (d) => d.deviceId !== "b-room-2" })).toBeNull();
  });

  it("does not pick an xCell unit the picker hides beside the xCell choice", () => {
    const purs = [unit("a-room-1", { profileId: PUR }), unit("b-room-2", { profileId: PUR })];
    expect(resolveStudioDefault({ ...base, defaultModel: PUR, devices: purs, legacyOffered: true })).toBeNull();
    expect(resolveStudioDefault({ ...base, defaultModel: PUR, devices: purs })).toEqual(ROOM_2);
  });

  it("an existing area never takes a default", () => {
    expect(resolveStudioDefault({ ...base, creating: false, devices: two })).toBeNull();
  });

  it("reads this studio's stored unit, and says absent or failed apart", async () => {
    const read = (data: unknown, code?: string) => readStudioDefaultUnit("s1", async () => ({ data, error: code ? { code } : null }));
    expect(await read(null, "PGRST202")).toEqual({ kind: "absent" });
    expect(await read(null, "57014")).toEqual({ kind: "failed" });
    expect(await read([{ studio_id: "other", studio_machine_id: "x" }, { studio_id: "s1", studio_machine_id: "u1" }])).toEqual({ kind: "ok", unitId: "u1" });
    expect(await read([])).toEqual({ kind: "ok", unitId: null });
  });
});

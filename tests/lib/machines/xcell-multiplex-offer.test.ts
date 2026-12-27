import { describe, expect, it } from "vitest";
import { MACHINE_CATALOGUE } from "../../../lib/machines/catalogue";
import type { StudioDevice } from "../../../lib/machines/selection";
import { XCELL_PUR_PROFILE_ID } from "../../../lib/machines/xcell-pur";
import { resolveXcellMultiplexOffer } from "../../../lib/machines/xcell-route";
const S = "studio-1";
const unit = (over: Partial<StudioDevice> = {}): StudioDevice => ({
  deviceId: "unit-1", studioId: S, profileId: XCELL_PUR_PROFILE_ID, profileVersion: 1, displayName: "Dectro xCell", installedOptions: [], retiredAt: null, ...over,
});
const PLACEHOLDER_ID = "unspecified:xcell-pur";
const route = (over: Record<string, unknown> = {}) => ({
  legacyOffered: true,
  registeredUnitAllowed: true,
  catalogue: MACHINE_CATALOGUE,
  devices: [] as StudioDevice[],
  unspecifiedUnits: [] as StudioDevice[],
  studioId: S,
  publishedModes: ["multiplex"] as string[] | null,
  ...over,
});
const offer = (switchState: Parameters<typeof resolveXcellMultiplexOffer>[0]["switchState"], r: Record<string, unknown> = {}, extra: { clientLastUnitId?: string | null; designatedUnitIds?: (string | null)[] } = {}) =>
  resolveXcellMultiplexOffer({ switchState, clientLastUnitId: extra.clientLastUnitId ?? null, designatedUnitIds: extra.designatedUnitIds, route: route(r) as never });
const bound = (id: string) => ({ deviceId: id, modeKey: "multiplex", unspecified: false });
const placeholder = { deviceId: expect.stringContaining("unspecified") as unknown as string, modeKey: "multiplex", unspecified: true };
describe("switch unavailable: the production route, unchanged", () => {
  it("history and a unit: the registered unit; no history: the placeholder", () => {
    expect(offer({ available: false }, { devices: [unit()] })).toEqual(bound("unit-1"));
    expect(offer({ available: false }, { legacyOffered: false, devices: [unit()] })).toEqual(placeholder);
  });
});
describe("switch available: it governs only the registered-unit path", () => {
  it("OFF: MultiPlex is still offered, with the placeholder, even with history and a live unit", () => {
    expect(offer({ available: true, enabled: false }, { devices: [unit()] })).toEqual(placeholder);
  });
  it("ON with a live unit: the unit binds; the client's last-used live unit wins, else the lowest id", () => {
    const two = [unit({ deviceId: "unit-b" }), unit({ deviceId: "unit-a" })];
    expect(offer({ available: true, enabled: true }, { devices: two })).toEqual(bound("unit-a"));
    expect(offer({ available: true, enabled: true }, { devices: two }, { clientLastUnitId: "unit-b" })).toEqual(bound("unit-b"));
    expect(offer({ available: true, enabled: true }, { devices: two }, { clientLastUnitId: "gone" })).toEqual(bound("unit-a"));
  });
  it("this visit's unit, then the studio's default unit, bind before the client's last-used one, with or without the switches (HON-129)", () => {
    const three = [unit({ deviceId: "unit-a" }), unit({ deviceId: "unit-b" }), unit({ deviceId: "unit-c" })];
    for (const sw of [{ available: false }, { available: true, enabled: true }] as const) {
      expect(offer(sw, { devices: three }, { designatedUnitIds: [null, "unit-b"], clientLastUnitId: "unit-c" })).toEqual(bound("unit-b"));
      expect(offer(sw, { devices: three }, { designatedUnitIds: ["unit-c", "unit-b"] })).toEqual(bound("unit-c"));
      expect(offer(sw, { devices: three }, { designatedUnitIds: ["a-senior", "unit-b"] }), "a Senior used earlier in the visit is not an xCell unit").toEqual(bound("unit-b"));
    }
    expect(offer({ available: true, enabled: false }, { devices: three }, { designatedUnitIds: ["unit-b"] })).toEqual(placeholder);
  });
  it("ON without a live unit (none registered, or every unit retired): the placeholder; a retired unit is never the route", () => {
    expect(offer({ available: true, enabled: true }, { legacyOffered: false })).toEqual(placeholder);
    expect(offer({ available: true, enabled: true }, { devices: [unit({ retiredAt: "2026-11-01T00:00:00Z" })] })).toEqual(placeholder);
  });
  it("the contract unpublished or its read failed: no route, whatever the switch says", () => {
    for (const publishedModes of [[] as string[], null]) {
      expect(offer({ available: true, enabled: true }, { publishedModes })).toBeNull();
    }
  });
  it("the placeholder id before its row exists is the sentinel", () => {
    expect(offer({ available: true, enabled: false })?.deviceId).toBe(PLACEHOLDER_ID);
  });
});

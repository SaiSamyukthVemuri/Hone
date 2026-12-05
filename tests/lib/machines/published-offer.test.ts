import { describe, expect, it } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { offerPublishedModesOnly, gatedProfilesFor, PUBLICATION_GATED_PROFILES } from "@/lib/machines/published-offer";
import { supportedModes, type StudioDevice } from "@/lib/machines/selection";
import { planContractPublication } from "@/lib/machines/contract-publication";
import { currentProfile, type MachineProfile } from "@/lib/machines/profile-contract";

// HON-81 (Sam, 5 Dec): the new Junior modes appear only once they can save. Production publication runs only from a commit already on
// production, so the code naming a mode is live before its contract: the picker must offer a 3G first-slice mode only once it is published.
const JUN = "dectro-apilus:junior-3g";
const SEN = "dectro-apilus:senior-3g";
const PUR = "dectro-apilus:xcell-pur";
const device = (profileId: string): StudioDevice => {
  const p = currentProfile(MACHINE_CATALOGUE, profileId)!;
  return { deviceId: `d-${profileId}`, studioId: "s1", profileId, profileVersion: p.version, displayName: "Room", installedOptions: [], retiredAt: null };
};
const offered = (catalogue: readonly MachineProfile[], profileId: string) =>
  supportedModes(device(profileId), currentProfile(catalogue, profileId)!).map((m) => m.key);
// What production publishes today (before Sam's two Junior rows) and after, from the real plan.
const plan = planContractPublication().publish;
const publishedFor = (id: string, without: readonly string[] = []) =>
  plan.filter((r) => r.p_machine_profile_id === id && !without.includes(r.p_mode_key)).map((r) => r.p_mode_key);
const BEFORE = new Map([[JUN, publishedFor(JUN, ["thermolysis", "omniblend"])], [SEN, publishedFor(SEN)]]);
const AFTER = new Map([[JUN, publishedFor(JUN)], [SEN, publishedFor(SEN)]]);

describe("the publication gate offers a 3G first-slice mode only once its contract is published", () => {
  it("gates exactly the 3G first-slice profiles", () => {
    expect([...PUBLICATION_GATED_PROFILES].sort()).toEqual([JUN, SEN]);
    expect(gatedProfilesFor(MACHINE_CATALOGUE, [JUN, SEN, PUR]).map((p) => `${p.profileId}@${p.version}`).sort()).toEqual([`${JUN}@3`, `${SEN}@3`]);
  });

  it("BEFORE the two Junior rows publish: Junior offers Flash Thermo, Blend and Electrolysis only; Senior is unchanged", () => {
    const c = offerPublishedModesOnly(MACHINE_CATALOGUE, BEFORE);
    expect(offered(c, JUN)).toEqual(["flash", "blend", "electrolysis"]);
    expect(offered(c, SEN)).toEqual(["flash", "microflash", "multiplex", "blend", "omniblend", "multiblend", "electrolysis"]);
    expect(currentProfile(c, SEN)).toBe(currentProfile(MACHINE_CATALOGUE, SEN));
  });

  it("AFTER they publish: Junior offers Thermolysis and OmniBlend too, Flash Thermo still its own mode, and nothing is copied", () => {
    const c = offerPublishedModesOnly(MACHINE_CATALOGUE, AFTER);
    expect(offered(c, JUN)).toEqual(["thermolysis", "flash", "blend", "omniblend", "electrolysis"]);
    expect(currentProfile(c, JUN)!.modes.find((m) => m.key === "flash")!.nativeLabel).toBe("Flash Thermo");
    expect(currentProfile(c, JUN)!.modes.find((m) => m.key === "thermolysis")!.nativeLabel).toBe("Thermolysis");
    expect(c).toEqual(MACHINE_CATALOGUE);
    c.forEach((p, i) => expect(p).toBe(MACHINE_CATALOGUE[i]));
  });

  it("FAILS CLOSED for a gated profile: a failed read (null) or no read offers none of its modes", () => {
    const failed = offerPublishedModesOnly(MACHINE_CATALOGUE, new Map([[JUN, null], [SEN, publishedFor(SEN)]]));
    expect(offered(failed, JUN)).toEqual([]);
    expect(offered(failed, SEN)).toHaveLength(7);
    expect(offered(offerPublishedModesOnly(MACHINE_CATALOGUE, new Map()), SEN)).toEqual([]);
  });

  it("a read error never hides a mode of a profile outside the gate (xCell Pur, every other profile)", () => {
    const c = offerPublishedModesOnly(MACHINE_CATALOGUE, new Map([[PUR, null], [JUN, null], [SEN, null]]));
    MACHINE_CATALOGUE.forEach((p, i) => {
      if (!PUBLICATION_GATED_PROFILES.includes(p.profileId) || p.availability !== "active") expect(c[i]).toBe(p);
    });
    expect(offered(c, PUR)).toEqual(offered(MACHINE_CATALOGUE, PUR));
  });

  it("a superseded or blocked version is never touched (v1/v2 stay exactly as catalogued)", () => {
    const c = offerPublishedModesOnly(MACHINE_CATALOGUE, new Map([[JUN, null], [SEN, null]]));
    MACHINE_CATALOGUE.forEach((p, i) => { if (p.availability !== "active") expect(c[i]).toBe(p); });
  });
});

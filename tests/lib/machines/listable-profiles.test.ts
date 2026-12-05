import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MACHINE_CATALOGUE } from "../../../lib/machines/catalogue";
import { listableProfiles } from "../../../lib/machines/listable-profiles";
import { activeModes, activeProfiles } from "../../../lib/machines/profile-contract";

describe("owner settings list needs a published contract (HON-8, no unfinished controls)", () => {
  const active = activeProfiles(MACHINE_CATALOGUE);
  it("the real catalogue has active Apilus profiles, so an ungated list WOULD show them", () => {
    expect(active.map((p) => p.profileId).sort()).toEqual(["dectro-apilus:junior-3g", "dectro-apilus:senior-3g", "dectro-apilus:xcell-pur"]);
  });
  it("lists nothing on hosted before publication (no rows, or a failed read)", () => {
    expect(listableProfiles(active, () => [])).toEqual([]);
    expect(listableProfiles(active, () => null)).toEqual([]);
  });
  it("lists a 3G model only once something of it is published at its version", () => {
    const [first] = active.filter((p) => p.profileId.match(/apilus:(senior|junior)-3g/));
    const threeG = active.filter((p) => p.profileId.match(/apilus:(senior|junior)-3g/));
    const all = (p: typeof first) => activeModes(p).map((m) => m.key);
    expect(listableProfiles(threeG, (p) => (p === first ? all(p) : [])).map((p) => p.profileId)).toEqual([first.profileId]);
  });
  it("a profile OUTSIDE the publication gate (xCell Pur) still needs EVERY active mode published", () => {
    const pur = active.find((p) => p.profileId === "dectro-apilus:xcell-pur")!;
    const all = activeModes(pur).map((m) => m.key);
    expect(listableProfiles([pur], () => all)).toEqual([pur]);
    expect(listableProfiles([pur], () => all.slice(1))).toEqual([]);
  });
  it("a 3G first-slice model deployed BEFORE its new modes are published stays listed: those modes are withheld, never a reason to hide the machine", () => {
    // Sam's Junior patch adds Thermolysis and OmniBlend to Junior's active modes, and the code is always live before their contracts
    // (lib/machines/published-offer.ts). Production holds Junior's Flash Thermo, Blend and Electrolysis contracts, so a studio can still
    // register a Junior then and chart those three; the new two appear once published.
    const junior = active.find((p) => p.profileId === "dectro-apilus:junior-3g")!;
    expect(activeModes(junior).map((m) => m.key)).toEqual(["thermolysis", "flash", "blend", "omniblend", "electrolysis"]);
    expect(listableProfiles([junior], () => ["flash", "blend", "electrolysis"])).toEqual([junior]);
    expect(listableProfiles([junior], () => [])).toEqual([]);
    expect(listableProfiles([junior], () => null)).toEqual([]);
  });
  it("the settings page uses it", () => {
    const page = readFileSync("app/(app)/settings/machines/page.tsx", "utf8");
    expect(page).toContain("listableProfiles(");
    expect(page).toContain("publishedModesFor(");
  });
});

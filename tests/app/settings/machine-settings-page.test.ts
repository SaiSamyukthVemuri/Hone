import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activeModes, currentProfile } from "@/lib/machines/profile-contract";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";

vi.mock("server-only", () => ({}));
const PUR = "dectro-apilus:xcell-pur";
const PRO = "dectro-apilus:xcell-pro";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const S = vi.hoisted(() => ({ role: "owner", enabled: [] as string[], units: { ok: true, value: [] } as unknown, published: "all" as "all" | "none" | "failed", switches: "on" as "on" | "off" | "failed", reads: 0 }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: S.role }, studio: { id: "s1" } }) }));
vi.mock("@/lib/machines/studio-machine-rpc", () => ({
  studioMachineRpc: async () => {
    S.reads += 1;
    if (S.switches === "failed") return { data: null, error: { message: "read failed", code: "XX000" } };
    return { data: S.switches === "off" ? [] : [PUR, PRO, SEN, JUN].map((model_id) => ({ studio_id: "s1", model_id, enabled: S.enabled.includes(model_id), is_default: model_id === S.enabled[0] })), error: null };
  },
}));
vi.mock("@/lib/machines/machine-queries", () => ({
  listStudioMachines: async () => { S.reads += 1; return S.units; },
  publishedModesFor: async (_db: unknown, profileId: string) =>
    S.published === "failed" ? { ok: false, error: "read failed" } : { ok: true, value: S.published === "all" ? activeModes(currentProfile(MACHINE_CATALOGUE, profileId)!).map((m) => m.key) : [] },
}));
vi.mock("@/app/(app)/settings/machines/switch-actions", () => ({ saveStudioMachinesAction: async () => ({ ok: true }) }));

const { default: MachineSettingsPage } = await import("@/app/(app)/settings/machines/page");
const html = async () => renderToStaticMarkup((await MachineSettingsPage()) as ReactElement);
const unit = (profileId: string, displayName: string) => ({ profileId, deviceId: displayName, displayName });
const words = (out: string) => out.replace(/<[^>]*>/g, " ");

beforeEach(() => { Object.assign(S, { role: "owner", enabled: [PUR, SEN], units: { ok: true, value: [] }, published: "all", switches: "on", reads: 0 }); });

describe("the Machines page is the switches and one default, with no registration", () => {
  it.each([
    ["no unit", { ok: true, value: [] }],
    ["one unit", { ok: true, value: [unit(SEN, "Room 1")] }],
    ["several units of one model", { ok: true, value: [unit(SEN, "Room 1"), unit(SEN, "Room 2"), unit(PUR, "xCell")] }],
    ["units that could not be read", { ok: false, error: "read failed" }],
  ])("%s", async (_name, units) => {
    for (const enabled of [[PUR], [SEN], [PUR, SEN, JUN]]) {
      Object.assign(S, { units, enabled });
      const out = await html();
      expect(out.match(/role="switch"/g)).toHaveLength(4);
      expect(out).toContain(`${enabled.length} of 4 enabled`);
      expect(out.match(/<select/g), "one default machine selector").toHaveLength(1);
      expect(words(out)).not.toMatch(/regist/i);
      expect(out).not.toMatch(/Room 1|<input(?![^>]*role="switch")|<form/);
    }
  });
  it("ends after Discard and Save changes", async () => {
    expect(words(await html()).trim()).toMatch(/Discard\s+Save changes$/);
  });
  it.each(["off", "failed"] as const)("switches that are %s say that the settings could not be loaded, and offer nothing else", async (switches) => {
    S.switches = switches;
    const out = await html();
    expect(words(out).trim()).toMatch(/Your machine settings could not be loaded just now\. Please reload the page\.$/);
    expect(out).not.toMatch(/<select|<input|<button|<form/);
  });
  it("a practitioner is refused before anything is read", async () => {
    S.role = "practitioner";
    const out = await html();
    expect(out).toContain("Only studio owners can change machines.");
    expect(out).not.toMatch(/<select|<input|<button/);
    expect(S.reads).toBe(0);
  });
});

describe("what each machine says", () => {
  const locked = (out: string) => [...out.matchAll(/data-testid="studio-machine-lock-([^"]+)">([^<]*)</g)].map((m) => [m[1], m[2]]);
  it("only the unpublished xCell Pro is locked when the others are published", async () => {
    expect(locked(await html())).toEqual([[PRO, "Not published yet."]]);
  });
  it("a 3G model that is not published cannot be turned on; one that could not be checked says so", async () => {
    Object.assign(S, { enabled: [PUR], published: "none" });
    expect(locked(await html())).toEqual([[PRO, "Not published yet."], [SEN, "Not published yet."], [JUN, "Not published yet."]]);
    S.published = "failed";
    expect(locked(await html())).toEqual([PRO, SEN, JUN].map((id) => [id, id === PRO ? "Not published yet." : "Availability could not be checked. Reload the page."]));
  });
  it("calls the xCell by one name on the whole page", async () => {
    const names = [...(await html()).matchAll(/[A-Za-z]+ x-?cell pur/gi)].map((m) => m[0]);
    expect(names.length).toBeGreaterThan(1);
    expect([...new Set(names)]).toEqual(["Apilus xCell Pur"]);
  });
  it("counts the units of the default model, so two Seniors are the practitioner's choice", async () => {
    Object.assign(S, { enabled: [SEN, PUR], units: { ok: true, value: [unit(SEN, "a")] } });
    expect(await html()).not.toContain("You have more than one of this machine");
    S.units = { ok: true, value: [unit(SEN, "a"), unit(SEN, "b")] };
    expect(await html()).toContain("You have more than one of this machine, so the practitioner chooses for new treatment areas.");
  });
});

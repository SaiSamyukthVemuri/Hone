import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activeModes, currentProfile } from "@/lib/machines/profile-contract";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";

vi.mock("server-only", () => ({}));
const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const S = vi.hoisted(() => ({ role: "owner", enabled: [] as string[], units: { ok: true, value: [] } as unknown, allowed: true, published: true, switchesOff: false, registered: [] as string[], defaultUnit: null as string | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: S.role }, studio: { id: "s1" } }) }));
vi.mock("@/lib/machines/xcell-registration-gate", () => ({ xcellRegistrationAllowed: async () => S.allowed }));
vi.mock("@/lib/machines/studio-machine-rpc", () => ({
  studioMachineRpc: async (fn: string) => fn === "get_studio_default_machine" ? { data: [{ studio_id: "s1", studio_machine_id: S.defaultUnit }], error: null } : ({ data: S.switchesOff ? [] : [PUR, SEN, JUN].map((model_id) => ({ studio_id: "s1", model_id, enabled: S.enabled.includes(model_id), is_default: model_id === S.enabled[0] })), error: null }),
}));
vi.mock("@/lib/machines/machine-queries", () => ({
  listStudioMachines: async () => S.units,
  publishedModesFor: async (_db: unknown, profileId: string) => ({ ok: true, value: S.published ? activeModes(currentProfile(MACHINE_CATALOGUE, profileId)!).map((m) => m.key) : [] }),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({ registerMachineAction: async (i: { displayName: string }) => { S.registered.push(i.displayName); return { ok: true }; } }));
vi.mock("@/app/(app)/settings/machines/switch-actions", () => ({ saveStudioMachinesAction: async () => ({ ok: true }) }));

const { default: MachineSettingsPage } = await import("@/app/(app)/settings/machines/page");
const html = async () => renderToStaticMarkup((await MachineSettingsPage()) as ReactElement);

beforeEach(() => { Object.assign(S, { role: "owner", enabled: [PUR, SEN], units: { ok: true, value: [] }, allowed: true, published: true, switchesOff: false, registered: [] as string[], defaultUnit: null }); });

type Register = (i: { profileId: string; displayName: string }) => Promise<{ ok: boolean; error?: string }>;
function findRegister(node: unknown): Register {
  const walk = (n: unknown): Register | null => {
    if (Array.isArray(n)) return n.map(walk).find(Boolean) ?? null;
    const props = (n as { props?: { register?: Register; children?: unknown } } | null)?.props;
    return props ? props.register ?? walk(props.children) : null;
  };
  const found = walk(node);
  if (!found) throw new Error("no registration form on the page");
  return found;
}
const offered = (out: string) => [...(out.split('id="machine-model"')[1]?.split("</select>")[0] ?? "").matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]!).sort();
const FREE = "An xCell works without registering.";

describe("Settings never tells a studio that its xCell must be registered", () => {
  it("offers an xCell nobody entered and says it works without it; one that is entered is not offered again", async () => {
    const senior = { profileId: SEN, deviceId: "u2", displayName: "Senior" };
    const xcell = { profileId: PUR, deviceId: "u1", displayName: "xCell" };
    for (const enabled of [[PUR], [PUR, SEN]]) for (const value of [[], [senior], [xcell], [senior, xcell]]) {
      Object.assign(S, { units: { ok: true, value }, enabled });
      const out = await html();
      const entered = value.includes(xcell);
      expect(out, "control: the owner sees the machine switches").toContain('data-testid="studio-machines"');
      expect(offered(out).includes(PUR)).toBe(!entered);
      expect(out.includes(FREE)).toBe(!entered);
    }
  });
});

describe("Register a machine and the list stay beside the switches", () => {
  const unit = (profileId: string, displayName: string) => ({ profileId, deviceId: displayName, displayName });
  it("lists every registered machine by name", async () => {
    S.units = { ok: true, value: [unit(SEN, "Room 1"), unit(SEN, "Room 2"), unit(PUR, "xCell")] };
    const out = await html();
    const list = out.split('data-testid="machine-registered-list"')[1]!;
    for (const name of ["Room 1", "Room 2", "xCell"]) expect(list).toContain(name);
  });
  it("offers only the models that are on, and says how to turn on one that is off", async () => {
    let out = await html();
    expect(offered(out)).toEqual([PUR, SEN].sort());
    expect(out).toContain("Apilus Junior 3G is off. Turn it on above first, then press Save changes.");
    S.enabled = [PUR, SEN, JUN];
    out = await html();
    expect(offered(out)).toEqual([PUR, SEN, JUN].sort());
    expect(out).not.toMatch(/ off\. Turn/);
  });
  it("an xCell that is off is not offered either", async () => {
    S.enabled = [SEN];
    const out = await html();
    expect(offered(out)).toEqual([SEN]);
    expect(out).toContain("Apilus xCell Pur and Apilus Junior 3G are off. Turn one on above first, then press Save changes.");
  });
  it("with nothing left to offer there is no form, only the sentence", async () => {
    Object.assign(S, { enabled: [PUR], units: { ok: true, value: [unit(PUR, "xCell")] } });
    const out = await html();
    expect(out).not.toContain('data-testid="machine-register-form"');
    expect(out).toContain("Apilus Senior 3G and Apilus Junior 3G are off. Turn one on above first, then press Save changes.");
  });
  it("says what the switch does and what the form is for", async () => {
    expect(await html()).toContain("Turning on a Senior or Junior already adds one. Register here only if you have another.");
  });
  it("a model that is not published yet cannot be turned on, so nobody is told to", async () => {
    Object.assign(S, { enabled: [PUR], published: false });
    expect(await html()).not.toMatch(/ off\. Turn/);
  });
  it("without the switches the page is as before", async () => {
    S.switchesOff = true;
    const out = await html();
    expect(out).not.toContain('data-testid="studio-machines"');
    expect(out).toContain('data-testid="machine-register-form"');
    expect(out).not.toMatch(/above first|Turning on|without registering|\(off\)/);
  });
  it("marks a registered machine whose model is off", async () => {
    Object.assign(S, { enabled: [PUR], units: { ok: true, value: [unit(SEN, "Room 1"), unit(PUR, "xCell")] } });
    const list = (await html()).split('data-testid="machine-registered-list"')[1]!;
    expect(list).toContain("Room 1 (off)");
    expect(list).not.toContain("xCell (off)");
  });
  it("asks for no name when the xCell is the only one to register, because its name is fixed", async () => {
    Object.assign(S, { enabled: [PUR], units: { ok: true, value: [] } });
    const out = await html();
    expect(offered(out)).toEqual([PUR]);
    expect(out).not.toContain('id="machine-name"');
  });
  it("calls the xCell by one name on the whole page", async () => {
    Object.assign(S, { enabled: [PUR, SEN], units: { ok: true, value: [] } });
    const names = [...(await html()).matchAll(/[A-Za-z]+ x-?cell pur/gi)].map((m) => m[0]);
    expect(names.length).toBeGreaterThan(2);
    expect([...new Set(names)]).toEqual(["Apilus xCell Pur"]);
  });
  it("a page left open does not register a model that was turned off since", async () => {
    const register = findRegister(await MachineSettingsPage());
    S.enabled = [PUR];
    expect(await register({ profileId: SEN, displayName: "Room 2" })).toEqual({ ok: false, error: "Apilus Senior 3G is off. Turn it on above first, then press Save changes." });
    expect(S.registered).toEqual([]);
    S.enabled = [PUR, SEN];
    expect(await register({ profileId: SEN, displayName: "Room 2" })).toMatchObject({ ok: true });
    expect(S.registered).toEqual(["Room 2"]);
  });
  it("counts the units of the default model, so two Seniors are the practitioner's choice", async () => {
    const senior = (id: string) => ({ profileId: SEN, deviceId: id, displayName: id });
    S.enabled = [SEN, PUR];
    S.units = { ok: true, value: [senior("a")] };
    expect(await html()).not.toContain("You have more than one of this machine");
    S.units = { ok: true, value: [senior("a"), senior("b")] };
    expect(await html()).toContain("You have more than one of this machine, so the practitioner chooses for new treatment areas.");
  });
  it("names the default machine once the owner chose one, and only while that machine is on", async () => {
    S.units = { ok: true, value: [{ profileId: SEN, deviceId: "u2", displayName: "Room 1 Senior" }] };
    const xcellNote = "start on the xCell only once the studio mostly charts on it";
    expect(await html()).toContain(xcellNote);
    S.defaultUnit = "u2";
    const chosen = await html();
    expect(chosen).toContain("New treatment areas start on Room 1 Senior, the default machine chosen below.");
    expect(chosen).not.toContain(xcellNote);
    S.enabled = [PUR];
    expect(await html(), "its model is switched off").not.toContain("the default machine chosen below");
  });
});

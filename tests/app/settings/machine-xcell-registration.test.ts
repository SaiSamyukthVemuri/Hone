import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activeModes, currentProfile } from "@/lib/machines/profile-contract";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";

vi.mock("server-only", () => ({}));
const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const S = vi.hoisted(() => ({ role: "owner", enabled: [] as string[], units: { ok: true, value: [] } as unknown, allowed: true, published: true, defaultUnit: null as string | null }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: S.role }, studio: { id: "s1" } }) }));
vi.mock("@/lib/machines/xcell-registration-gate", () => ({ xcellRegistrationAllowed: async () => S.allowed }));
vi.mock("@/lib/machines/studio-machine-rpc", () => ({
  studioMachineRpc: async (fn: string) => fn === "get_studio_default_machine" ? { data: [{ studio_id: "s1", studio_machine_id: S.defaultUnit }], error: null } : ({ data: [PUR, SEN].map((model_id) => ({ studio_id: "s1", model_id, enabled: S.enabled.includes(model_id), is_default: model_id === S.enabled[0] })), error: null }),
}));
vi.mock("@/lib/machines/machine-queries", () => ({
  listStudioMachines: async () => S.units,
  publishedModesFor: async (_db: unknown, profileId: string) => ({ ok: true, value: S.published ? activeModes(currentProfile(MACHINE_CATALOGUE, profileId)!).map((m) => m.key) : [] }),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({ registerMachineAction: async () => ({ ok: true }) }));
vi.mock("@/app/(app)/settings/machines/switch-actions", () => ({ saveStudioMachinesAction: async () => ({ ok: true }) }));

const { default: MachineSettingsPage } = await import("@/app/(app)/settings/machines/page");
const html = async () => renderToStaticMarkup((await MachineSettingsPage()) as ReactElement);

beforeEach(() => { Object.assign(S, { role: "owner", enabled: [PUR, SEN], units: { ok: true, value: [] }, allowed: true, published: true, defaultUnit: null }); });

describe("Settings never asks a studio to register its xCell", () => {
  it("with no unit, with one, with a Senior only and when the units cannot be read", async () => {
    const units = [
      { ok: true, value: [] },
      { ok: true, value: [{ profileId: PUR, deviceId: "u1", displayName: "xCell" }] },
      { ok: true, value: [{ profileId: SEN, deviceId: "u2", displayName: "Senior" }] },
      { ok: false, error: "Could not read machines." },
    ];
    for (const u of units) {
      S.units = u;
      const out = await html();
      expect(out, "control: the owner sees the machine switches").toContain('data-testid="studio-machines"');
      expect(out).not.toMatch(/regist/i);
    }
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

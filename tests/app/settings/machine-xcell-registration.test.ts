import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { activeModes, currentProfile } from "@/lib/machines/profile-contract";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";

vi.mock("server-only", () => ({}));
const PUR = "dectro-apilus:xcell-pur";
const SEN = "dectro-apilus:senior-3g";
const S = vi.hoisted(() => ({ role: "owner", enabled: [] as string[], units: { ok: true, value: [] } as unknown, allowed: true, published: true }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ practitioner: { role: S.role }, studio: { id: "s1" } }) }));
vi.mock("@/lib/machines/xcell-registration-gate", () => ({ xcellRegistrationAllowed: async () => S.allowed }));
vi.mock("@/lib/machines/studio-machine-rpc", () => ({
  studioMachineRpc: async () => ({ data: [PUR, SEN].map((model_id) => ({ studio_id: "s1", model_id, enabled: S.enabled.includes(model_id), is_default: model_id === S.enabled[0] })), error: null }),
}));
vi.mock("@/lib/machines/machine-queries", () => ({
  listStudioMachines: async () => S.units,
  publishedModesFor: async (_db: unknown, profileId: string) => ({ ok: true, value: S.published ? activeModes(currentProfile(MACHINE_CATALOGUE, profileId)!).map((m) => m.key) : [] }),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({ registerMachineAction: async () => ({ ok: true }) }));
vi.mock("@/app/(app)/settings/machines/switch-actions", () => ({ saveStudioMachinesAction: async () => ({ ok: true }) }));

const { default: MachineSettingsPage } = await import("@/app/(app)/settings/machines/page");
const html = async () => renderToStaticMarkup((await MachineSettingsPage()) as ReactElement);
const SECTION = 'data-testid="xcell-registration"';
const FORM = 'data-testid="machine-register-form"';

beforeEach(() => { Object.assign(S, { role: "owner", enabled: [PUR, SEN], units: { ok: true, value: [] }, allowed: true, published: true }); });

describe("an owner whose studio uses the machine switches can register its xCell", () => {
  it("offers the xCell, and only the xCell, with no name to type", async () => {
    const out = await html();
    expect(out).toContain('data-testid="studio-machines"');
    expect(out).toContain(SECTION);
    expect(out).toContain(FORM);
    expect([...out.slice(out.indexOf(FORM)).matchAll(/<option value="([^"]+)"/g)].map((m) => m[1])).toEqual([PUR]);
    expect(out).not.toContain('id="machine-name"');
  });
  it("once a live unit exists it says so and offers nothing to register", async () => {
    S.units = { ok: true, value: [{ profileId: PUR, deviceId: "u1", displayName: "xCell" }] };
    const out = await html();
    expect(out).toContain('data-testid="xcell-registered"');
    expect(out).not.toContain(FORM);
  });
  it("is absent when the xCell is off, not allowed for the studio, or not published", async () => {
    for (const over of [{ enabled: [SEN] }, { allowed: false }, { published: false }]) {
      Object.assign(S, { enabled: [PUR, SEN], allowed: true, published: true }, over);
      expect(await html(), JSON.stringify(over)).not.toContain(SECTION);
    }
  });
  it("offers no registration when the studio's units could not be read", async () => {
    S.units = { ok: false, error: "Could not read machines." };
    const out = await html();
    expect(out).toContain("Could not read machines.");
    expect(out).not.toContain(FORM);
  });
  it("a practitioner who is not the owner sees none of it", async () => {
    S.role = "practitioner";
    expect(await html()).not.toContain(SECTION);
  });
});

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { vi } from "vitest";
import { OWNER_INPUT_REQUEST } from "@/lib/machines/owner-input-copy";
import path from "node:path";
import { activeProfiles } from "@/lib/machines/profile-contract";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
const { renderToStaticMarkup } = await import("react-dom/server");
const { registrationProblem } = await import(
  "@/components/machines/machine-register-form"
);
const MODELS = [{ profileId: "model-a", label: "Maker Alpha" }];
const read = (rel: string) =>
  readFileSync(path.join(process.cwd(), rel), "utf8");
describe("the registration form", () => {
  it("refuses a model that is not in the list, and a bad name", () => {
    expect(registrationProblem("other", "Room 1", MODELS)).toMatch(/listed models/);
    expect(registrationProblem("model-a", "   ", MODELS)).toMatch(/name/);
    expect(registrationProblem("model-a", "x".repeat(81), MODELS)).toMatch(/name/);
    expect(registrationProblem("model-a", " Room 1 ", MODELS)).toBeNull();
  });
});
describe("the owner route stays reviewed-only and owner-only", () => {
  const page = read("app/(app)/settings/machines/page.tsx");
  it("lists only active runtime profiles for the signed-in studio", () => {
    expect(page).toMatch(/switches\.kind !== "failed" && await registration\(studio\.id, /);
    const legacy = page.slice(page.indexOf("async function registration("));
    expect(legacy).toMatch(/const catalogue = catalogueForRuntime\(process\.env, studioId\);\s*const active = activeProfiles\(catalogue\);/);
    expect(legacy).toMatch(/listableProfiles\(active,/);
  });
  it("refuses a non-owner before reading or rendering anything", () => {
    const gate = page.indexOf('practitioner.role !== "owner"');
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(page.indexOf("listStudioMachines("));
    expect(gate).toBeLessThan(page.indexOf("<MachineRegisterForm"));
  });
  it("registers through the existing action, which re-checks the model and the contract", () => {
    expect(page).toMatch(/registerMachineAction\(\{\s*profileId: input\.profileId,\s*displayName: input\.displayName,?\s*\}\)/);
    expect(page).not.toMatch(/register_studio_machine|\.rpc\(/);
  });
  it("the tab is an owner-only entry in the settings nav registry", () => {
    const registry = read("lib/settings/nav-registry.ts");
    expect(registry).toMatch(/href: "\/settings\/machines", roles: OWNER/);
  });
  it("CONTROL: with the shipped catalogue the list is whatever is active, never inactive", () => {
    const active = new Set(activeProfiles(MACHINE_CATALOGUE).map((p) => `${p.profileId}@${p.version}`));
    for (const p of MACHINE_CATALOGUE) {
      if (p.availability !== "active") expect(active.has(`${p.profileId}@${p.version}`)).toBe(false);
    }
  });
});
describe("R5: one shared owner-input wording", () => {
  it("carries the screen-photo and review caveats", () => {
    expect(OWNER_INPUT_REQUEST).toContain("a photo of the screen with no client on screen");
    expect(OWNER_INPUT_REQUEST).toContain("Never include client details");
    expect(OWNER_INPUT_REQUEST).toContain("Sending this starts a review; it does not add the model.");
    expect(OWNER_INPUT_REQUEST).toContain("Today only models that have passed their evidence review can be registered.");
  });
  it("the Machines page omits the registration instructions", () => {
    expect(read("app/(app)/settings/machines/page.tsx")).not.toMatch(/\{OWNER_INPUT_REQUEST\}/);
  });
});
describe("R3: a non-owner gets the refusal and nothing else", () => {
  it("renders only the refusal, reads no machines and registers nothing", async () => {
    vi.resetModules();
    const listStudioMachines = vi.fn();
    const registerMachineAction = vi.fn();
    const createClient = vi.fn();
    vi.doMock("@/lib/supabase/queries", () => ({
      requirePractitionerWithStudio: async () => ({
        practitioner: { role: "practitioner" },
        studio: { id: "studio-synthetic" },
      }),
    }));
    vi.doMock("@/lib/supabase/server", () => ({ createClient }));
    vi.doMock("@/lib/machines/machine-queries", () => ({ listStudioMachines }));
    vi.doMock(
      "../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions",
      () => ({ registerMachineAction }),
    );
    const { default: Page } = await import("../../app/(app)/settings/machines/page");
    const html = renderToStaticMarkup(await Page());
    expect(html).toContain("Only studio owners can register machines.");
    expect(html).not.toContain("machine-register");
    expect(html).not.toContain("Register machine");
    expect(createClient).not.toHaveBeenCalled();
    expect(listStudioMachines).not.toHaveBeenCalled();
    expect(registerMachineAction).not.toHaveBeenCalled();
    vi.doUnmock("@/lib/supabase/queries");
  });
});
describe("owner page state: reviewed-active models without a published contract are not offered", () => {
  const load = async (published: string[] | null, switchesOn = false) => {
    vi.resetModules();
    const registerMachineAction = vi.fn();
    vi.doMock("@/lib/supabase/queries", () => ({
      requirePractitionerWithStudio: async () => ({ practitioner: { role: "owner" }, studio: { id: "studio-synthetic" } }),
    }));
    vi.doMock("@/lib/machines/studio-machine-rpc", () => ({
      studioMachineRpc: async () => ({
        error: null,
        data: switchesOn
          ? [{ studio_id: "studio-synthetic", model_id: "dectro-apilus:junior-3g", enabled: true, is_default: true }]
          : [],
      }),
    }));
    vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
    vi.doMock("@/lib/machines/machine-queries", () => ({
      listStudioMachines: async () => ({ ok: true, value: [] }),
      publishedModesFor: async (_db: unknown, profileId: string) =>
        published === null
          ? { ok: false, error: "read failed" }
          : { ok: true, value: profileId === "dectro-apilus:senior-3g" ? published : [] },
    }));
    vi.doMock("../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({ registerMachineAction }));
    const { default: Page } = await import("../../app/(app)/settings/machines/page");
    return renderToStaticMarkup(await Page());
  };
  const SENIOR_MODES = ["flash", "microflash", "multiplex", "blend", "omniblend", "multiblend", "electrolysis"];
  it("with the switches on, the machines that cannot be switched on yet are locked with the existing gate's reason", async () => {
    const none = await load([], true);
    expect(none).toMatch(/studio-machine-lock-dectro-apilus:xcell-pro"[^>]*>Not published yet\./);
    expect(none).toMatch(/studio-machine-lock-dectro-apilus:senior-3g"[^>]*>Not published yet\./);
    expect(none).not.toContain("studio-machine-lock-dectro-apilus:xcell-pur");
    const failed = await load(null, true);
    expect(failed).toMatch(/studio-machine-lock-dectro-apilus:senior-3g"[^>]*>Availability could not be checked\. Reload the page\./);
    const senior = await load(SENIOR_MODES, true);
    expect(senior).not.toContain("studio-machine-lock-dectro-apilus:senior-3g");
  });
  it("uses switches and the default picker, with registration and the list below them, when the rollout is on", async () => {
    const html = await load(null, true);
    expect(html).toContain("Dectro");
    expect(html).toContain("1 of 4 enabled");
    expect(html).toContain("Default machine");
    expect(html.indexOf("Register a machine")).toBeGreaterThan(html.indexOf("Default machine"));
    expect(html.indexOf("Registered machines")).toBeGreaterThan(html.indexOf("Register a machine"));
    expect(html).not.toContain(OWNER_INPUT_REQUEST);
  });
  it("a failed contract read says 'could not check, try again', not 'not available'", async () => {
    const html = await load(null);
    expect(html).toContain("machine-register-check-failed");
    expect(html).toContain("couldn&#x27;t check");
    expect(html).not.toContain("machine-register-none");
    expect(html).not.toContain("Senior 3G");
  });
  it("a partly published 3G model is still offered: the publication gate withholds only its unpublished modes when charting (lib/machines/published-offer.ts)", async () => {
    expect(await load(SENIOR_MODES.slice(1))).toContain("Senior 3G");
  });
  it("fully published: only that model is offered (Junior stays absent)", async () => {
    const html = await load(SENIOR_MODES);
    expect(html).toContain("Senior 3G");
    expect(html).not.toContain("Junior 3G");
    expect(html).not.toContain("machine-register-none");
  });
});

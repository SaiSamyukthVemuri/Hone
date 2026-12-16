// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
const ctxBox = vi.hoisted(() => ({ ctx: null as unknown }));
const actions = vi.hoisted(() => ({
  loadMachineSetupContext: vi.fn(async () => ctxBox.ctx),
  lookupAreaCreateClaimAction: vi.fn(async () => ({ ok: true, status: "absent" })),
  recordSetupSubmissionAction: vi.fn(async () => ({ ok: true })),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })),
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })),
  clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => actions);
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => ({
  updateTreatmentAreaWithEntryAction: vi.fn(),
  createTreatmentAreaWithEntryAction: vi.fn(),
}));
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { modeFields } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";
const SCOPE = { studioId: "studio-synthetic", practitionerId: "pract-synthetic" };
const unit = (deviceId: string, profileId: string, displayName: string): StudioDevice => ({
  deviceId, studioId: "studio-synthetic", profileId, profileVersion: 3, displayName, installedOptions: [], retiredAt: null,
});
const SENIOR = unit("unit-senior", "dectro-apilus:senior-3g", "Senior room");
const JUNIOR = unit("unit-junior", "dectro-apilus:junior-3g", "Junior room");
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const CTX = {
  scope: SCOPE, devices: [SENIOR, JUNIOR], inventoryReason: null, remembered: null, rememberedUnavailable: null,
  persistence: { kind: "database", persisted: true }, catalogue: MACHINE_CATALOGUE, canManageMachines: false, priorSetup: [], recordedSetup: [],
  priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null, restoredSelection: null, clientLastMachine: null,
  legacyMachine: { profileId: "dectro-apilus:xcell", label: "Dectro xCell" },
  multiplexRoute: null,
};
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; ctxBox.ctx = { ...CTX }; vi.clearAllMocks(); });
ctxBox.ctx = { ...CTX };
async function mountNewArea() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(BlockSetupForm, {
      sessionId: "s1", clientId: "c1", previousBlock: null, block: null as never, firstEntry: null,
      initialAreas: [{ area: "Upper lip", side: "center" }] as never, defaultMachineFrequency: null, onCancel: () => undefined,
    }));
  });
  await act(async () => { host!.querySelector<HTMLButtonElement>('[data-testid="machine-first-open"]')?.click(); });
}
async function pick(value: string) {
  await act(async () => {
    const sel = host!.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, value);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
}
async function chooseMode(key: string) {
  const b = host!.querySelector<HTMLButtonElement>(`[data-testid="machine-mode-${key}"]`);
  if (b) await act(async () => { b.click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
}
const areaHeading = () => Array.from(host!.querySelectorAll("span")).find((s) => s.textContent?.trim() === "Areas treated with these settings")!;
const before = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

for (const device of [SENIOR, JUNIOR]) {
  const profile = MACHINE_CATALOGUE.find((p) => p.profileId === device.profileId && p.version === 3)!;
  const modes = profile.modes.filter((m) => m.availability === "active");
  describe(`${profile.model}: Area of treatment comes before the machine's own settings, as on the xCell chart`, () => {
    for (const mode of modes) {
      it(`${mode.key}: the area list renders above the mode choice and every reading field, and every field is still there`, async () => {
        await mountNewArea();
        await pick(device.deviceId);
        expect(host!.querySelector('[data-testid="machine-chosen"]')?.textContent).toContain(profile.model);
        await chooseMode(mode.key);
        const area = areaHeading();
        expect(area, "the area list is on the form").toBeTruthy();
        const picker = host!.querySelector('[data-testid="machine-mode-picker"]');
        if (picker) expect(before(area, picker), "Area of treatment is above the mode choice").toBe(true);
        const draft = host!.querySelector('[data-testid="machine-setting-draft"]');
        expect(draft, "the mode's reading fields are shown").toBeTruthy();
        expect(before(area, draft!), "Area of treatment is above the machine settings").toBe(true);
        expect(before(host!.querySelector('[data-testid="machine-select"]')!, area), "the machine choice itself stays at the top, as on the xCell chart").toBe(true);
        for (const { field } of modeFields(mode)) {
          expect(host!.querySelector(`[data-testid="field-label-${field.key}"]`), `${mode.key}: ${field.key} is still on the form`).toBeTruthy();
        }
      });
    }
  });
}

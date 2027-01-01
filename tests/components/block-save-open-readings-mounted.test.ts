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
  recordSetupSubmissionAction: vi.fn(async () => ({ ok: true, captures: 1, written: 7, reused: false })),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })),
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })),
  clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => actions);
const blockActions = vi.hoisted(() => ({ updateTreatmentAreaWithEntryAction: vi.fn(), createTreatmentAreaWithEntryAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => blockActions);
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { StudioDevice } from "@/lib/machines/selection";
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingVisitSaveProvider, VisitSaveControl } = await import("@/components/charting-visit-save");
const { ChartingVisitDraftProvider } = await import("@/components/charting-visit-draft");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no scrollIntoView; the form scrolls to the button that the message names.
Element.prototype.scrollIntoView = vi.fn();

const REFUSED = "This area has typed machine settings that are not saved. Press Save these settings, or clear the fields, then save the block.";
const STUDIO = "studio-synthetic";
const PUR = "dectro-apilus:xcell-pur";
const SENIOR = "dectro-apilus:senior-3g";
const JUNIOR = "dectro-apilus:junior-3g";
const profileOf = (id: string) => MACHINE_CATALOGUE.filter((p) => p.profileId === id && p.availability === "active").at(-1)!;
const savedBlock = (profileId: string, modeKey: string) => ({
  id: "b1", studio_id: STUDIO, session_id: "s1", sort_order: 1, mode: null, apilus_modality: null, energy_level: null, minutes_performed: null,
  machine_frequency: null, primary_area: "Upper lip", side: "center", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, machine_profile_id: profileId, studio_machine_id: "unit-1", machine_mode_key: modeKey,
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
});

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
const closed = vi.fn();
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; vi.clearAllMocks(); });

type Field = HTMLInputElement | HTMLSelectElement;
const el = <T extends HTMLElement = HTMLElement>(testid: string) => host!.querySelector<T>(`[data-testid="${testid}"]`);
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); };
const press = async (testid: string) => { await act(async () => { el(testid)!.click(); }); await settle(); };
const fieldsOf = (form: string) => [...host!.querySelectorAll<Field>(`[data-testid="${form}"] :is(input, select)[data-testid^="reading-"]`)];
const readings = () => fieldsOf("machine-reading-entry");
const typed = () => readings().find((f) => f instanceof HTMLInputElement)!;
const alerts = () => [...host!.querySelectorAll('[role="alert"]')].map((e) => e.textContent);
async function set(target: Field, value: string) {
  const proto = target instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(target, value);
    target.dispatchEvent(new Event(target instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
async function fillAll(form: string) {
  for (const f of fieldsOf(form)) await set(f, f instanceof HTMLSelectElement ? f.options[1]!.value : f.getAttribute("step") === "1" ? "3" : "0.1");
  for (const box of host!.querySelectorAll<HTMLInputElement>(`[data-testid="${form}"] input[type="checkbox"]`)) if (!box.checked) await act(async () => { box.click(); });
}
async function render(profileId: string, block: object | null) {
  const device: StudioDevice = { deviceId: "unit-1", studioId: STUDIO, profileId, profileVersion: profileOf(profileId).version, displayName: "Synthetic unit", installedOptions: [], retiredAt: null };
  ctxBox.ctx = {
    scope: { studioId: STUDIO, practitionerId: "pract-synthetic" }, devices: [device], inventoryReason: null, remembered: null, rememberedUnavailable: null,
    persistence: { kind: "database", persisted: true }, catalogue: MACHINE_CATALOGUE, canManageMachines: false, priorSetup: [], recordedSetup: [],
    priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null, restoredSelection: null, clientLastMachine: null,
    legacyMachine: null, multiplexRoute: null,
  };
  blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { updated_at: "2026-11-06T10:05:00.000Z" } });
  blockActions.createTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, blockId: "b2" });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(
    createElement(ChartingVisitDraftProvider, null,
      createElement(ChartingVisitSaveProvider, null,
        createElement(BlockSetupForm, { sessionId: "s1", clientId: "c1", previousBlock: null, block, firstEntry: null, initialAreas: [{ area: "Upper lip", side: "center" }], onCancel: closed } as never),
        createElement(VisitSaveControl))),
  ));
  await settle();
}
async function openSaved(profileId: string, modeKey: string) {
  await render(profileId, savedBlock(profileId, modeKey));
  expect(readings().length, "control: the reading form is open").toBeGreaterThan(0);
}

describe.each([["xCell Pur, MultiPlex", PUR, "multiplex"], ["Senior 3G, Flash", SENIOR, "flash"], ["Junior 3G, Flash", JUNIOR, "flash"]])("Save block on a saved area: %s", (_name, profileId, modeKey) => {
  it("refuses while a typed reading is not saved: nothing is sent, the form stays open and the reading stays", async () => {
    await openSaved(profileId, modeKey);
    await set(typed(), "4");
    await press("save-treatment-area");
    expect(blockActions.updateTreatmentAreaWithEntryAction, "nothing is sent").not.toHaveBeenCalled();
    expect(closed, "the form stays open").not.toHaveBeenCalled();
    expect(typed().value, "the typed reading stays").toBe("4");
    expect(alerts()).toEqual([REFUSED]);
  });
  it("an empty reading form does not block it", async () => {
    await openSaved(profileId, modeKey);
    await press("save-treatment-area");
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe("Save block once the readings are dealt with", () => {
  it("works after Save these settings, and an opened but empty setting change does not block it", async () => {
    await openSaved(PUR, "multiplex");
    await fillAll("machine-reading-entry");
    expect(el<HTMLButtonElement>("machine-reading-save")!.disabled, "control: the readings can be saved").toBe(false);
    await press("save-treatment-area");
    expect(alerts(), "refused first").toEqual([REFUSED]);
    expect(el("machine-reading-save")!.textContent, "the button that the message names").toBe("Save these settings");
    await press("machine-reading-save");
    expect(actions.recordSetupSubmissionAction).toHaveBeenCalledTimes(1);
    expect(alerts(), "the message goes away once it is no longer true").toEqual([]);
    await press("machine-reading-record-change");
    expect(readings().map((f) => f.value).join(""), "a new setting change starts empty").toBe("");
    await press("save-treatment-area");
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledTimes(1);
  });
  it.each([PUR, SENIOR, JUNIOR].flatMap((id) => profileOf(id).modes.filter((m) => m.availability === "active").map((m) => [profileOf(id).model, m.key, id] as const)))("works after the typed field was cleared, for every field: %s, %s", async (_model, modeKey, profileId) => {
    await openSaved(profileId, modeKey);
    expect(readings().some((f) => f.type === "text"), "control: the 3G forms also have a text field").toBe(profileId !== PUR);
    for (let i = 0; i < readings().length; i += 1) {
      const field = () => readings()[i]!;
      const f = field();
      await set(f, f instanceof HTMLSelectElement ? f.options[1]!.value : "3");
      await press("save-treatment-area");
      expect(alerts(), `field ${i + 1}`).toEqual([REFUSED]);
      await set(field(), "");
      expect(alerts(), `field ${i + 1} cleared`).toEqual([]);
    }
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    await press("save-treatment-area");
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
  });
  it("the message never stands beside a button with another name: it goes away while the readings are being saved", async () => {
    await openSaved(PUR, "multiplex");
    await fillAll("machine-reading-entry");
    await press("save-treatment-area");
    actions.recordSetupSubmissionAction.mockRejectedValueOnce(new Error("connection lost"));
    await press("machine-reading-save");
    expect(el("machine-reading-save")!.textContent).toBe("Try saving again");
    expect(alerts()).toEqual([]);
    expect(el<HTMLButtonElement>("save-treatment-area")!.disabled, "Save block waits for the answer").toBe(true);
  });
  it("works after the typed reading was emptied again", async () => {
    await openSaved(PUR, "multiplex");
    await set(typed(), "4");
    await press("save-treatment-area");
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    await set(typed(), "");
    expect(alerts()).toEqual([]);
    await set(typed(), "5");
    expect(alerts(), "typing again shows no message before Save is pressed").toEqual([]);
    await set(typed(), "");
    await press("save-treatment-area");
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
  });
});

it("Save visit and Save block refuse with the same words", async () => {
  await openSaved(PUR, "multiplex");
  await set(typed(), "4");
  await press("visit-save-button");
  expect(alerts()).toEqual([REFUSED]);
  expect(host!.querySelector('[data-testid^="visit-save-result-"]')?.getAttribute("data-status")).toBe("held");
  await press("save-treatment-area");
  expect(alerts()).toEqual([REFUSED]);
  expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
});

it("a new area still sends its typed readings with Save block", async () => {
  await render(SENIOR, null);
  await press("machine-first-open");
  await set(el<HTMLSelectElement>("machine-select")!, "unit-1");
  await settle();
  if (el("machine-mode-flash")) await press("machine-mode-flash");
  await fillAll("machine-setting-draft");
  const count = fieldsOf("machine-setting-draft").length;
  expect(count, "control: the new area shows the fields").toBeGreaterThan(0);
  await press("save-treatment-area");
  expect(alerts()).toEqual([]);
  expect(blockActions.createTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
  const sent = blockActions.createTreatmentAreaWithEntryAction.mock.calls[0]![0] as { initialSetup: { groups: Array<{ readings: unknown[] }> } };
  expect(sent.initialSetup.groups[0]!.readings).toHaveLength(count);
});

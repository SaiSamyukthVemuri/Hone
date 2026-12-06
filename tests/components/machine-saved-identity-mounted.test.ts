// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const actions = vi.hoisted(() => ({
  recordSetupSubmissionAction: vi.fn(async () => ({ ok: true })),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })),
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })),
  clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => actions);
import { newViewRef, withRegistry } from "./helpers/draft-registry-probe";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";
const { act, createElement, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MachineFirstSetupConnected } = await import("@/components/machines/machine-first-setup-connected");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type Mode = MachineProfile["modes"][number];
const FIELDS: Mode["fields"] = [
  { key: "current", nativeLabel: "Current", quantity: "current", unit: "µA", decimals: 0, optional: false, expectedSource: "practitioner-entered", editable: true, verification: "device-confirmed", evidence: ["p"] },
  { key: "duration", nativeLabel: "Time", quantity: "duration", unit: "s", decimals: 1, optional: false, expectedSource: "practitioner-entered", editable: true, verification: "device-confirmed", evidence: ["p"] },
];
const mode = (key: string, nativeLabel: string): Mode => ({
  key,
  nativeLabel,
  family: "galvanic",
  availability: "active",
  verification: "device-confirmed",
  evidence: ["p"],
  stages: [],
  fields: FIELDS,
});
const PROFILE: MachineProfile = {
  profileId: "fixture:mounted",
  version: 1,
  family: "Synthetic/Demo",
  manufacturer: "Fixture",
  model: "Mounted",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [{ id: "p", kind: "studio-device-photo", consultedOn: "2026-10-12", establishes: "A synthetic unit." }],
  openQuestions: [],
  channels: { count: 1, nativeLabel: "Channel", associationRequired: false, supportsDistinctSettingGroups: false, verification: "device-confirmed", evidence: ["p"] },
  modes: [mode("galvanic", "Galvanic"), mode("second", "Second")],
};
const DEVICE: StudioDevice = {
  deviceId: "room-9",
  studioId: "studio-synthetic",
  profileId: "fixture:mounted",
  profileVersion: 1,
  displayName: "Room 9 unit",
  installedOptions: [],
  retiredAt: null,
};
const DEVICE_B: StudioDevice = { ...DEVICE, deviceId: "room-7", displayName: "Room 7 unit" };
const B_REMEMBERED = { remembered: { deviceId: "room-7", modeKey: "second" }, restoredSelection: { deviceId: "room-7", modeKey: "second" } };
const SAVED = { profileId: "fixture:mounted", deviceId: "room-9", modeKey: "galvanic" };
const LEGACY = { profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null };
const EXISTING = { clientId: "c", sessionId: "s", blockId: "b1", savedIdentity: SAVED };
const SAVE_OK = { ok: true, submissionId: "sub-1", captures: 1, written: 2, reused: false } as never;
const INPUTS = 'input[inputmode="decimal"], input[type="text"], input[type="number"]';
const view = newViewRef();
const connectedEl = (props: Record<string, unknown>) => withRegistry(view, createElement(MachineFirstSetupConnected, props as never));
let host: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = root = null;
  vi.resetAllMocks();
});
const CTX = {
  scope: { studioId: "studio-synthetic", practitionerId: "pract-synthetic" },
  devices: [DEVICE],
  inventoryReason: null,
  remembered: null,
  rememberedUnavailable: null,
  persistence: { kind: "database", persisted: true },
  catalogue: [PROFILE],
  canManageMachines: false,
  priorSetup: [],
  recordedSetup: [],
  priorSetupUnavailable: false,
  recordedSetupUnavailable: false,
  unitNames: {},
  suggestedMachine: null,
  restoredSelection: null,
  legacyMachine: { profileId: "dectro-apilus:xcell", label: "Dectro xCell" },
};
async function renderRoot(el: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(el);
  });
}
async function mount(extra: Record<string, unknown>) {
  const { ctx: ctxOverride, ...rest } = extra as { ctx?: Record<string, unknown> };
  const load = vi.fn(async () => ({ ...CTX, ...(ctxOverride ?? {}) }));
  await renderRoot(connectedEl({ clientId: "c", sessionId: "s", load, ...rest } as never));
  return load;
}
const byTestId = <T extends Element = HTMLElement>(testid: string) => host!.querySelector<T>(`[data-testid="${testid}"]`);
const select = () => byTestId<HTMLSelectElement>("machine-select")!;
const field = () => host!.querySelector<HTMLInputElement>(INPUTS)!;
const fields = () => [...host!.querySelectorAll<HTMLInputElement>(INPUTS)];
const click = (testid: string) => act(async () => byTestId<HTMLButtonElement>(testid)!.click());
const openPanel = () => click("machine-first-open");
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 700)); });
async function pick(value: string) {
  const sel = select();
  const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(sel, value);
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  return sel;
}
async function type(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function clickMode(label: string) {
  const btn = [...host!.querySelectorAll<HTMLButtonElement>('[data-testid="machine-mode-picker"] button')].find((b) => b.textContent === label)!;
  await act(async () => btn.click());
}
const typeAll = async (base = 10) => {
  for (const [i, el] of fields().entries()) await type(el, String(base + i));
};
const saveEntry = () => click("machine-reading-save");
const settleAndClear = async () => {
  await settle();
  vi.clearAllMocks();
};
describe("a saved machine identity, through the connected wrapper", () => {
  it.each([
    ["a unit, even with B remembered: that unit, its mode and its reading form", SAVED, "room-9", true],
    ["the existing workflow", LEGACY, "legacy:xcell", false],
  ])("an area saved with %s opens on that choice at once", async (_label, savedIdentity, expected, entry) => {
    const load = await mount({ blockId: "b1", savedIdentity, ctx: { devices: [DEVICE, DEVICE_B], ...B_REMEMBERED } });
    expect(load).toHaveBeenCalledTimes(1);
    expect(select().value).toBe(expected);
    expect(byTestId("machine-mode-unresolved")).toBeNull();
    expect(byTestId("machine-reading-entry") !== null, "its reading form mounts").toBe(entry);
  });
  it.each([
    ["picking a unit on a SAVED area writes the area's own record, apart from the remembered preference", LEGACY, "room-9", { deviceId: "room-9", profileId: null }, { deviceId: "room-9" }],
    ["choosing the existing workflow saves the model and leaves the remembered preference alone", SAVED, "legacy:xcell", { deviceId: null, modeKey: null, profileId: "dectro-apilus:xcell" }, null],
  ])("%s", async (_label, savedIdentity, value, written, remembered) => {
    await mount({ blockId: "b1", savedIdentity });
    await pick(value);
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledWith(
      expect.objectContaining({ blockId: "b1", ...written }),
    );
    if (remembered) expect(actions.rememberMachineSelectionAction).toHaveBeenCalledWith(expect.objectContaining(remembered));
    else expect(actions.rememberMachineSelectionAction).not.toHaveBeenCalled();
    expect(actions.clearMachineSelectionAction).not.toHaveBeenCalled();
  });
  it("a NEW area hands an explicit pick to the host's Save and writes nothing itself", async () => {
    const onIdentityDraft = vi.fn();
    const onIdentityWritePending = vi.fn();
    await mount({ blockId: null, onIdentityDraft, savedIdentity: null, onSettingDraft: vi.fn(), onIdentityWritePending });
    await openPanel();
    await pick("room-9");
    expect(onIdentityDraft).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: "room-9", profileId: null }),
      true,
    );
    expect(actions.recordBlockMachineIdentityAction).not.toHaveBeenCalled();
    expect(onIdentityWritePending, "so it never holds the host's Save").not.toHaveBeenCalled();
  });
  it("REGRESSION: choosing the existing workflow on a NEW area is still the draft after the panel finishes resolving", async () => {
    const onIdentityDraft = vi.fn();
    await mount({ blockId: null, onIdentityDraft, savedIdentity: null, onSettingDraft: vi.fn(), ctx: { remembered: { deviceId: "room-9", modeKey: "galvanic" } } });
    await openPanel();
    await pick("legacy:xcell");
    await act(async () => {
      root!.render(connectedEl({ clientId: "c", sessionId: "s", blockId: null, onIdentityDraft, savedIdentity: null, onSettingDraft: vi.fn(), load: vi.fn(async () => CTX) } as never));
    });
    expect(onIdentityDraft.mock.calls.at(-1)?.[0]).toEqual({ deviceId: null, modeKey: null, profileId: "dectro-apilus:xcell" });
  });
});
describe("which unit opens: a saved unit always wins", () => {
  const B_CTX = { devices: [DEVICE, DEVICE_B], ...B_REMEMBERED };
  it("no saved unit: the existing fallback still applies (restored, then remembered)", async () => {
    await mount({ blockId: "b1", ctx: B_CTX, savedIdentity: null });
    await openPanel();
    expect(select().value, "restored selection wins over nothing").toBe("room-7");
    await act(async () => root!.unmount());
    host!.remove();
    await mount({ blockId: "b1", ctx: { ...B_CTX, restoredSelection: null }, savedIdentity: null });
    await openPanel();
    expect(select().value, "remembered applies when nothing is restored").toBe("room-7");
  });
});
describe("a saved unit with a null mode: the click, the write, and the retired unit", () => {
  const ONE_MODE: MachineProfile = { ...PROFILE, profileId: "fixture:single", modes: [PROFILE.modes[0]] };
  const DEVICE_ONE: StudioDevice = { ...DEVICE, deviceId: "room-3", profileId: "fixture:single", displayName: "Room 3 unit" };
  const B_CTX = { devices: [DEVICE, DEVICE_B, DEVICE_ONE], catalogue: [PROFILE, ONE_MODE], ...B_REMEMBERED };
  it("C1: saved A with a NULL mode while B is remembered shows A with the mode unset and writes nothing; choosing a mode writes EXACTLY ONE identity, naming the SAVED unit and the chosen mode, never the remembered one", async () => {
    await mount({ blockId: "b1", ctx: B_CTX, savedIdentity: { ...SAVED, modeKey: null } });
    expect(select().value, "the saved unit, not the remembered one").toBe("room-9");
    expect(byTestId("machine-mode-unresolved"), "the mode-unset state is shown").not.toBeNull();
    expect(host!.textContent).toContain("No mode is recorded for this machine on this area");
    expect(byTestId("machine-reading-entry"), "no reading form for ANY unit until a mode is chosen").toBeNull();
    expect(actions.recordSetupSubmissionAction).not.toHaveBeenCalled();
    expect(actions.recordBlockMachineIdentityAction, "control: nothing is written before the click").not.toHaveBeenCalled();
    await click("machine-mode-second");
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(1);
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledWith(expect.objectContaining({ deviceId: "room-9", modeKey: "second" }));
    for (const call of actions.recordBlockMachineIdentityAction.mock.calls) expect(JSON.stringify(call)).not.toContain("room-7");
    expect(select().value, "still the saved unit").toBe("room-9");
    expect(byTestId("machine-reading-entry"), "the reading form now mounts, for the saved unit").not.toBeNull();
    expect(byTestId("machine-mode-unresolved")).toBeNull();
  });
  it("C1: a single-mode unit's ONE click leads to exactly one write", async () => {
    await mount({ blockId: "b1", ctx: B_CTX, savedIdentity: { profileId: "fixture:single", deviceId: "room-3", modeKey: null } });
    expect(byTestId("machine-mode-unresolved"), "no silent first-mode guess").not.toBeNull();
    expect(byTestId("machine-reading-entry")).toBeNull();
    expect(actions.recordBlockMachineIdentityAction).not.toHaveBeenCalled();
    await click("machine-mode-galvanic");
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(1);
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledWith(expect.objectContaining({ deviceId: "room-3", modeKey: "galvanic" }));
  });
  it("C1: a RETIRED saved unit with a null mode reaches savedUnavailable: no reading form, no mode prompt for another unit, no write", async () => {
    await mount({
      blockId: "b1",
      ctx: { ...B_CTX, devices: [DEVICE_B], unitNames: { "room-9": "Room 9 unit" } },
      savedIdentity: { ...SAVED, modeKey: null },
    });
    expect(byTestId("machine-saved-unavailable"), "the saved-but-unavailable state").not.toBeNull();
    expect(byTestId("machine-reading-entry"), "no reading form, for room-7 or anything").toBeNull();
    expect(actions.recordBlockMachineIdentityAction).not.toHaveBeenCalled();
  });
});
describe("C2: a legacy-only saved area (profileId set, no deviceId)", () => {
  const GONE = { remembered: null, rememberedUnavailable: { deviceId: "gone-1", reason: "That machine was retired." } };
  it("shows the existing workflow, reports the legacy kind, mounts no native reading form and writes nothing, with B remembered", async () => {
    const onKindChange = vi.fn();
    await mount({ blockId: "b1", onKindChange, ctx: { devices: [DEVICE, DEVICE_B], ...B_REMEMBERED }, savedIdentity: LEGACY });
    expect(select().value).toBe("legacy:xcell");
    expect(onKindChange.mock.calls.at(-1)?.[0], "the host is told this is the existing workflow").toBe("legacy");
    expect(byTestId("machine-reading-entry"), "no native reading form for the remembered unit").toBeNull();
    expect(byTestId("machine-mode-unresolved")).toBeNull();
    expect(actions.recordBlockMachineIdentityAction).not.toHaveBeenCalled();
    expect(actions.rememberMachineSelectionAction).not.toHaveBeenCalled();
  });
  it("with the remembered unit UNAVAILABLE the legacy display is unchanged, NO remembered-unavailable note is shown, and nothing is written", async () => {
    await mount({ blockId: "b1", ctx: GONE, savedIdentity: LEGACY });
    expect(select().value).toBe("legacy:xcell");
    expect(byTestId("machine-selection-not-remembered"), "the note is about the preference, not this area").toBeNull();
    expect(actions.recordBlockMachineIdentityAction).not.toHaveBeenCalled();
    await act(async () => root!.unmount());
    host!.remove();
    await mount({ blockId: "b1", ctx: GONE, savedIdentity: null });
    await openPanel();
    expect(byTestId("machine-selection-not-remembered")?.textContent, "UNCHANGED elsewhere: an area with no saved identity still states the note").toBe("That machine was retired.");
  });
});
describe("the component follows its own identity writes", () => {
  it.each([
    ["an area that started with NO identity cannot be 'cleared' once it recorded one: refused, nothing cleared, nothing claimed saved", true],
    ["NEGATIVE CONTROL: an area that never recorded an identity can still clear its (preference-only) choice", false],
  ])("%s", async (_label, recorded) => {
    await mount({ blockId: "b1", savedIdentity: null });
    await openPanel();
    if (recorded) await pick("room-9");
    actions.clearMachineSelectionAction.mockClear();
    actions.rememberMachineSelectionAction.mockClear();
    await pick("");
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(recorded ? 1 : 0);
    if (recorded) {
      expect(actions.clearMachineSelectionAction).not.toHaveBeenCalled();
      expect(actions.rememberMachineSelectionAction).not.toHaveBeenCalled();
    }
    expect(/cannot be cleared/i.test(host!.textContent ?? "")).toBe(recorded);
  });
  it.each([
    ["the write's new block version reaches the host, and the held version goes out with the write", { ok: true, updatedAt: "v2" }, ["v2"]],
    ["NEGATIVE CONTROL: a write that returns no version (the block had changed elsewhere) hands the host nothing", { ok: true }, []],
  ])("%s", async (_label, reply, handed) => {
    actions.recordBlockMachineIdentityAction.mockResolvedValueOnce(reply as never);
    const onBlockVersion = vi.fn();
    await mount({ blockId: "b1", savedIdentity: LEGACY, blockVersion: "v1", onBlockVersion });
    await pick("room-9");
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledWith(
      expect.objectContaining({ blockId: "b1", expectedUpdatedAt: "v1" }),
    );
    expect(onBlockVersion.mock.calls.map((c) => c[0])).toEqual(handed);
  });
});
describe("a new area starts on the client's own last machine", () => {
  const LAST_NATIVE = { remembered: null, clientLastMachine: { deviceId: "room-9", modeKey: "galvanic", legacy: false } };
  it.each([
    ["the client's last machine outranks the remembered preference; the existing workflow is pre-chosen when that was the client's last", null, { remembered: { deviceId: "room-9", modeKey: "galvanic" }, clientLastMachine: { deviceId: null, modeKey: null, legacy: true } }, "legacy:xcell"],
    ["NEGATIVE CONTROL: a client with no last machine falls back to the remembered preference", null, { remembered: { deviceId: "room-9", modeKey: "galvanic" }, clientLastMachine: null }, "room-9"],
    ["a client's last native unit is pre-chosen over a different remembered one", null, LAST_NATIVE, "room-9"],
    ["the client's last machine is NOT pre-chosen on an existing (pre-0301) area", "b-old", LAST_NATIVE, ""],
  ])("%s", async (_label, blockId, ctx, expected) => {
    const load = await mount({ blockId, savedIdentity: null, onIdentityDraft: vi.fn(), onSettingDraft: vi.fn(), ctx });
    expect(load, "no request on mount (the charting paths stay quiet)").not.toHaveBeenCalled();
    await openPanel();
    expect(select().value).toBe(expected);
    expect(actions.recordBlockMachineIdentityAction).not.toHaveBeenCalled();
  });
});
describe("an existing area's reading entry reports its unsaved draft to the host", () => {
  const mountExisting = () => mount({ blockId: "b1", savedIdentity: SAVED });
  it("typing a value reports a draft; clearing it reports none", async () => {
    await mountExisting();
    const input = host!.querySelector<HTMLInputElement>(INPUTS);
    expect(input, "the entry's first field is mounted").not.toBeNull();
    expect(view.current.anyDraft).toBe(false);
    await type(input!, "120");
    expect(view.current.anyDraft).toBe(true);
    await type(input!, "");
    expect(view.current.anyDraft).toBe(false);
  });
  const refuse = () => actions.recordBlockMachineIdentityAction.mockResolvedValueOnce({ ok: false, error: "changed elsewhere" } as never);
  it.each([
    ["REFUSED 'Choose machine…'", () => undefined, () => pick(""), /cannot be cleared/i],
    ["THROWN identity write", () => {
      for (let i = 0; i < 3; i += 1) actions.recordBlockMachineIdentityAction.mockRejectedValueOnce(new Error("network") as never);
    }, async () => {
      await pick("legacy:xcell");
      await settle();
    }, /could not confirm/i],
    ["REFUSED mode change", refuse, () => clickMode("Second"), /changed elsewhere/],
    ["REFUSED pick of ANOTHER machine (stale tab)", refuse, () => pick([...select().options].map((o) => o.value).find((v) => v && v !== "room-9" && v !== "legacy:xcell") ?? "legacy:xcell"), /changed elsewhere/],
  ])("a %s leaves the panel on the saved machine and mode, keeps the typed readings in place (no unmount, no remount), and says so", async (_label, arrange, change, text) => {
    arrange();
    await mountExisting();
    const input = field();
    await type(input, "120");
    await change();
    expect(select().value).toBe("room-9");
    expect(field(), "the same field node is still mounted").toBe(input);
    expect(field().value).toBe("120");
    const active = [...host!.querySelectorAll('[data-testid="machine-mode-picker"] button')].map((b) => b.textContent);
    expect(active).toContain("Second");
    expect(host!.textContent).toMatch(text);
  });
  it.each([
    ["an ACKNOWLEDGED save whose refresh succeeds releases the draft and shows Saved with no note", SAVE_OK, true],
    ["NEGATIVE CONTROL: a REFUSED save keeps the draft (it is still unsaved)", { ok: false, code: "rejected", error: "Refused." }, false],
  ])("%s", async (_label, reply, saved) => {
    actions.recordSetupSubmissionAction.mockResolvedValue(reply as never);
    await mountExisting();
    await typeAll();
    expect(view.current.anyDraft).toBe(true);
    await saveEntry();
    expect(byTestId("machine-reading-saved") !== null, "the saved view is showing").toBe(saved);
    expect(byTestId("machine-saved-refresh-note")).toBeNull();
    expect(view.current.anyDraft).toBe(!saved);
    if (!saved) return;
    expect(byTestId<HTMLButtonElement>("machine-reading-record-change")!.disabled, "RC-1: after a SUCCESSFUL refresh a second capture can be started").toBe(false);
    await click("machine-reading-record-change");
    await typeAll(20);
    await saveEntry();
    expect(actions.recordSetupSubmissionAction).toHaveBeenCalledTimes(2);
  });
  it.each([
    ["FAILS", () => actions.readingsForBlockAction.mockResolvedValueOnce({ ok: false } as never)],
    ["THROWS", () => actions.readingsForBlockAction.mockRejectedValueOnce(new Error("network down") as never)],
  ])("after a CONFIRMED save a refresh that %s keeps 'Saved', adds the plain note, shows no access notice, and repeats nothing", async (_label, arrange) => {
    actions.recordSetupSubmissionAction.mockResolvedValueOnce(SAVE_OK);
    arrange();
    await mountExisting();
    await typeAll();
    await saveEntry();
    expect(byTestId("machine-reading-saved"), "the saved confirmation stays").not.toBeNull();
    expect(byTestId("machine-saved-refresh-note")?.textContent).toBe("Saved. The latest readings couldn't be refreshed; reload to see them.");
    expect(host!.textContent).not.toContain("could not be read just now");
    expect(byTestId("machine-access-refused")).toBeNull();
    expect(actions.readingsForBlockAction).toHaveBeenCalledTimes(1);
    expect(byTestId<HTMLButtonElement>("machine-reading-record-change")!.disabled, "RC-1: cannot start a second capture from stale readings").toBe(true);
    await click("machine-reading-record-change");
    expect(byTestId("machine-reading-save"), "no editable form opened").toBeNull();
    expect(actions.recordSetupSubmissionAction, "the save was not repeated, and no second save").toHaveBeenCalledTimes(1);
  });
  it("while an identity change is pending (identity landed, preference not yet) the old entry cannot submit; it works again once the change settles", async () => {
    actions.recordBlockMachineIdentityAction.mockResolvedValueOnce({ ok: true } as never);
    let settlePreference!: (v: unknown) => void;
    actions.rememberMachineSelectionAction.mockImplementationOnce((() => new Promise((r) => (settlePreference = r))) as never);
    await mountExisting();
    await typeAll();
    const input = field();
    const saveButton = () => byTestId<HTMLButtonElement>("machine-reading-save")!;
    expect(saveButton().disabled, "ready to save before the change").toBe(false);
    await clickMode("Second");
    expect(actions.recordBlockMachineIdentityAction, "the identity write has gone out").toHaveBeenCalledTimes(1);
    expect(saveButton().disabled, "held while the change is pending").toBe(true);
    await saveEntry();
    expect(actions.recordSetupSubmissionAction, "A's readings were NOT submitted under the new machine").not.toHaveBeenCalled();
    await act(async () => {
      settlePreference({ ok: true });
    });
    expect(byTestId("machine-reading-saved")).toBeNull();
    expect(actions.recordSetupSubmissionAction).not.toHaveBeenCalled();
    expect(byTestId("machine-reading-save"), "the entry for the new mode is mounted").not.toBeNull();
    expect(field(), "an ACKNOWLEDGED mode change remounts the entry for the new mode").not.toBe(input);
    expect(fields().every((el) => el.value === ""), "the new mode's entry starts empty, not carrying the old mode's draft").toBe(true);
  });
  const REFUSALS = {
    access: ["machine-access-refused", "Saved. You no longer have access to this treatment record, so its readings are not shown."],
    unavailable: ["machine-record-unavailable", "Saved. This treatment record could not be loaded just now; reload to try again."],
  } as const;
  it.each<["access" | "unavailable", boolean]>([
    ["access", false],
    ["unavailable", false],
    ["access", true],
    ["unavailable", true],
  ])("a DEFINITIVE '%s' refusal on the refresh (save answer first lost: %s) shows its own notice, leaves no readings or Saved view on screen, and clears every hold", async (refused, lostFirst) => {
    if (lostFirst) actions.recordSetupSubmissionAction.mockRejectedValueOnce(new Error("lost") as never);
    actions.recordSetupSubmissionAction.mockResolvedValueOnce(SAVE_OK);
    actions.readingsForBlockAction.mockResolvedValueOnce({ ok: false, refused } as never);
    await mountExisting();
    await typeAll();
    await saveEntry();
    if (lostFirst) {
      expect(view.current.anyUnresolved, "the lost answer held the host").toBe(true);
      expect(view.current.anyDraft).toBe(true);
      await saveEntry();
    }
    const [testid, text] = REFUSALS[refused];
    expect(byTestId(testid)?.textContent).toBe(text);
    expect(byTestId(REFUSALS[refused === "access" ? "unavailable" : "access"][0])).toBeNull();
    expect(byTestId("machine-reading-saved"), "the old entry is gone").toBeNull();
    expect(host!.querySelectorAll("input").length, "no reading field stays on screen").toBe(0);
    expect(byTestId("machine-saved-refresh-note"), "not the gentle note").toBeNull();
    expect(actions.recordSetupSubmissionAction, "the save was not repeated").toHaveBeenCalledTimes(lostFirst ? 2 : 1);
    expect(view.current.anyUnresolved, "the unresolved hold is released").toBe(false);
    expect(view.current.anyDraft, "the draft hold is released").toBe(false);
  });
  it("unmounting the wrapper by ANY path releases the holds", async () => {
    actions.recordSetupSubmissionAction.mockRejectedValueOnce(new Error("lost") as never);
    await mountExisting();
    await typeAll();
    await saveEntry();
    expect(view.current.anyUnresolved).toBe(true);
    await act(async () => root!.render(withRegistry(view, createElement("div"))));
    expect(view.current.anyUnresolved).toBe(false);
    expect(view.current.anyDraft).toBe(false);
  });
  it("REGRESSION: the host's Save and Cancel follow the registry's unresolved hold, which a refused refresh releases (see the DEFINITIVE refusal table)", async () => {
    const form = readFileSync(path.resolve(__dirname, "../../app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx"), "utf8");
    expect(form).toMatch(/const revisionUnresolved = draftRegistry\.view\.anyUnresolved;/);
    for (const testid of ["save-treatment-area", "cancel-treatment-area"]) {
      const at = form.indexOf(`data-testid="${testid}"`);
      expect(at, testid).toBeGreaterThan(0);
      expect(form.slice(Math.max(0, at - 1600), at + 200), `${testid} is disabled by revisionUnresolved`).toContain("revisionUnresolved ||");
    }
  });
});
describe("a saved area's machine write holds the host's Save while it is pending", () => {
  it.each([
    ["an acknowledged", { ok: true, updatedAt: "v2" }],
    ["a REFUSED", { ok: false, error: "changed elsewhere" }],
  ])("pending is reported true while %s write is in flight and false once it settles", async (_label, reply) => {
    let release!: (v: unknown) => void;
    actions.recordBlockMachineIdentityAction.mockImplementationOnce(
      () => new Promise((res) => { release = res; }) as never,
    );
    const onIdentityWritePending = vi.fn();
    await mount({ blockId: "b1", savedIdentity: LEGACY, blockVersion: "v1", onIdentityWritePending });
    await pick("room-9");
    expect(onIdentityWritePending).toHaveBeenLastCalledWith(true);
    await act(async () => release(reply));
    expect(onIdentityWritePending).toHaveBeenLastCalledWith(false);
  });
});
describe("a saved area that already holds xCell Pur readings takes no native machine", () => {
  const openIfClosed = async () => {
    if (byTestId("machine-first-open")) await openPanel();
  };
  const choose = async (value: string) => {
    await openIfClosed();
    return pick(value);
  };
  it.each([
    ["the native unit is listed but cannot be chosen, and the area says why", { blockId: "b1", savedIdentity: LEGACY }, true],
    ["NEGATIVE CONTROL: a NEW area (no block) is never locked, whatever the flag says", { blockId: null }, false],
  ])("%s", async (_label, props, locked) => {
    await mount({ ...props, legacyReadingsLocked: true });
    await openIfClosed();
    const options = [...select().options];
    expect(options.find((o) => o.value === "room-9")!.disabled).toBe(locked);
    expect(options.find((o) => o.value === "legacy:xcell")!.disabled).toBe(false);
    expect(byTestId("machine-native-locked") !== null).toBe(locked);
  });
  it.each([
    ["a native pick that gets through anyway (keyboard, script) is refused BEFORE anything is written", true, 0, "This area already has xCell Pur readings"],
    ["a DATABASE refusal (readings the page did not know about) is a reverted pick", false, 1, "already holds xCell Pur readings"],
  ])("%s: the selector does not move and nothing is remembered", async (_label, legacyReadingsLocked, writes, text) => {
    actions.recordBlockMachineIdentityAction.mockResolvedValueOnce({
      ok: false,
      error: "This area already holds xCell Pur readings; add a new area for another machine.",
    } as never);
    await mount({ blockId: "b1", savedIdentity: LEGACY, legacyReadingsLocked });
    const sel = await choose("room-9");
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(writes);
    expect(actions.rememberMachineSelectionAction).not.toHaveBeenCalled();
    expect(actions.recordSetupSubmissionAction).not.toHaveBeenCalled();
    expect(sel.value).toBe("legacy:xcell");
    expect(host!.textContent).toContain(text);
  });
  it.each([
    ["the same pick on an area WITHOUT legacy readings is written", LEGACY, false, "room-9", { deviceId: "room-9" }],
    ["choosing the existing workflow itself on a locked area is still written", { profileId: null, deviceId: null, modeKey: null }, true, "legacy:xcell", { profileId: "dectro-apilus:xcell", deviceId: null }],
  ])("NEGATIVE CONTROL: %s", async (_label, savedIdentity, legacyReadingsLocked, value, written) => {
    await mount({ blockId: "b1", savedIdentity, legacyReadingsLocked });
    await choose(value);
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledWith(
      expect.objectContaining({ blockId: "b1", ...written }),
    );
  });
  it.each([
    ["FAILS", () => actions.rememberMachineSelectionAction.mockResolvedValueOnce({ ok: false, error: "The preference did not save." } as never), "The preference did not save."],
    ["THROWS", () => actions.rememberMachineSelectionAction.mockRejectedValueOnce(new Error("network down") as never), "not remembered for your next visit"],
  ])("when the PREFERENCE write %s after the RECORD was written, the record stands and the panel keeps the pick, saying so", async (_label, arrange, text) => {
    arrange();
    await mount({ blockId: "b1", savedIdentity: LEGACY, legacyReadingsLocked: false });
    const sel = await choose("room-9");
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(1);
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledWith(expect.objectContaining({ blockId: "b1", deviceId: "room-9" }));
    expect(sel.value, "the area's own record was written, so the panel is on that machine").toBe("room-9");
    expect(host!.textContent).toContain(text);
  });
  it("NEGATIVE CONTROL: a throw from the RECORD itself (nothing committed) still does not leave the panel on the new machine", async () => {
    actions.recordBlockMachineIdentityAction.mockRejectedValueOnce(new Error("network down") as never);
    await mount({ blockId: "b1", savedIdentity: LEGACY, legacyReadingsLocked: false });
    const sel = await choose("room-9").catch(() => select());
    expect(actions.rememberMachineSelectionAction).not.toHaveBeenCalled();
    expect(sel.value).not.toBe("room-9");
  });
  it.each([
    ["a studio with xCell Pur history and no registered native unit can still choose xCell: the selector is ENABLED (it used to be disabled)", {}, false],
    ["NEGATIVE CONTROL: with no unit and no history the selector stays disabled", { legacyMachine: null }, true],
  ])("%s", async (_label, ctx, disabled) => {
    await mount({ blockId: null, ctx: { devices: [], ...ctx } });
    if (byTestId("machine-first-open")) await openPanel();
    expect(select().disabled).toBe(disabled);
    if (!disabled) expect([...select().options].map((o) => o.value)).toContain("legacy:xcell");
  });
});
describe("the panel cannot be opened while a create is unresolved", () => {
  it.each([
    ["'Choose machine' is disabled while the host's draft is frozen, and a click neither loads the panel nor reports any identity draft (the retry keeps its identity)", true],
    ["NEGATIVE CONTROL: it is enabled otherwise", false],
  ])("%s", async (_label, frozen) => {
    const onIdentityDraft = vi.fn();
    const load = await mount({ blockId: null, settingDraftFrozen: frozen, onIdentityDraft, onSettingDraft: vi.fn() });
    expect(byTestId<HTMLButtonElement>("machine-first-open")!.disabled).toBe(frozen);
    if (!frozen) return;
    await openPanel();
    expect(load).not.toHaveBeenCalled();
    expect(onIdentityDraft).not.toHaveBeenCalled();
    expect(byTestId("machine-select")).toBeNull();
  });
});
describe("a lost identity-write answer is recovered by its key", () => {
  beforeEach(settleAndClear);
  const pickSettled = async (value: string) => {
    await pick(value);
    await settle();
  };
  const unknown = { ok: false, code: "unknown", error: "We could not confirm that your machine choice was saved." };
  const queue = (...replies: unknown[]) => {
    for (const r of replies) actions.recordBlockMachineIdentityAction.mockResolvedValueOnce(r as never);
  };
  const calls = () => (actions.recordBlockMachineIdentityAction.mock.calls as unknown as [{ idempotencyKey: string; expectedUpdatedAt: string | null }][]).map((c) => c[0]);
  const keysOf = () => calls().map((c) => c.idempotencyKey);
  const settledB = { ok: true, reused: true, updatedAt: "v2-own", identity: LEGACY };
  const REAL_NATIVE = (modeKey: string) => ({ ...SAVED, modeKey });
  const SETTLED_DIFFERENT = /already settled as a different machine/i;
  const shown = () => select().value;
  const mountSaved = (savedIdentity: unknown, onBlockVersion: unknown = vi.fn()) => mount({ blockId: "b1", savedIdentity, blockVersion: "v1", onBlockVersion });
  it("(a) commit, lose the answer, recover: the panel shows the saved machine, the host holds the stored version, the key is reused, and nothing else is touched", async () => {
    queue(unknown, { ok: true, reused: true, updatedAt: "v2-own", identity: SAVED });
    const onBlockVersion = vi.fn();
    await mountSaved(LEGACY, onBlockVersion);
    expect(view.current.anyDraft, "nothing is typed").toBe(false);
    await pickSettled("room-9");
    const keys = keysOf();
    expect(keys).toHaveLength(2);
    expect(keys[1], "the retry reuses the pick's key").toBe(keys[0]);
    expect(calls()[1]).toMatchObject({ expectedUpdatedAt: "v1" });
    expect(onBlockVersion).toHaveBeenCalledTimes(1);
    expect(onBlockVersion).toHaveBeenCalledWith("v2-own");
    expect(shown()).toBe("room-9");
    expect(host!.textContent).not.toMatch(/could not confirm|did not save/i);
    expect(view.current.anyDraft, "the recovery does not invent a draft hold").toBe(false);
    expect(actions.recordSetupSubmissionAction).not.toHaveBeenCalled();
  });
  it("an unconfirmed pick after every replay keeps the panel on the saved machine, says so, and asking again REUSES the key and settles it", async () => {
    queue(unknown, unknown, unknown, settledB);
    const onBlockVersion = vi.fn();
    await mountSaved(SAVED, onBlockVersion);
    await pickSettled("legacy:xcell");
    expect(host!.textContent).toMatch(/could not confirm/i);
    expect(host!.textContent).toMatch(/last one confirmed/i);
    expect(host!.textContent).toMatch(/reload the page/i);
    expect(onBlockVersion).not.toHaveBeenCalled();
    await pickSettled("legacy:xcell");
    const keys = keysOf();
    expect(keys).toHaveLength(4);
    expect(new Set(keys).size, "one key for the whole pick").toBe(1);
    expect(onBlockVersion).toHaveBeenCalledWith("v2-own");
  });
  it("NEGATIVE CONTROL: a definitive refusal releases the key, so the next pick is a NEW write with a new key", async () => {
    queue({ ok: false, code: "rejected", error: "changed elsewhere" }, { ok: true, updatedAt: "v2", identity: SAVED });
    await mountSaved(LEGACY);
    await pickSettled("room-9");
    await pickSettled("room-9");
    const keys = keysOf();
    expect(keys).toHaveLength(2);
    expect(keys[1]).not.toBe(keys[0]);
  });
  it("(b) a lost readings answer: the version in a REUSED reply is handed to the host (the stored one)", async () => {
    actions.recordSetupSubmissionAction.mockResolvedValueOnce({ ok: true, reused: true, captures: 1, written: 1, updatedAt: "v2-own" } as never);
    const load = await mount({ blockId: "b1", savedIdentity: SAVED, blockVersion: "v1", onBlockVersion: vi.fn() });
    expect(load).toHaveBeenCalled();
    const src = readFileSync(path.join(process.cwd(), "components/machines/machine-first-setup-connected.tsx"), "utf8");
    expect(src).toMatch(/if \(out\.ok && out\.updatedAt\) onBlockVersion\?\.\(out\.updatedAt\)/);
  });
  async function lostThenPickC(...afterB: unknown[]) {
    queue(unknown, unknown, unknown, settledB, ...afterB);
    let rerender: (v: string) => void = () => undefined;
    const onBlockVersion = vi.fn((v: string) => rerender(v));
    await mountSaved(SAVED, onBlockVersion);
    rerender = (v) =>
      act(() => {
        root!.render(
          connectedEl({ ...EXISTING, load: vi.fn(async () => CTX), blockVersion: v, onBlockVersion }),
        );
      }) as unknown as void;
    await pickSettled("legacy:xcell");
    await pickSettled("room-9");
    return onBlockVersion;
  }
  it("A->B lost, pick C, C REFUSED: the panel shows B (not A), holds B's version, says why, and the next save is written against B's version", async () => {
    const onBlockVersion = await lostThenPickC({ ok: false, code: "rejected", error: "That machine was retired." });
    expect(shown(), "the confirmed identity is B").toBe("legacy:xcell");
    expect(host!.textContent).toMatch(/retired/i);
    expect(onBlockVersion).toHaveBeenLastCalledWith("v2-own");
    queue({ ok: true, updatedAt: "v3", identity: SAVED });
    await pickSettled("room-9");
    expect(calls().at(-1)!.expectedUpdatedAt).toBe("v2-own");
    expect(shown()).toBe("room-9");
  });
  it("A->B lost, pick C, C itself UNCONFIRMED: the panel still shows B, the machine already confirmed", async () => {
    const onBlockVersion = await lostThenPickC(unknown, unknown, unknown);
    expect(onBlockVersion).toHaveBeenCalledWith("v2-own");
    expect(shown()).toBe("legacy:xcell");
  });
  it.each([
    ["REALISTIC REPLY: a native unit change succeeds, says nothing about a different machine, and remembers the unit once", LEGACY, REAL_NATIVE("galvanic"), () => pickSettled("room-9"), false, "room-9", { deviceId: "room-9" }],
    ["REALISTIC REPLY: a native MODE change succeeds, says nothing about a different machine, and remembers the mode once", SAVED, REAL_NATIVE("second"), () => click("machine-mode-second"), false, "room-9", { deviceId: "room-9", modeKey: "second" }],
    ["a GENUINELY different settled identity still shows the message, shows what is saved, and does not remember the unasked unit", LEGACY, LEGACY, () => pickSettled("room-9"), true, "legacy:xcell", null],
    ["a different MODE of the same unit is also a different settled identity", SAVED, REAL_NATIVE("galvanic"), () => click("machine-mode-second"), true, "room-9", null],
  ])("%s", async (_label, savedIdentity, identity, change, differs, expected, remembered) => {
    queue({ ok: true, updatedAt: "v2", identity });
    await mountSaved(savedIdentity);
    await change();
    expect(SETTLED_DIFFERENT.test(host!.textContent ?? "")).toBe(differs);
    expect(shown()).toBe(expected);
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(1);
    expect(actions.rememberMachineSelectionAction).toHaveBeenCalledTimes(remembered ? 1 : 0);
    if (remembered) expect(actions.rememberMachineSelectionAction).toHaveBeenCalledWith(expect.objectContaining(remembered));
  });
  it("a DIFFERENT pick while an earlier one is unconfirmed first settles the earlier one by its own key, writes against the version that returns, and (REALISTIC REPLY) succeeds with no message", async () => {
    await lostThenPickC({ ok: true, updatedAt: "v3", identity: REAL_NATIVE("galvanic") });
    const c = calls();
    expect(c).toHaveLength(5);
    expect(c[3].idempotencyKey, "the earlier pick is settled by its own key").toBe(c[0].idempotencyKey);
    expect(c[4].idempotencyKey).not.toBe(c[0].idempotencyKey);
    expect(c[4].expectedUpdatedAt, "the new pick goes against the version the earlier write produced").toBe("v2-own");
    expect(host!.textContent).not.toMatch(SETTLED_DIFFERENT);
    expect(shown()).toBe("room-9");
    expect(actions.rememberMachineSelectionAction).toHaveBeenCalledTimes(1);
  });
  it("a refused unit/mode pick shows the action's clear copy and leaves the panel on the saved machine, never on the refused one", async () => {
    const COPY = "That machine does not offer that mode. Choose the machine and mode again. Nothing was saved.";
    queue({ ok: false, code: "rejected", error: COPY });
    await mountSaved(SAVED);
    await pickSettled("legacy:xcell");
    expect(host!.textContent).toContain(COPY);
    expect(shown()).toBe("room-9");
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(1);
  });
});
describe("an unrelated draft field survives each lost-answer recovery, and the next save then succeeds", () => {
  const note = () => byTestId<HTMLInputElement>("host-note")!;
  const held = () => byTestId("host-held-version")!.textContent;
  async function mountHost() {
    function HostForm() {
      const [text, setText] = useState("");
      const [version, setVersion] = useState<string>("v1");
      return createElement(
        "div",
        null,
        createElement("input", { "data-testid": "host-note", type: "text", "aria-label": "note", value: text, onChange: (e: { target: { value: string } }) => setText(e.target.value) }),
        createElement("span", { "data-testid": "host-held-version" }, version),
        connectedEl({ ...EXISTING, load: vi.fn(async () => ({ ...CTX })), blockVersion: version, onBlockVersion: setVersion }),
      );
    }
    await renderRoot(createElement(HostForm));
  }
  const typeReadings = async () => {
    for (const [i, el] of [...host!.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"], input[type="number"]')].entries()) await type(el, String(10 + i));
  };
  const changeMode = async () => {
    await clickMode("Second");
    await settle();
  };
  beforeEach(settleAndClear);
  it("LOST IDENTITY ANSWER: the host's note holds the same value, the host holds the STORED version, and the next save goes out with it and succeeds", async () => {
    actions.recordBlockMachineIdentityAction
      .mockResolvedValueOnce({ ok: false, code: "unknown", error: "We could not confirm that your machine choice was saved." } as never)
      .mockResolvedValueOnce({ ok: true, reused: true, updatedAt: "v2-own", identity: SAVED } as never);
    actions.recordSetupSubmissionAction.mockResolvedValue({ ok: true, submissionId: "sub-n", captures: 1, written: 2, reused: false, updatedAt: "v3" } as never);
    await mountHost();
    await type(note(), "keep this note exactly");
    expect(held()).toBe("v1");
    await changeMode();
    expect(note().value, "the unrelated field holds the SAME value after the recovery").toBe("keep this note exactly");
    expect(held(), "the host adopted the version the lost write produced").toBe("v2-own");
    expect(host!.textContent).not.toMatch(/could not confirm|did not save/i);
    await typeReadings();
    await saveEntry();
    expect(actions.recordSetupSubmissionAction).toHaveBeenCalledTimes(1);
    expect((actions.recordSetupSubmissionAction.mock.calls as unknown as unknown[][])[0][0]).toMatchObject({ expectedUpdatedAt: "v2-own" });
    expect(byTestId("machine-reading-saved"), "the next save succeeded").not.toBeNull();
    expect(note().value).toBe("keep this note exactly");
    expect(held()).toBe("v3");
  });
  it("LOST READINGS ANSWER: the host's note holds the same value, the host holds the STORED version from the replay, and the next write goes out with it and succeeds", async () => {
    actions.recordSetupSubmissionAction
      .mockResolvedValueOnce({ ok: false, code: "unknown", error: "no answer" } as never)
      .mockResolvedValueOnce({ ok: true, submissionId: "sub-1", captures: 1, written: 2, reused: true, updatedAt: "v2-own" } as never);
    actions.recordBlockMachineIdentityAction.mockResolvedValue({ ok: true, updatedAt: "v3", identity: SAVED } as never);
    await mountHost();
    await type(note(), "another unrelated draft");
    await typeReadings();
    await saveEntry();
    expect(held(), "nothing is adopted from an unknown answer").toBe("v1");
    expect(note().value).toBe("another unrelated draft");
    await saveEntry();
    const keys = (actions.recordSetupSubmissionAction.mock.calls as unknown as [{ idempotencyKey: string }][]).map((c) => c[0].idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[1], "the retry reuses the save's key").toBe(keys[0]);
    expect(note().value, "the unrelated field holds the SAME value after the recovery").toBe("another unrelated draft");
    expect(held(), "the host adopted the version the lost submission produced").toBe("v2-own");
    await changeMode();
    expect(actions.recordBlockMachineIdentityAction).toHaveBeenCalledTimes(1);
    expect((actions.recordBlockMachineIdentityAction.mock.calls as unknown as unknown[][])[0][0]).toMatchObject({ expectedUpdatedAt: "v2-own" });
    expect(held(), "the next write succeeded").toBe("v3");
    expect(note().value).toBe("another unrelated draft");
  });
  it("NEGATIVE CONTROL: a refusal (stale) after the recovery adopts nothing and the unrelated field still holds its value", async () => {
    actions.recordBlockMachineIdentityAction.mockResolvedValueOnce({ ok: false, code: "rejected", error: "This settings block was changed elsewhere. Reload." } as never);
    await mountHost();
    await type(note(), "still here");
    await changeMode();
    expect(held()).toBe("v1");
    expect(note().value).toBe("still here");
    expect(host!.textContent).toMatch(/changed elsewhere/i);
  });
});
describe("an in-session remount of the entry is seeded from the snapshot the post-save refresh installed", () => {
  const GROUPS_PROFILE: MachineProfile = {
    ...PROFILE,
    profileId: "fixture:groups",
    channels: { count: 2, nativeLabel: "Channel", associationRequired: false, supportsDistinctSettingGroups: true, verification: "device-confirmed", evidence: ["p"] },
  };
  const GROUPS_CTX = { devices: [{ ...DEVICE, profileId: "fixture:groups" }], catalogue: [GROUPS_PROFILE], recordedSetup: [] };
  const GROUPS_SAVED = { ...SAVED, profileId: "fixture:groups" };
  const reading = (groupKey: string, fieldKey: string, value: number) => ({
    blockId: "b1",
    captureId: "cap-1",
    revision: 1,
    deviceId: "room-9",
    profileId: "fixture:groups",
    profileVersion: 1,
    modeKey: "galvanic",
    groupKey,
    channels: [groupKey === "g1" ? 1 : 2],
    stageKey: null,
    fieldKey,
    value: { kind: "value", value },
    nativeUnit: fieldKey === "current" ? "µA" : "s",
    decimals: fieldKey === "current" ? 0 : 1,
    observationSource: null,
    recordedAt: "2026-11-11T10:00:00Z",
  });
  const VALUES = { "g1-current": 111, "g1-duration": 300.5, "g2-current": 222, "g2-duration": 300.5 };
  const groupsShown = () => ["g1", "g2"].map((g) => byTestId(`setting-group-${g}`) !== null);
  async function saveTwoGroups() {
    actions.recordSetupSubmissionAction.mockResolvedValueOnce({ ok: true, submissionId: "sub-1", captures: 1, written: 4, reused: false } as never);
    actions.readingsForBlockAction.mockResolvedValue({ ok: true, readings: Object.entries(VALUES).map(([k, v]) => reading(k.slice(0, 2), k.slice(3), v)), unitNames: {} } as never);
    actions.recordBlockMachineIdentityAction.mockResolvedValue({ ok: true, updatedAt: "v2" } as never);
    await mount({ blockId: "b1", savedIdentity: GROUPS_SAVED, ctx: GROUPS_CTX });
    await click("setting-group-add");
    expect(groupsShown(), "the form offers two groups before the save").toEqual([true, true]);
    for (const [k, v] of Object.entries(VALUES)) await type(byTestId<HTMLInputElement>(`reading-${k}`)!, String(v));
    await saveEntry();
    expect(byTestId("machine-reading-saved"), "the save is confirmed").not.toBeNull();
  }
  it.each([
    ["T2 (step 9's half): 'Record a setting change' right after the save", () => click("machine-reading-record-change")],
    ["T1 (step 11's half): a mode change and back, remounting the entry IN SESSION with no reload,", async () => {
      await clickMode("Second");
      await clickMode("Galvanic");
    }],
  ])("%s offers BOTH groups, because the refresh replaced the snapshot the entry is seeded from", async (_label, reopen) => {
    await saveTwoGroups();
    await reopen();
    expect(byTestId("machine-reading-entry"), "the entry is mounted afresh").not.toBeNull();
    expect(groupsShown(), "both recorded groups are back; a stale snapshot would offer one fresh g1").toEqual([true, true]);
  });
  it("NEGATIVE CONTROL: with nothing recorded (a snapshot that was never refreshed) the remounted entry offers only ONE group", async () => {
    actions.recordBlockMachineIdentityAction.mockResolvedValue({ ok: true, updatedAt: "v2" } as never);
    await mount({ blockId: "b1", savedIdentity: GROUPS_SAVED, ctx: GROUPS_CTX });
    await clickMode("Second");
    await clickMode("Galvanic");
    expect(groupsShown()).toEqual([true, false]);
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => nav,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
const blockActions = vi.hoisted(() => ({ updateTreatmentAreaWithEntryAction: vi.fn(), createTreatmentAreaWithEntryAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", () => blockActions);
const convert = vi.hoisted(() => ({ convertAreaToMultiplexAction: vi.fn(), areaPhotoCountAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions", () => convert);
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  lookupAreaCreateClaimAction: vi.fn(async () => ({ ok: true, status: "absent" })),
  recordSetupSubmissionAction: vi.fn(async () => ({ ok: true })),
  readingsForBlockAction: vi.fn(async () => ({ ok: true, readings: [], unitNames: {} })),
  recordBlockMachineIdentityAction: vi.fn(async () => ({ ok: true })),
  rememberMachineSelectionAction: vi.fn(async () => ({ ok: true })),
  clearMachineSelectionAction: vi.fn(async () => ({ ok: true })),
}));
const panel = vi.hoisted(() => ({ fail: false, hold: false, release: null as null | (() => void), unit: "unit-pur", route: null as null | { deviceId: string }, props: null as null | Record<string, (...a: unknown[]) => unknown> & Record<string, unknown> }));
vi.mock("@/components/machines/machine-first-setup-connected", async () => {
  const { createElement, useEffect } = await import("react");
  return {
    MachineFirstSetupConnected: (p: Record<string, (...a: unknown[]) => unknown> & Record<string, unknown>) => {
      panel.props = p;
      const req = p.multiplexRequest as unknown as { seq: number; want: boolean } | null;
      useEffect(() => {
        if (!req) return;
        if (req.want && panel.fail) {
          (p.onMultiplexSettled as (t: number, r: string) => void)(req.seq, "error");
          return;
        }
        if (req.want) {
          const settle = () => {
            if (panel.route) (p.onMultiplexRoute as (r: { deviceId: string }) => void)(panel.route);
            (p.onIdentityDraft as ((c: unknown, e: boolean) => void) | undefined)?.({ deviceId: panel.unit, modeKey: "multiplex", profileId: null }, true);
            (p.onKindChange as (k: string) => void)("native");
            (p.onMultiplexSettled as (t: number, r: string) => void)(req.seq, "ok");
            (p.onMultiplexOutcome as (t: number, o: string) => void)(req.seq, "applied");
          };
          if (panel.hold) panel.release = settle;
          else settle();
        } else {
          (p.onIdentityDraft as ((c: unknown, e: boolean) => void) | undefined)?.(null, true);
          (p.onKindChange as (k: string) => void)("legacy");
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [req?.seq]);
      return createElement("div", { "data-testid": "stand-in-panel", "data-convert": String(p.convertFromLegacy), "data-has-draft-hook": String(Boolean(p.onSettingDraft)) });
    },
  };
});
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingVisitSaveProvider } = await import("@/components/charting-visit-save");
const { ChartingVisitDraftProvider } = await import("@/components/charting-visit-draft");
const { legacyReadingRows, multiplexConvertKey, MULTIPLEX_CONVERT_UNKNOWN, MULTIPLEX_CONVERT_NEW_AREA_REMOVED, pendingMultiplexConversions, convertClaimOldId, pairsWith } = await import("@/lib/machines/multiplex-convert");
const { isCanonicalRetryKey } = await import("@/lib/machines/retry-key");
const { MULTIPLEX_LOAD_FAILED_MESSAGE } = await import("@/lib/machines/multiplex-load");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const BASE = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: "thermo", apilus_modality: "Picoflash", energy_level: 10, minutes_performed: null,
  machine_frequency: "13.56 MHz", primary_area: "Chin", side: "left", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null,
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
const READINGS = { id: "e1", thermolysis_intensity_percent: 40, thermolysis_duration_seconds: 2, pulse_count: 2, comments: "first note", hairs_treated: 12 };
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
beforeEach(() => { vi.clearAllMocks(); panel.props = null; panel.fail = false; panel.hold = false; panel.release = null; panel.unit = "unit-pur"; panel.route = null; convert.convertAreaToMultiplexAction.mockResolvedValue({ ok: true, newBlockId: "n1" }); });
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });
async function mount(block: Record<string, unknown> | null, firstEntry: Record<string, unknown> | null = null, offer: { deviceId: string } | null = { deviceId: "unit-pur" }) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(ChartingVisitDraftProvider, null,
        createElement(ChartingVisitSaveProvider, null,
          createElement(BlockSetupForm, {
            sessionId: "s1", clientId: "c1", previousBlock: null, block: block as never, firstEntry: firstEntry as never,
            initialAreas: [{ area: "Chin", side: "left" }] as never, defaultMachineFrequency: null, onCancel: () => undefined,
            multiplexOffer: block ? null : offer,
            multiplexConvertOffer: block ? offer : null,
          } as never)),
      ),
    ),
  );
}
const select = () => host!.querySelector<HTMLSelectElement>('[data-testid="modality-select"]')!;
const optionValues = () => Array.from(select().querySelectorAll("option")).map((o) => o.value);
const switching = () => (panel.props!.convertFromLegacy as unknown) === true && select().value === "Multiplex";
const save = () => host!.querySelector<HTMLButtonElement>('[data-testid="save-treatment-area"]')!;
const notes = () => host!.querySelector<HTMLTextAreaElement>("textarea")!;
async function choose(value: string) {
  await act(async () => {
    select().value = value;
    select().dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function typeNotes(text: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(notes(), text);
    notes().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const SETTING = { groups: [{ groupKey: null, newGroupRef: "g1", channels: [], readings: [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 717 }, observationSource: "machine-displayed" }] }], blocking: null, identity: { deviceId: "unit-pur", profileId: "dectro-apilus:xcell-pur", profileVersion: 1, modeKey: "multiplex" } };
async function enterReadings() { await act(async () => { (panel.props!.onSettingDraft as (d: unknown) => void)(SETTING); }); }
async function press(el: HTMLElement) { await act(async () => { el.click(); }); }
describe("a saved legacy area: MultiPlex swaps the form in place, with no panel and no write", () => {
  it("BEFORE MultiPlex is chosen a legacy area has the ordinary SAVED-AREA panel (block id, no create-mode draft, no convert flag); choosing flips it; switching back restores it", async () => {
    await mount(BASE, READINGS);
    expect(panel.props!.blockId).toBe("b1");
    expect(panel.props!.convertFromLegacy, "the saved-area panel records a legacy model at once and refuses a native pick, as before HON-8").toBe(false);
    expect(panel.props!.onSettingDraft).toBeUndefined();
    expect(switching()).toBe(false);
    await choose("Multiplex");
    expect(panel.props!.convertFromLegacy).toBe(true);
    expect(typeof panel.props!.onSettingDraft).toBe("function");
    await choose("Picoflash");
    expect(panel.props!.convertFromLegacy).toBe(false);
    expect(panel.props!.onSettingDraft).toBeUndefined();
    expect(panel.props!.holdAutoSelect, "the remounted saved-area panel must not auto-select the machine the choice just remembered").toBe(true);
  });
  it("a saved area whose Modality ALREADY says MultiPlex (label only) starts the MultiPlex load on open: no change event is needed, and Save converts it", async () => {
    await mount({ ...BASE, apilus_modality: "Multiplex" }, READINGS);
    expect(panel.props!.convertFromLegacy, "convert mode starts from eligibility, not from a load phase that begins off").toBe(true);
    expect(switching()).toBe(true);
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
  });
  it("choosing MultiPlex shows the MultiPlex route at once, opens no confirmation panel and calls nothing", async () => {
    await mount(BASE, READINGS);
    expect(optionValues()).toContain("Multiplex");
    await choose("Multiplex");
    expect(select().value).toBe("Multiplex");
    expect(host!.querySelector('[data-testid="multiplex-convert-panel"]')).toBeNull();
    expect(host!.textContent).not.toMatch(/Switch this area to MultiPlex\?/);
    expect(switching()).toBe(true);
    expect(host!.querySelector('[data-testid="multiplex-inplace-summary"]'), "no warning block: the fields appear and Save does the switch").toBeNull();
    expect(host!.textContent, "no switch warning text").not.toMatch(/Saving switches this area|Until you save, nothing changes|earlier readings stay in this visit's history/);
    expect(panel.props!.convertFromLegacy, "the panel runs in new-area mode so the readings fields appear in place").toBe(true);
    expect(typeof panel.props!.onSettingDraft).toBe("function");
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(blockActions.createTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  });
  it("switching back restores the original fields and what was typed; nothing was written", async () => {
    await mount(BASE, READINGS);
    const numbers = () => Array.from(host!.querySelectorAll<HTMLInputElement>('input[type="number"]')).map((i) => i.value);
    expect(numbers()).toContain("2");
    await choose("Multiplex");
    expect(host!.textContent, "the legacy thermolysis fields are gone while MultiPlex is chosen").not.toMatch(/Thermolysis duration/);
    await choose("Picoflash");
    expect(select().value).toBe("Picoflash");
    expect(switching()).toBe(false);
    expect(host!.textContent).toMatch(/Thermolysis duration/);
    expect(numbers(), "the original values are back exactly").toContain("2");
    expect(numbers()).toContain("40");
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  });
  it("(b) notes edited, then MultiPlex, back, MultiPlex again: the edit is held, and Save sends it ONCE on the one conversion", async () => {
    await mount(BASE, READINGS);
    await typeNotes("edited note");
    await choose("Multiplex");
    expect(notes().value).toBe("edited note");
    await choose("Picoflash");
    expect(notes().value).toBe("edited note");
    await choose("Multiplex");
    expect(notes().value).toBe("edited note");
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    const call = convert.convertAreaToMultiplexAction.mock.calls[0]![0];
    expect(call.blockId).toBe("b1");
    expect(call.multiplexDeviceId).toBe("unit-pur");
    expect(call.shared.readings.comments).toBe("edited note");
    expect(call.initialSetup.groups).toHaveLength(1);
    expect(call.initialSetup.machineId).toBe("unit-pur");
    expect(blockActions.updateTreatmentAreaWithEntryAction, "the ordinary edit never also runs").not.toHaveBeenCalled();
    expect(blockActions.createTreatmentAreaWithEntryAction, "the form never creates by itself: the one convert action does").not.toHaveBeenCalled();
  });
  it("Save with MultiPlex chosen converts once and refreshes; the form closes", async () => {
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(nav.refresh).toHaveBeenCalled();
  });
  it("Save without MultiPlex is the ordinary edit, unchanged (the convert action is never called)", async () => {
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    await mount(BASE, READINGS);
    await typeNotes("only a note");
    await press(save());
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
  });
  it("a refusal is shown and the draft is kept; Save again calls the same action again (the key is derived on the server)", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: "Could not switch this area to MultiPlex. Nothing was changed. Try again." });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(host!.textContent).toMatch(/Nothing was changed/);
    expect(switching()).toBe(true);
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(2);
    expect(convert.convertAreaToMultiplexAction.mock.calls[1]![0]).toEqual(convert.convertAreaToMultiplexAction.mock.calls[0]![0]);
  });
  it("a lost answer does not claim success, freezes the draft, and Save again repeats the SAME request", async () => {
    convert.convertAreaToMultiplexAction.mockRejectedValueOnce(new Error("network"));
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(host!.textContent).toContain(MULTIPLEX_CONVERT_UNKNOWN);
    expect(nav.refresh).not.toHaveBeenCalled();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(2);
    expect(convert.convertAreaToMultiplexAction.mock.calls[1]![0]).toEqual(convert.convertAreaToMultiplexAction.mock.calls[0]![0]);
    expect(nav.refresh).toHaveBeenCalled();
  });
  it("an unfinished retire (partial) holds the draft and a second Save finishes it without a second area", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: "The MultiPlex area was made, but the earlier area could not be removed yet. Press Save again to finish; it will not make a second area.", partial: true });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(host!.textContent).toMatch(/Press Save again to finish/);
    expect(nav.refresh).not.toHaveBeenCalled();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(2);
    expect(nav.refresh).toHaveBeenCalled();
  });
  it("after the earlier new area was deleted, Save again sends the same request (the server derives the fresh key)", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: MULTIPLEX_CONVERT_NEW_AREA_REMOVED });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(host!.textContent).toContain("was removed");
    await press(save());
    expect(convert.convertAreaToMultiplexAction.mock.calls[1]![0]).toEqual(convert.convertAreaToMultiplexAction.mock.calls[0]![0]);
  });
  it("a late pass (another tab added one, so the retire is refused) shows the genuine changed-elsewhere error; nothing is claimed saved and the draft stays", async () => {
    const CHANGED = "This area changed elsewhere. Reload, then make changes in the new MultiPlex area.";
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: CHANGED });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await typeNotes("kept after the refusal");
    await enterReadings();
    await press(save());
    expect(host!.textContent).toContain(CHANGED);
    expect(host!.querySelector('[data-testid="multiplex-convert-notice"]'), "no set-aside notice: no pass was voided").toBeNull();
    expect(nav.refresh, "the form is not closed away as if saved").not.toHaveBeenCalled();
    expect(notes().value).toBe("kept after the refusal");
    expect(select().value).toBe("Multiplex");
  });
  it("an area with readings but nothing typed in the MultiPlex fields is converted with identity only (initialSetup null)", async () => {
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction.mock.calls[0]![0].initialSetup).toBeNull();
  });
  it("sends the version the form loaded, so a stale switch is refused like a stale edit", async () => {
    await mount({ ...BASE, updated_at: "2026-06-01T10:00:00.000Z" } as never, READINGS);
    await choose("Multiplex");
    await press(save());
    expect(convert.convertAreaToMultiplexAction.mock.calls[0]![0].expectedUpdatedAt).toBe("2026-06-01T10:00:00.000Z");
  });
  it("sends the passes the form OPENED with: a page refresh that drops or adds one never re-approves the draft's older readings", async () => {
    const form = (livePassIds: string[]) =>
      createElement(ChartingVisitDraftProvider, null, createElement(ChartingVisitSaveProvider, null, createElement(BlockSetupForm, {
        sessionId: "s1", clientId: "c1", previousBlock: null, block: BASE, firstEntry: READINGS, livePassIds,
        initialAreas: [{ area: "Chin", side: "left" }], defaultMachineFrequency: null, onCancel: () => undefined,
        multiplexOffer: null, multiplexConvertOffer: { deviceId: "unit-pur" },
      } as never)));
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(form(["e1", "e2"])));
    await choose("Multiplex");
    await enterReadings();
    await act(async () => root!.render(form(["e2", "e3"])));
    await press(save());
    const sent = convert.convertAreaToMultiplexAction.mock.calls[0]![0];
    expect(sent.shared.readings.comments, "the draft still holds the first pass's note").toBe("first note");
    expect(sent.legacyPassIds).toEqual(["e1", "e2"]);
  });
  it("a conversion mints NO create key and writes nothing to the URL (the next Add area shows no false recovery prompt)", async () => {
    const sync = vi.spyOn(window.history, "replaceState");
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    sync.mockClear();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls.filter((c) => String(c[2] ?? "").includes("area_op"))).toHaveLength(0);
    expect(window.location.search).not.toContain("area_op");
    sync.mockRestore();
  });
});
describe("a form open on MultiPlex only because the saved label says so", () => {
  const LABEL = { ...BASE, apilus_modality: "Multiplex" };
  const retry = () => host!.querySelector('[data-testid="multiplex-label-retry"]');
  it("an unrelated edit alone is the ORDINARY edit: no conversion, and the saved label and legacy values are written back unchanged", async () => {
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    await mount(LABEL, READINGS);
    expect(switching()).toBe(true);
    await typeNotes("only a note");
    await press(save());
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0]![0]).toMatchObject({ apilusModality: "Multiplex", mode: "thermo", energyLevel: 10 });
  });
  it("a MultiPlex reading entered makes Save the conversion", async () => {
    await mount(LABEL, READINGS);
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  });
  it("when the MultiPlex load FAILS the form offers Retry and an ordinary Save still goes through; Retry loads it", async () => {
    panel.fail = true;
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    await mount(LABEL, READINGS);
    expect(retry(), "the failure is shown with a way out").not.toBeNull();
    await press(save());
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    panel.fail = false;
    await press(retry()!.querySelector("button")!);
    expect(retry()).toBeNull();
    expect(switching()).toBe(true);
  });
  it("an explicit Modality choice ends the label-only state: choosing MultiPlex again and saving converts even with no reading entered", async () => {
    await mount(LABEL, READINGS);
    await choose("Picoflash");
    await choose("Multiplex");
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
  });
  it("Codex P2 4800139112: after a PARTIAL conversion (replacement made, retire failed), clearing every reading and saving again stays on the conversion path; the earlier area is never edited", async () => {
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    convert.convertAreaToMultiplexAction
      .mockResolvedValueOnce({ ok: false, error: "The MultiPlex area was made, but the earlier area could not be removed yet.", partial: true, replacementToken: "tok-1" })
      .mockResolvedValue({ ok: false, error: "Readings cannot be removed here." });
    await mount(LABEL, READINGS);
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    await act(async () => { (panel.props!.onSettingDraft as (d: unknown) => void)(null); });
    await press(save());
    expect(blockActions.updateTreatmentAreaWithEntryAction, "the earlier area is never edited once a replacement may exist").not.toHaveBeenCalled();
    expect(convert.convertAreaToMultiplexAction, "the retry is the conversion, which judges the cleared readings against the replacement").toHaveBeenCalledTimes(2);
    expect(convert.convertAreaToMultiplexAction.mock.calls[1]![0].replacementToken).toBe("tok-1");
  });
  it("Codex P2 4800139112: the same after an UNRESOLVED answer (it may have committed)", async () => {
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    convert.convertAreaToMultiplexAction
      .mockResolvedValueOnce({ ok: false, error: "lost", partial: true, unresolved: true })
      .mockResolvedValueOnce({ ok: false, error: "This area changed elsewhere." })
      .mockResolvedValue({ ok: false, error: "Readings cannot be removed here." });
    await mount(LABEL, READINGS);
    await enterReadings();
    await press(save());
    await press(save());
    await act(async () => { (panel.props!.onSettingDraft as (d: unknown) => void)(null); });
    await press(save());
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(3);
  });
});
describe("after an interrupted Save the form stays editable and carries the replacement's version", () => {
  const partial = { ok: false, error: "The MultiPlex area was made, but the earlier area could not be removed yet.", partial: true, replacementToken: "tok-1" };
  it("a PLAIN partial (the retire is unfinished) leaves the draft editable: typing still works, and the next Save sends the version and the NEW text", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce(partial).mockResolvedValue({ ok: true, newBlockId: "n1" });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(panel.props!.settingDraftFrozen, "a plain failure never freezes the draft").toBe(false);
    await typeNotes("edited after the partial");
    expect(notes().value).toBe("edited after the partial");
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(2);
    const second = convert.convertAreaToMultiplexAction.mock.calls[1]![0];
    expect(second.replacementToken).toBe("tok-1");
    expect(second.shared.readings.comments).toBe("edited after the partial");
    expect(convert.convertAreaToMultiplexAction.mock.calls[0]![0].replacementToken ?? null).toBeNull();
  });
  it("an UNRESOLVED answer holds the draft (the next press replays it unchanged)", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: "lost", partial: true, unresolved: true });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(panel.props!.settingDraftFrozen).toBe(true);
  });
  it("a plain refusal after an unresolved one releases the hold", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: "lost", partial: true, unresolved: true }).mockResolvedValueOnce({ ok: false, error: "This area changed elsewhere." });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(panel.props!.settingDraftFrozen).toBe(true);
    await press(save());
    expect(panel.props!.settingDraftFrozen).toBe(false);
  });
});
describe("flips while loading or saving, and typed MultiPlex readings across a flip", () => {
  it("MultiPlex -> Picoflash -> MultiPlex: the form hands the panel ONE host-owned park store both times, so typed readings survive the remount", async () => {
    await mount(BASE, READINGS);
    await choose("Multiplex");
    const first = panel.props!.parkStore;
    expect(first, "a host-owned store").toBeTruthy();
    await choose("Picoflash");
    await choose("Multiplex");
    expect(panel.props!.parkStore).toBe(first);
  });
  it("flipping back while the load is still pending leaves the saved-area panel and no convert Save", async () => {
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await choose("Picoflash");
    expect(panel.props!.convertFromLegacy).toBe(false);
    await press(save());
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
  });
  it("a Save in flight holds the choice: a second Save press while the first is unresolved is not a second conversion call", async () => {
    let release!: (v: unknown) => void;
    convert.convertAreaToMultiplexAction.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    await act(async () => { release({ ok: true, newBlockId: "n1" }); });
  });
});
describe("an unrelated Add-area save's recovery key (area_op) survives a conversion editor", () => {
  afterEach(() => { window.history.replaceState(null, "", "/"); });
  it("open -> MultiPlex -> readings reported -> empty report -> back -> conversion Save: the URL keeps the other save's area_op", async () => {
    const opId = crypto.randomUUID();
    window.history.replaceState(null, "", `/?area_op=${opId}`);
    await mount(BASE, READINGS);
    expect(window.location.search).toContain(opId);
    await choose("Multiplex");
    expect(window.location.search, "the create-mode panel's mount report must not drop it").toContain(opId);
    await enterReadings();
    expect(window.location.search).toContain(opId);
    await act(async () => { (panel.props!.onSettingDraft as (d: unknown) => void)(null); });
    expect(window.location.search, "an empty draft report is not a create-operation drop").toContain(opId);
    await choose("Picoflash");
    expect(window.location.search).toContain(opId);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(window.location.search, "a conversion Save leaves another save's key alone").toContain(opId);
  });
  it("closing the conversion editor and the next Add: the unrelated key is still in the URL, and a conversion key never looks like a create key", async () => {
    const opId = crypto.randomUUID();
    window.history.replaceState(null, "", `/?area_op=${opId}`);
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(window.location.search).toContain(opId);
    expect(multiplexConvertKey("11111111-1111-4111-8111-111111111111")).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(convertClaimOldId(opId), "a plain create key is not in the conversion namespace").toBeNull();
  });
});
describe("a BLANK saved area (no legacy readings): convert mode follows the choice of MultiPlex, never the area", () => {
  const BLANK = { ...BASE, mode: null, apilus_modality: null, energy_level: null, machine_frequency: null };
  const thermolysis = () => Array.from(host!.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).find((b) => b.textContent === "Thermolysis")!;
  it("before any choice the panel is the SAVED-AREA panel (the block id, no create-mode draft), so another native machine records on the same area", async () => {
    await mount(BLANK, null);
    expect(panel.props!.blockId).toBe("b1");
    expect(panel.props!.convertFromLegacy).toBe(false);
    expect(panel.props!.onSettingDraft, "the saved-area panel records its own readings").toBeUndefined();
    expect(panel.props!.onIdentityDraft).toBeUndefined();
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    await press(save());
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(window.location.search).not.toContain("area_op");
  });
  it("Modality -> MultiPlex shows the fields in place and Save converts it once, with the readings", async () => {
    await mount(BLANK, null);
    await press(thermolysis());
    await choose("Multiplex");
    expect(switching()).toBe(true);
    expect(panel.props!.convertFromLegacy, "chosen: the panel is in create mode now").toBe(true);
    expect(panel.props!.blockId).toBe("b1");
    expect(typeof panel.props!.onSettingDraft).toBe("function");
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction.mock.calls[0]![0].initialSetup.groups).toHaveLength(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  });
  it("MultiPlex -> back -> the saved-area panel again: nothing typed is lost and Save is the ordinary edit", async () => {
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    await mount(BLANK, null);
    await press(thermolysis());
    await typeNotes("kept across the choice");
    await choose("Multiplex");
    await enterReadings();
    expect(panel.props!.convertFromLegacy).toBe(true);
    await choose("Picoflash");
    expect(panel.props!.convertFromLegacy, "back to the saved-area panel").toBe(false);
    expect(panel.props!.onSettingDraft).toBeUndefined();
    expect(switching()).toBe(false);
    expect(notes().value).toBe("kept across the choice");
    expect(select().value).toBe("Picoflash");
    await press(save());
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0]![0].apilusModality).toBe("Picoflash");
    expect(convert.convertAreaToMultiplexAction, "the parked MultiPlex draft is never sent").not.toHaveBeenCalled();
    expect(window.location.search).not.toContain("area_op");
  });
  it("MultiPlex -> back -> MultiPlex again, then Save: converts once, notes carried", async () => {
    await mount(BLANK, null);
    await press(thermolysis());
    await typeNotes("n1");
    await choose("Multiplex");
    await choose("Picoflash");
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction.mock.calls[0]![0].shared.readings.comments).toBe("n1");
  });
});
describe("HON-8 retest properties on a saved legacy area", () => {
  const pill = (label: string) => Array.from(host!.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")).find((b) => b.textContent?.trim() === label) ?? null;
  it("MultiPlex is a Modality UNDER Thermolysis: chosen, the Thermolysis pill stays pressed and Blend/Galvanic do not; the Modality list is Thermolysis's", async () => {
    await mount(BASE, READINGS);
    expect(pill("Thermolysis")?.getAttribute("aria-pressed")).toBe("true");
    expect(optionValues()).toContain("Multiplex");
    await choose("Multiplex");
    expect(select().value).toBe("Multiplex");
    expect(pill("Thermolysis")?.getAttribute("aria-pressed"), "MultiPlex lives under Thermolysis").toBe("true");
    expect(pill("Blend")?.getAttribute("aria-pressed")).toBe("false");
    expect(pill("Galvanic")?.getAttribute("aria-pressed")).toBe("false");
    expect(optionValues().filter((v) => v !== "")).toEqual(["Picoflash", "Meloflash", "Multiplex", "Synchro"]);
  });
  it("a saved BLEND area is never offered MultiPlex in its Modality list, and a GALVANIC area has no Modality at all", async () => {
    await mount({ ...BASE, mode: "blend", apilus_modality: "Picoblend" }, READINGS);
    expect(optionValues().length).toBeGreaterThan(1);
    expect(optionValues()).not.toContain("Multiplex");
    act(() => root?.unmount());
    host?.remove();
    await mount({ ...BASE, mode: "galv", apilus_modality: null }, READINGS);
    expect(host!.querySelector('[data-testid="modality-select"]')).toBeNull();
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
  });
  it("IMMEDIATE Save while MultiPlex is still loading writes nothing (no switch, no ordinary edit); once loaded, Save at once switches it ONCE", async () => {
    panel.hold = true;
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    await mount(BASE, READINGS);
    await typeNotes("typed, then Save at once");
    await choose("Multiplex");
    expect(panel.release, "the load is still pending").not.toBeNull();
    expect(save().textContent).toBe("Loading MultiPlex…");
    expect(save().disabled, "the button is held while MultiPlex loads").toBe(true);
    await press(save());
    expect(convert.convertAreaToMultiplexAction, "nothing converts while loading").not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction, "and the legacy area is not saved under the old mode either").not.toHaveBeenCalled();
    await act(async () => { panel.release!(); });
    expect(switching()).toBe(true);
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction.mock.calls[0]![0].initialSetup, "no reading typed yet: an identity-only switch").toBeNull();
    expect(convert.convertAreaToMultiplexAction.mock.calls[0]![0].shared.readings.comments).toBe("typed, then Save at once");
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  });
  it("a FAILED MultiPlex load (explicit choice): Save is refused with the reason and writes nothing; picking MultiPlex again loads it and Save switches once, with the notes typed before", async () => {
    panel.fail = true;
    await mount(BASE, READINGS);
    await typeNotes("typed before the failure");
    await choose("Multiplex");
    expect(switching(), "not in MultiPlex: the load failed").toBe(false);
    await press(save());
    expect(host!.textContent).toContain(MULTIPLEX_LOAD_FAILED_MESSAGE);
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction, "a failed MultiPlex choice never saves the area under the old mode").not.toHaveBeenCalled();
    expect(notes().value).toBe("typed before the failure");
    panel.fail = false;
    await choose("Multiplex");
    expect(switching(), "the retry loaded MultiPlex").toBe(true);
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    const call = convert.convertAreaToMultiplexAction.mock.calls[0]![0];
    expect(call.shared.readings.comments).toBe("typed before the failure");
    expect(call.initialSetup.groups).toHaveLength(1);
  });
  it("a FAILED MultiPlex load, then another Modality: Save is the ordinary edit with the saved Thermolysis values unchanged", async () => {
    panel.fail = true;
    blockActions.updateTreatmentAreaWithEntryAction.mockResolvedValue({ ok: true, block: { id: "b1" } });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await choose("Picoflash");
    await press(save());
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction.mock.calls[0]![0]).toMatchObject({ mode: "thermo", apilusModality: "Picoflash", energyLevel: 10, machineFrequency: "13.56 MHz" });
  });
  it("a studio whose MultiPlex route is a REGISTERED unit (the panel resolves it; the page offered the placeholder): the switch is made on that one unit, never the placeholder", async () => {
    panel.route = { deviceId: "unit-b" };
    panel.unit = "unit-b";
    await mount(BASE, READINGS, { deviceId: "placeholder-1" });
    await choose("Multiplex");
    expect(switching()).toBe(true);
    await act(async () => { (panel.props!.onSettingDraft as (d: unknown) => void)({ ...SETTING, identity: { ...SETTING.identity, deviceId: "unit-b" } }); });
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    const call = convert.convertAreaToMultiplexAction.mock.calls[0]![0];
    expect(call.multiplexDeviceId).toBe("unit-b");
    expect(call.initialSetup.machineId).toBe("unit-b");
  });
});
describe("where nothing converts", () => {
  it("a NEW area still starts the native MultiPlex load, never the convert action", async () => {
    await mount(null, null);
    await act(async () => { host!.querySelector<HTMLButtonElement>('[aria-pressed]'); });
    expect(panel.props!.convertFromLegacy).toBe(false);
  });
  it.each([["a saved area", BASE, READINGS], ["a new area", null, null]])("when MultiPlex cannot be loaded, %s says so on Save and never stores the word alone", async (_n, block, entry) => {
    panel.fail = true;
    await mount(block, entry, null);
    if (!block) await press(Array.from(host!.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Thermolysis")!);
    await choose("Multiplex");
    expect(switching()).toBe(false);
    await press(save());
    expect(host!.textContent).toContain(MULTIPLEX_LOAD_FAILED_MESSAGE);
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(blockActions.createTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  });
  it("a page that could not load the MultiPlex offer still switches a saved area once the panel finds the machine", async () => {
    panel.route = { deviceId: "unit-pur" };
    await mount(BASE, READINGS, null);
    await choose("Multiplex");
    expect(switching()).toBe(true);
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
  });
  it("a saved area with NO legacy readings is never converted: every machine choice stays on the saved-area recording path (the panel keeps the block)", async () => {
    await mount({ ...BASE, mode: null, apilus_modality: null, energy_level: null, machine_frequency: null }, null);
    expect(panel.props!.convertFromLegacy).toBe(false);
    expect(switching()).toBe(false);
    await press(save());
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
  });
  it("a saved area that carries the default machine's name and no unit switches like one without a name, and switching back keeps its own machine", async () => {
    await mount({ ...BASE, machine_profile_id: "dectro-apilus:xcell" }, READINGS);
    expect(panel.props!.convertOffered).toBe(true);
    await choose("Multiplex");
    expect(switching()).toBe(true);
    await choose("Picoflash");
    expect(panel.props!.convertFromLegacy).toBe(false);
    expect(panel.props!.savedIdentity).toMatchObject({ profileId: "dectro-apilus:xcell", deviceId: null });
    expect(panel.props!.blockId).toBe("b1");
    await choose("Multiplex");
    await enterReadings();
    await press(save());
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(blockActions.updateTreatmentAreaWithEntryAction, "the word alone is never stored").not.toHaveBeenCalled();
  });
  it("the same name WITH a unit is not a legacy area: no switch", async () => {
    await mount({ ...BASE, machine_profile_id: "dectro-apilus:xcell", studio_machine_id: "unit-x" }, READINGS);
    expect(panel.props!.convertOffered).toBe(false);
  });
  it("a saved NATIVE area (any machine identity) is never offered the switch", async () => {
    await mount({ ...BASE, studio_machine_id: "unit-pur", machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex", mode: null, apilus_modality: null, energy_level: null, machine_frequency: null }, null);
    expect(panel.props!.convertFromLegacy).toBe(false);
    expect(switching()).toBe(false);
  });
});
describe("recovery finds an interrupted switch by the conversion's own record", () => {
  const L = { id: "11111111-1111-4111-8111-111111111111", sort_order: 1, deleted_at: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, probe_key: "sterex-gold-two-piece-f3-short", probe_lot_number: "LOT-A", primary_area: "Chin", side: "left" };
  const N = { id: "22222222-2222-4222-8222-222222222222", sort_order: 2, deleted_at: null, machine_profile_id: "dectro-apilus:xcell-pur", studio_machine_id: "u", machine_mode_key: "multiplex", probe_key: "sterex-gold-two-piece-f3-long", probe_lot_number: "LOT-B", primary_area: "Lip", side: "left" };
  it("parses the key, with or without a generation, and nothing else", () => {
    expect(convertClaimOldId(multiplexConvertKey(L.id))).toBe(L.id);
    expect(convertClaimOldId(multiplexConvertKey(L.id, 3))).toBe(L.id);
    expect(convertClaimOldId("not-a-convert-key")).toBeNull();
  });
  it("EVERY claim of the area counts: an earlier replacement that was deleted leaves its claim, and a later generation made the live one with an edited shape", () => {
    const gone = { ...N, id: "55555555-5555-4555-8555-555555555555", deleted_at: "2026-11-06T10:00:00.000Z" };
    const claims = [{ oldId: L.id, newId: gone.id }, { oldId: L.id, newId: N.id }];
    expect(pendingMultiplexConversions([L, gone, N], claims).get(L.id)).toBe(N.id);
    expect(pendingMultiplexConversions([L, gone, N], [claims[1]!, claims[0]!]).get(L.id)).toBe(N.id);
  });
  it("the banner and Finish share ONE predicate: pairsWith agrees with the banner on a fixture table (including claims-read failure)", () => {
    const earlier = { ...N, sort_order: 0 };
    const notMulti = { ...N, machine_mode_key: "other" };
    const noProfile = { ...N, machine_profile_id: "some-other-profile" };
    const cases: Array<[string, typeof N, Array<{ oldId: string; newId: string }>, boolean]> = [
      ["recorded", N, [{ oldId: L.id, newId: N.id }], true], ["look-alike, no claims", N, [], true], ["look-alike but the read failed", N, [], false],
      ["earlier twin", earlier, [{ oldId: L.id, newId: earlier.id }], true], ["not multiplex", notMulti, [{ oldId: L.id, newId: notMulti.id }], true],
      ["other profile", noProfile, [{ oldId: L.id, newId: noProfile.id }], true], ["claim for another area", N, [{ oldId: "33333333-3333-4333-8333-333333333333", newId: N.id }], true],
      ["a claim exists but names another block", N, [{ oldId: L.id, newId: "44444444-4444-4444-8444-444444444444" }], true],
    ];
    for (const [name, twin, claims, ok] of cases) {
      expect(pairsWith(L, twin, claims, ok), name).toBe(pendingMultiplexConversions([L, twin], claims, ok).get(L.id) === twin.id);
    }
  });
  const sameShape = { probe_key: L.probe_key, probe_lot_number: L.probe_lot_number };
  it("g0 deleted, g1 live with an EDITED shape: the live one is found (every claim counts)", () => {
    const g0 = { ...N, id: "55555555-5555-4555-8555-555555555555", deleted_at: "x" };
    const g1 = { ...N, probe_lot_number: "EDITED" };
    const claims = [{ oldId: L.id, newId: g0.id, generation: 0 }, { oldId: L.id, newId: g1.id, generation: 1 }];
    expect(pendingMultiplexConversions([L, g0, g1], claims).get(L.id)).toBe(g1.id);
  });
  it("two live recorded twins: the HIGHEST generation is the banner's pick, and Finish accepts either", () => {
    const a = { ...N, id: "66666666-6666-4666-8666-666666666666" };
    const claims = [{ oldId: L.id, newId: a.id, generation: 0 }, { oldId: L.id, newId: N.id, generation: 2 }];
    expect(pendingMultiplexConversions([L, a, N], claims).get(L.id)).toBe(N.id);
    expect(pairsWith(L, a, claims, true)).toBe(true);
    expect(pairsWith(L, N, claims, true)).toBe(true);
  });
  it("a claim exists but every replacement is deleted: NO look-alike fallback (a deleted-and-redone area is not re-offered as a pair)", () => {
    const gone = { ...N, id: "77777777-7777-4777-8777-777777777777", deleted_at: "x" };
    const lookalike = { ...N, id: "88888888-8888-4888-8888-888888888888", ...sameShape };
    expect(pendingMultiplexConversions([L, gone, lookalike], [{ oldId: L.id, newId: gone.id, generation: 0 }]).size).toBe(0);
  });
  it("two identical legacy areas, the replacement claimed by the LATER one: the earlier one is never paired with it (order-independent), and pairsWith refuses the fallback", () => {
    const L2 = { ...L, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", sort_order: 1.5 };
    const twin = { ...N, ...sameShape, primary_area: L.primary_area, side: L.side };
    const claims = [{ oldId: L2.id, newId: twin.id, generation: 0 }];
    const out = pendingMultiplexConversions([L, L2, twin], claims);
    expect(out.get(L2.id)).toBe(twin.id);
    expect(out.has(L.id)).toBe(false);
    expect(pairsWith(L, twin, claims, true), "Finish agrees with the banner").toBe(false);
    expect(pairsWith(L2, twin, claims, true)).toBe(true);
  });
  it("a MultiPlex area made by a PLAIN create is never a recorded twin (the conversion namespace is its own)", () => {
    expect(convertClaimOldId("a-plain-uuid-1111-2222-3333-444444444444")).toBeNull();
    expect(convertClaimOldId("mpx-capture-abcdef")).toBeNull();
  });
  it("a pair whose areas, probe and lot DIFFER (edited in the same Save) is found by its record", () => {
    expect(pendingMultiplexConversions([L, N], [{ oldId: L.id, newId: N.id }]).get(L.id)).toBe(N.id);
  });
  it("an unrelated look-alike with no record and a different shape is never offered; a record for another area or a deleted twin pairs nothing", () => {
    expect(pendingMultiplexConversions([L, N]).size).toBe(0);
    expect(pendingMultiplexConversions([L, N], [{ oldId: "33333333-3333-4333-8333-333333333333", newId: N.id }]).size).toBe(0);
    expect(pendingMultiplexConversions([L, N], [{ oldId: L.id, newId: "44444444-4444-4444-8444-444444444444" }]).size).toBe(0);
    expect(pendingMultiplexConversions([L, { ...N, deleted_at: "x" }], [{ oldId: L.id, newId: N.id }]).size).toBe(0);
  });
});
describe("the pure pieces", () => {
  it("the retry key is canonical and is the OLD area's id, so another conversion has another key", () => {
    const a = multiplexConvertKey("4f9c1e2a-aaaa-bbbb-cccc-000000000001");
    expect(isCanonicalRetryKey(a)).toBe(true);
    expect(a).not.toBe(multiplexConvertKey("4f9c1e2a-aaaa-bbbb-cccc-000000000002"));
    expect(multiplexConvertKey("x")).toBe(multiplexConvertKey("x"));
  });
  it("lists exactly the readings the database guard counts, and nothing when there are none", () => {
    expect(legacyReadingRows({ mode: null, apilus_modality: null, energy_level: null, machine_frequency: null }, null)).toEqual([]);
    expect(legacyReadingRows({ mode: "blend", apilus_modality: "Omniblend", energy_level: 7, machine_frequency: "27.12 MHz" }, { galvanic_ma: 0.5, galvanic_duration_seconds: 30, units_of_lye: 1.2, pulse_count: 1 }).map((r) => r.label)).toEqual([
      "Mode", "Modality", "Energy level", "Frequency", "Galvanic current", "Galvanic duration", "Units of lye", "Pulse count",
    ]);
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-8 (Sam). A SAVED legacy area (the whole-session copy writes one) cannot take a native MultiPlex identity while it holds legacy readings, so choosing
// MultiPlex there used to write a label and show no structured fields. Now it opens an EXPLICIT panel: the readings that will be replaced are listed read-only,
// nothing changes until the button is pressed, Cancel only closes it. MultiPlex is never hidden from the list (the old hide was rejected), so an area saved with
// the MultiPlex label keeps the option however the draft changes (Codex P2).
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
vi.mock("@/components/machines/machine-first-setup-connected", async () => {
  const { createElement } = await import("react");
  return { MachineFirstSetupConnected: () => createElement("div", { "data-testid": "stand-in-panel" }) };
});

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { BlockSetupForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form");
const { ChartingVisitSaveProvider } = await import("@/components/charting-visit-save");
const { ChartingVisitDraftProvider } = await import("@/components/charting-visit-draft");
const { legacyReadingRows, multiplexConvertKey, MULTIPLEX_CONVERT_CONFIRM, MULTIPLEX_CONVERT_UNKNOWN, MULTIPLEX_CONVERT_NEW_AREA_REMOVED } = await import("@/lib/machines/multiplex-convert");
const { isCanonicalRetryKey } = await import("@/lib/machines/retry-key");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: "thermo", apilus_modality: "Picoflash", energy_level: 10, minutes_performed: null,
  machine_frequency: "13.56 MHz", primary_area: "Chin", side: "left", custom_area_detail: null, probe_key: null, probe_lot_number: null,
  probe_lot_confirmed: false, block_notes: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null,
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
const READINGS = { thermolysis_intensity_percent: 40, thermolysis_duration_seconds: 2, pulse_count: 2 };
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
beforeEach(() => { vi.clearAllMocks(); convert.areaPhotoCountAction.mockResolvedValue({ ok: true, count: 0 }); });
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });

async function mount(block: Record<string, unknown> | null, firstEntry: Record<string, unknown> | null = null, offer: { deviceId: string } | null = { deviceId: "unit-pur" }, allEntries: Record<string, unknown>[] | null = null) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root!.render(
      createElement(ChartingVisitDraftProvider, null,
        createElement(ChartingVisitSaveProvider, null,
          createElement(BlockSetupForm, {
            sessionId: "s1", clientId: "c1", previousBlock: null, block: block as never, firstEntry: firstEntry as never, allEntries: (allEntries ?? (firstEntry ? [firstEntry] : [])) as never,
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
const panel = () => host!.querySelector('[data-testid="multiplex-convert-panel"]');
const byId = (id: string) => host!.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
async function choose(value: string) {
  await act(async () => {
    select().value = value;
    select().dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("a saved legacy area: MultiPlex asks first, by an explicit step", () => {
  it("keeps MultiPlex in the list; choosing it opens the panel, lists the readings read-only, and changes and calls nothing", async () => {
    await mount(BASE, READINGS);
    expect(optionValues(), "MultiPlex is never hidden").toContain("Multiplex");
    expect(panel()).toBeNull();
    await choose("Multiplex");
    expect(panel()).not.toBeNull();
    const text = host!.querySelector('[data-testid="multiplex-convert-readings"]')!.textContent ?? "";
    for (const part of ["Thermolysis", "Picoflash", "40%", "2 s", "13.56 MHz", "10"]) expect(text).toContain(part);
    expect(convert.convertAreaToMultiplexAction, "nothing is called until the button is pressed").not.toHaveBeenCalled();
    expect(blockActions.updateTreatmentAreaWithEntryAction).not.toHaveBeenCalled();
    expect(select().value, "the area's modality is not rewritten by asking").toBe("Picoflash");
  });

  it("Cancel closes the panel and leaves the draft as it was", async () => {
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { byId("multiplex-convert-cancel").click(); });
    expect(panel()).toBeNull();
    expect(select().value).toBe("Picoflash");
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
  });

  it("the button sends the saved area's id and the route's unit, then opens the NEW area's editor", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValue({ ok: true, newBlockId: "nb9" });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    expect(byId("multiplex-convert-confirm").textContent).toBe(MULTIPLEX_CONVERT_CONFIRM);
    await act(async () => { byId("multiplex-convert-confirm").click(); });
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(1);
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledWith({ clientId: "c1", sessionId: "s1", blockId: "b1", multiplexDeviceId: "unit-pur", generation: 0 });
    expect(nav.replace).toHaveBeenCalledWith("/clients/c1/sessions/s1?chart=nb9", { scroll: false });
  });

  it("a refusal is shown, the panel stays, and pressing again calls the same action again (the key makes it safe)", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: "Could not switch. Nothing was changed.", partial: false });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { byId("multiplex-convert-confirm").click(); });
    expect(host!.querySelector('[data-testid="multiplex-convert-error"]')?.textContent).toBe("Could not switch. Nothing was changed.");
    expect(panel()).not.toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: true, newBlockId: "nb9" });
    await act(async () => { byId("multiplex-convert-confirm").click(); });
    expect(convert.convertAreaToMultiplexAction).toHaveBeenCalledTimes(2);
    expect(nav.replace).toHaveBeenCalledTimes(1);
  });

  it("a saved area with NO readings yet is converted the same way, and says so", async () => {
    await mount({ ...BASE, mode: null, apilus_modality: null, energy_level: null, machine_frequency: null }, null);
    // Sam's own path: Thermolysis first, then Modality.
    const thermo = Array.from(host!.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "Thermolysis")!;
    await act(async () => { thermo.click(); });
    await choose("Multiplex");
    expect(host!.querySelector('[data-testid="multiplex-convert-readings"]')!.textContent).toBe("No readings have been entered in this area yet.");
  });
});

describe("P3-b: the panel lists EVERY pass the switch retires", () => {
  it("a two-pass area lists both passes and the count, read-only", async () => {
    const p1 = { id: "e1", deleted_at: null, thermolysis_intensity_percent: 40, thermolysis_duration_seconds: 2, pulse_count: 2 };
    const p2 = { id: "e2", deleted_at: null, thermolysis_intensity_percent: 55, thermolysis_duration_seconds: 3, hairs_treated: 9, comments: "second pass note" };
    await mount(BASE, p1, { deviceId: "unit-pur" }, [p1, p2]);
    await choose("Multiplex");
    const text = host!.querySelector('[data-testid="multiplex-convert-readings"]')!.textContent ?? "";
    for (const part of ["Pass 1 of 2", "40%", "Pass 2 of 2", "55%", "3 s", "second pass note"]) expect(text, `lists ${part}`).toContain(part);
    expect(host!.querySelector('[data-testid="multiplex-convert-pass-count"]')!.textContent).toBe("2 passes in this area are removed with it.");
    const carried = host!.querySelector('[data-testid="multiplex-convert-carried"]')!.textContent ?? "";
    expect(carried).toContain("Carried into the MultiPlex area");
    expect(host!.textContent).toContain("Kept in history with the earlier area");
  });
  it("a late pass set aside is told before the new area opens, and Continue then opens it", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValue({ ok: true, newBlockId: "nb9", notice: "A pass added while switching was set aside with the earlier area; re-enter it in the MultiPlex area if you need it." });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { byId("multiplex-convert-confirm").click(); });
    expect(nav.replace, "not navigated until the notice is read").not.toHaveBeenCalled();
    expect(host!.querySelector('[data-testid="multiplex-convert-notice"]')!.textContent).toMatch(/set aside/);
    await act(async () => { byId("multiplex-convert-continue").click(); });
    expect(nav.replace).toHaveBeenCalledTimes(1);
  });
});

describe("what the panel says when the switch does not finish", () => {
  it("a lost answer does not claim an area was made (it cannot know), and says what to check", async () => {
    convert.convertAreaToMultiplexAction.mockRejectedValue(new Error("network"));
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { byId("multiplex-convert-confirm").click(); });
    const msg = host!.querySelector('[data-testid="multiplex-convert-error"]')!.textContent;
    expect(msg).toBe(MULTIPLEX_CONVERT_UNKNOWN);
    expect(msg).not.toMatch(/was made/i);
  });
  it("after the earlier new area was deleted, the next press is a FRESH attempt (the next key generation)", async () => {
    convert.convertAreaToMultiplexAction.mockResolvedValueOnce({ ok: false, error: MULTIPLEX_CONVERT_NEW_AREA_REMOVED, nextGeneration: 1 }).mockResolvedValue({ ok: true, newBlockId: "nb9" });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { byId("multiplex-convert-confirm").click(); });
    expect(host!.querySelector('[data-testid="multiplex-convert-error"]')!.textContent).toBe(MULTIPLEX_CONVERT_NEW_AREA_REMOVED);
    await act(async () => { byId("multiplex-convert-confirm").click(); });
    expect(convert.convertAreaToMultiplexAction.mock.calls[1]![0]).toMatchObject({ generation: 1 });
  });
});

describe("photos on the area", () => {
  it("the panel names the real count and says they stay; with none it says nothing about photos", async () => {
    convert.areaPhotoCountAction.mockResolvedValue({ ok: true, count: 2 });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { await Promise.resolve(); });
    expect(convert.areaPhotoCountAction).toHaveBeenCalledWith({ clientId: "c1", sessionId: "s1", blockId: "b1" });
    expect(host!.querySelector('[data-testid="multiplex-convert-photos"]')?.textContent).toMatch(/^2 photos are attached to this area\. They are not removed or changed\./);
    expect(byId("multiplex-convert-confirm").disabled).toBe(false);
  });
  it("no photos: no photo line", async () => {
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { await Promise.resolve(); });
    expect(host!.querySelector('[data-testid="multiplex-convert-photos"]')).toBeNull();
  });
  it("an unreadable count still says nothing is removed", async () => {
    convert.areaPhotoCountAction.mockResolvedValue({ ok: false });
    await mount(BASE, READINGS);
    await choose("Multiplex");
    await act(async () => { await Promise.resolve(); });
    expect(host!.querySelector('[data-testid="multiplex-convert-photos"]')?.textContent).toBe("Any photos on this area are not removed or changed.");
  });
});

describe("Codex P2: the stored MultiPlex option is kept throughout an edit", () => {
  it("an area saved with the MultiPlex label shows the panel at once, and still offers MultiPlex after another modality is chosen", async () => {
    await mount({ ...BASE, apilus_modality: "Multiplex" }, READINGS);
    expect(optionValues()).toContain("Multiplex");
    expect(panel(), "the select already says MultiPlex, so there is no change event: the panel is shown").not.toBeNull();
    await choose("Picoflash");
    expect(optionValues(), "the option does not depend on the draft").toContain("Multiplex");
    await choose("Meloflash");
    expect(optionValues()).toContain("Multiplex");
  });
});

describe("where nothing converts", () => {
  it("a NEW area still starts the native MultiPlex load and shows no panel", async () => {
    await mount(null, null);
    const thermo = Array.from(host!.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent?.trim() === "Thermolysis")!;
    await act(async () => { thermo.click(); });
    expect(optionValues()).toContain("Multiplex");
    await choose("Multiplex");
    expect(panel()).toBeNull();
    expect(convert.convertAreaToMultiplexAction).not.toHaveBeenCalled();
  });

  it("with no MultiPlex route (not published), a saved area keeps today's behaviour: no panel", async () => {
    await mount(BASE, READINGS, null);
    await choose("Multiplex");
    expect(panel()).toBeNull();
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

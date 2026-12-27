// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { StudioMachinesForm } = await import("@/components/machines/studio-machines-form");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = root = null; });
const PUR = "dectro-apilus:xcell-pur";
const PRO = "dectro-apilus:xcell-pro";
const SEN = "dectro-apilus:senior-3g";
const JUN = "dectro-apilus:junior-3g";
const models: Array<{ modelId: string; group: string; name: string; lock: string | null; unavailableModes: string[] }> = [
  { modelId: PUR, group: "xCell", name: "Apilus xCell Pur", lock: null, unavailableModes: [] },
  { modelId: PRO, group: "xCell", name: "Apilus xCell Pro", lock: "Not published yet.", unavailableModes: [] },
  { modelId: SEN, group: "3G", name: "Apilus Senior 3G", lock: null, unavailableModes: [] },
  { modelId: JUN, group: "3G", name: "Apilus Junior 3G", lock: null, unavailableModes: ["Thermolysis", "OmniBlend"] },
];
type State = { enabled: string[]; defaultModel: string };
type Save = (s: State) => Promise<{ ok: true; state: State } | { ok: false; error: string; state?: State }>;
function mount(initial: State, save: Save = async (s) => ({ ok: true, state: s }), list = models) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(StudioMachinesForm, { models: list, initial, save } as never)));
}
const q = (id: string) => host!.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const sw = (id: string) => q(`studio-machine-switch-${id}`) as HTMLInputElement;
const select = () => q("studio-machine-default") as HTMLSelectElement;
const saveBtn = () => q("studio-machines-save") as HTMLButtonElement;
const discardBtn = () => q("studio-machines-discard") as HTMLButtonElement;
const status = () => q("studio-machines-status")?.textContent ?? "";
const pick = (v: string) => act(() => { select().value = v; select().dispatchEvent(new Event("change", { bubbles: true })); });
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe("the Dectro machines card", () => {
  it("one card: the count, the Default dropdown first, then xCell (Pur, Pro) and 3G (Senior, Junior), each with a switch", () => {
    mount({ enabled: [PUR, SEN], defaultModel: PUR });
    expect(q("studio-machines-count")?.textContent).toBe("2 of 4 enabled");
    expect([...host!.querySelectorAll("[data-machine-group]")].map((g) => g.getAttribute("data-machine-group"))).toEqual(["xCell", "3G"]);
    expect(q("studio-machines-group-xCell")?.textContent).toContain("Pur and Pro share the same chart settings");
    expect([...host!.querySelectorAll('[role="switch"]')].map((e) => (e as HTMLInputElement).checked)).toEqual([true, false, true, false]);
    const order = [...host!.querySelectorAll('[data-testid="studio-machine-default"], [role="switch"]')].map((e) => e.getAttribute("data-testid"));
    expect(order[0]).toBe("studio-machine-default");
  });
  const USUAL = "Used for new treatment areas when no earlier machine applies.";
  const BESIDE = "With a second machine on, new treatment areas start on the xCell only once the studio mostly charts on it.";
  const SEVERAL = "You have more than one of this machine, so the practitioner chooses for new treatment areas.";
  const twoOf = (id: string) => models.map((m) => ({ ...m, several: m.modelId === id }));
  it.each([
    ["only the xCell is on", { enabled: [PUR], defaultModel: PUR }, models, USUAL],
    ["the xCell default and one 3G", { enabled: [PUR, SEN], defaultModel: PUR }, models, BESIDE],
    ["the xCell default and two different 3G", { enabled: [PUR, SEN, JUN], defaultModel: PUR }, models, BESIDE],
    ["the xCell default and two units of one 3G", { enabled: [PUR, SEN], defaultModel: PUR }, twoOf(SEN), BESIDE],
    ["a 3G default with one unit", { enabled: [PUR, SEN], defaultModel: SEN }, models, USUAL],
    ["a 3G default with two units", { enabled: [PUR, SEN], defaultModel: SEN }, twoOf(SEN), SEVERAL],
    ["a 3G default with one unit, beside two of the other 3G", { enabled: [PUR, SEN, JUN], defaultModel: JUN }, twoOf(SEN), USUAL],
  ])("says what the default does: %s", (_name, state, list, sentence) => {
    mount(state, undefined, list);
    for (const s of [USUAL, BESIDE, SEVERAL]) expect(host!.textContent!.includes(s), s).toBe(s === sentence);
  });
  it("the sentence follows the switches and the default before they are saved", () => {
    mount({ enabled: [PUR], defaultModel: PUR });
    act(() => sw(SEN).click());
    expect(host!.textContent).toContain(BESIDE);
    pick(SEN);
    expect(host!.textContent).toContain(USUAL);
  });
  it("the Default dropdown lists only the machines that are on, and the Default badge sits on that machine's row", () => {
    mount({ enabled: [PUR, SEN], defaultModel: SEN });
    expect([...select().options].map((o) => o.value)).toEqual([PUR, SEN]);
    expect(select().value).toBe(SEN);
    expect(q(`studio-machine-row-${SEN}`)?.querySelector('[data-testid="studio-machine-default-badge"]')).not.toBeNull();
    expect(host!.querySelectorAll('[data-testid="studio-machine-default-badge"]').length).toBe(1);
    act(() => sw(JUN).click());
    expect([...select().options].map((o) => o.value), "a machine turned on in the draft is offered").toEqual([PUR, SEN, JUN]);
    act(() => sw(PUR).click());
    expect([...select().options].map((o) => o.value), "a machine turned off in the draft is not").toEqual([SEN, JUN]);
  });
  it("switching off the default asks for another in the one default list, and Save waits for the answer", async () => {
    const sent: State[] = [];
    mount({ enabled: [PUR, SEN], defaultModel: SEN }, async (s) => { sent.push(s); return { ok: true, state: s }; });
    act(() => sw(SEN).click());
    expect(sw(SEN).checked).toBe(false);
    expect(q("studio-machines-default-needed")?.textContent).toBe("Choose another default machine before saving.");
    expect(select().value, "nothing is chosen for the owner").toBe("");
    expect(q("studio-machine-default-badge")).toBeNull();
    expect(status()).toBe("Default machine needed");
    expect(saveBtn().disabled).toBe(true);
    pick(PUR);
    expect(q("studio-machines-default-needed")).toBeNull();
    act(() => saveBtn().click());
    await flush();
    expect(sent).toEqual([{ enabled: [PUR], defaultModel: PUR }]);
  });
  it("switching off the only machine says to turn one on first; Discard brings the saved default back", () => {
    mount({ enabled: [PUR], defaultModel: PUR });
    act(() => sw(PUR).click());
    expect(q("studio-machines-default-needed")?.textContent).toBe("Turn on a machine, then choose it as the default.");
    expect(saveBtn().disabled).toBe(true);
    act(() => sw(SEN).click());
    expect(q("studio-machines-default-needed")?.textContent).toBe("Choose another default machine before saving.");
    expect(select().value).toBe("");
    act(() => discardBtn().click());
    expect(select().value).toBe(PUR);
    expect(q("studio-machines-default-needed")).toBeNull();
  });
  it("a machine that cannot be switched on yet is locked with its reason; a partly published one names its missing modes", () => {
    mount({ enabled: [PUR], defaultModel: PUR });
    expect(sw(PRO).disabled).toBe(true);
    expect(q(`studio-machine-lock-${PRO}`)?.textContent).toBe("Not published yet.");
    expect(sw(JUN).disabled).toBe(false);
    expect(q(`studio-machine-lock-${JUN}`)?.textContent).toBe("Not published yet: Thermolysis, OmniBlend");
    expect(q(`studio-machine-lock-${SEN}`)).toBeNull();
  });
  it("a locked machine that is already on can still be turned off", () => {
    const locked = models.map((m) => (m.modelId === SEN ? { ...m, lock: "Not published yet." } : m));
    mount({ enabled: [PUR, SEN], defaultModel: PUR }, undefined, locked);
    expect(sw(SEN).disabled).toBe(false);
  });
});

describe("Save changes and Discard", () => {
  it("both stay disabled until something changes; a change shows 'Unsaved changes'; undoing it disables them again", () => {
    mount({ enabled: [PUR], defaultModel: PUR });
    expect(saveBtn().disabled).toBe(true);
    expect(discardBtn().disabled).toBe(true);
    expect(status()).toBe("");
    act(() => sw(SEN).click());
    expect(saveBtn().disabled).toBe(false);
    expect(discardBtn().disabled).toBe(false);
    expect(status()).toBe("Unsaved changes");
    act(() => sw(SEN).click());
    expect(saveBtn().disabled).toBe(true);
    expect(status()).toBe("");
  });
  it("Discard returns to the saved settings; nothing is sent", () => {
    const sent: State[] = [];
    mount({ enabled: [PUR], defaultModel: PUR }, async (s) => { sent.push(s); return { ok: true, state: s }; });
    act(() => sw(SEN).click());
    pick(SEN);
    act(() => discardBtn().click());
    expect(sw(SEN).checked).toBe(false);
    expect(select().value).toBe(PUR);
    expect(saveBtn().disabled).toBe(true);
    expect(status()).toBe("Changes discarded");
    expect(sent).toEqual([]);
  });
  it("Save sends the whole draft once and shows what the database now holds", async () => {
    const sent: State[] = [];
    mount({ enabled: [PUR], defaultModel: PUR }, async (s) => { sent.push(s); return { ok: true, state: { enabled: [PUR, SEN], defaultModel: SEN } }; });
    act(() => sw(SEN).click());
    pick(SEN);
    act(() => saveBtn().click());
    await flush();
    expect(sent).toEqual([{ enabled: [PUR, SEN], defaultModel: SEN }]);
    expect(status()).toBe("Settings saved");
    expect(saveBtn().disabled).toBe(true);
    expect(q("studio-machines-count")?.textContent).toBe("2 of 4 enabled");
  });
  it("a refusal shows its sentence and keeps the draft; a partial save shows the state the database returned", async () => {
    mount({ enabled: [PUR], defaultModel: PUR }, async () => ({ ok: false, error: "This machine is not available yet. Nothing was changed." }));
    act(() => sw(SEN).click());
    act(() => saveBtn().click());
    await flush();
    expect(status()).toBe("This machine is not available yet. Nothing was changed.");
    expect(sw(SEN).checked).toBe(true);
    act(() => root?.unmount());
    host?.remove();
    mount({ enabled: [PUR], defaultModel: PUR }, async () => ({ ok: false, error: "Only part of your changes could be saved.", state: { enabled: [PUR, SEN], defaultModel: PUR } }));
    act(() => sw(SEN).click());
    pick(SEN);
    act(() => saveBtn().click());
    await flush();
    expect(select().value).toBe(PUR);
    expect(sw(SEN).checked).toBe(true);
    expect(saveBtn().disabled).toBe(true);
  });
  it("new server state from a re-render replaces the saved settings", () => {
    mount({ enabled: [PUR], defaultModel: PUR });
    act(() => root!.render(createElement(StudioMachinesForm, { models, initial: { enabled: [PUR, JUN], defaultModel: JUN }, save: async (s: State) => ({ ok: true, state: s }) } as never)));
    expect(sw(JUN).checked).toBe(true);
    expect(select().value).toBe(JUN);
    expect(saveBtn().disabled).toBe(true);
  });
});

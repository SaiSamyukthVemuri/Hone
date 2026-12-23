// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { StudioDevice } from "@/lib/machines/selection";
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { MachineFirstSetupPanel } = await import("@/components/machines/machine-first-setup-panel");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const UNIT: StudioDevice = {
  deviceId: "unit-1", studioId: "studio-synthetic", profileId: "dectro-apilus:xcell-pur", profileVersion: 1,
  displayName: "Dectro xCell", installedOptions: [], retiredAt: null,
};
const SCOPE = { studioId: "studio-synthetic", practitionerId: "pract-synthetic" };
const LEGACY = { profileId: "dectro-apilus:xcell", label: "Apilus xCell Pur" };
const ROUTE = { deviceId: "unit-1", modeKey: "multiplex" };
let host: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = root = null; });
function mount(extra: Record<string, unknown> = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(MachineFirstSetupPanel, {
    devices: [UNIT], scope: SCOPE, catalogue: MACHINE_CATALOGUE, legacyMachine: LEGACY, multiplexRoute: ROUTE, ...extra,
  } as never)));
}
const set = (el: HTMLSelectElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
  act(() => { setter.call(el, value); el.dispatchEvent(new Event("change", { bubbles: true })); });
};
const machineSelect = () => host!.querySelector<HTMLSelectElement>('[data-testid="machine-select"]')!;
const modeSelect = () => host!.querySelector<HTMLSelectElement>('[data-testid="xcell-mode-select"]');
describe("the charting selector offers ONE xCell", () => {
  it("lists the existing xCell once and never the Pur unit as a second choice", () => {
    mount();
    const labels = [...machineSelect().options].map((o) => o.textContent ?? "");
    expect(labels.filter((l) => /xcell/i.test(l))).toEqual(["Apilus xCell Pur"]);
    expect([...machineSelect().options].map((o) => o.value)).not.toContain("unit-1");
  });
  it("without a route there is STILL one xCell: the existing choice is offered and the unit is not listed beside it", () => {
    mount({ multiplexRoute: null });
    expect(modeSelect()).toBeNull();
    const labels = [...machineSelect().options].map((o) => o.textContent ?? "");
    expect(labels.filter((l) => /xcell/i.test(l))).toEqual(["Apilus xCell Pur"]);
    expect([...machineSelect().options].map((o) => o.value)).not.toContain("unit-1");
  });
  it("a second xCell unit (should one ever exist) is not listed either", () => {
    mount({ devices: [UNIT, { ...UNIT, deviceId: "unit-2", displayName: "Dectro xCell 2" }] });
    expect([...machineSelect().options].map((o) => o.textContent ?? "").filter((l) => /xcell/i.test(l))).toEqual(["Apilus xCell Pur"]);
  });
  it("a studio with the unit and no existing xCell history sees exactly one xCell: the unit", () => {
    mount({ legacyMachine: null, multiplexRoute: null });
    expect([...machineSelect().options].map((o) => o.textContent ?? "").filter((l) => /xcell/i.test(l)).length).toBe(1);
    expect([...machineSelect().options].map((o) => o.value)).toContain("unit-1");
  });
});
describe("an xCell nobody registered is the studio's Apilus xCell Pur, also under MultiPlex", () => {
  const PLACEHOLDER: StudioDevice = { ...UNIT, deviceId: "unspecified:xcell-pur", displayName: "Machine not specified", isUnspecified: true };
  const unregistered = { devices: [PLACEHOLDER], multiplexRoute: { deviceId: PLACEHOLDER.deviceId, modeKey: "multiplex", unspecified: true } };
  const shown = () => [...machineSelect().options].filter((o) => o.selected).map((o) => o.textContent);
  it("stays chosen under its one name when MultiPlex is picked", async () => {
    mount({ ...unregistered, onlyChoice: { kind: "legacy" } });
    expect(shown()).toEqual(["Apilus xCell Pur"]);
    await act(async () => root!.render(createElement(MachineFirstSetupPanel, {
      scope: SCOPE, catalogue: MACHINE_CATALOGUE, legacyMachine: LEGACY, ...unregistered, onlyChoice: { kind: "legacy" }, multiplexRequest: { seq: 1, want: true },
    } as never)));
    expect(host!.querySelector('[data-testid="machine-chosen"]')?.textContent).toContain("MultiPlex");
    expect(shown()).toEqual(["Apilus xCell Pur"]);
    expect(host!.textContent).not.toMatch(/not specified|Choose machine first/i);
  });
  it("is plain text beside the MultiPlex area where it is the studio's only machine", async () => {
    const props = { ...unregistered, onlyChoice: { kind: "legacy" }, singleMachineAsText: true };
    mount(props);
    await act(async () => root!.render(createElement(MachineFirstSetupPanel, {
      scope: SCOPE, catalogue: MACHINE_CATALOGUE, legacyMachine: LEGACY, ...props, multiplexRequest: { seq: 1, want: true },
    } as never)));
    expect(machineSelect()).toBeNull();
    expect(host!.querySelector('[data-testid="machine-single"]')?.textContent).toBe("Apilus xCell Pur");
    expect(host!.querySelector('[data-testid="machine-chosen"]')?.textContent).toMatch(/^Apilus xCell Pur · MultiPlex/);
  });
  it("is named beside the MultiPlex area even where the list has no xCell to show", async () => {
    const props = { ...unregistered, legacyMachine: null };
    mount(props);
    await act(async () => root!.render(createElement(MachineFirstSetupPanel, { scope: SCOPE, catalogue: MACHINE_CATALOGUE, ...props, multiplexRequest: { seq: 1, want: true } } as never)));
    expect(machineSelect().value).toBe("");
    expect(host!.querySelector('[data-testid="machine-chosen"]')?.textContent).toMatch(/^Apilus xCell Pur · MultiPlex/);
    expect(host!.textContent).not.toMatch(/not specified/i);
  });
  it("is listed once, and chosen, when an earlier MultiPlex area is reused", () => {
    mount({ ...unregistered, reuse: { identity: { deviceId: PLACEHOLDER.deviceId, modeKey: "multiplex", profileId: PLACEHOLDER.profileId }, unitName: "Machine not specified", readings: [] } });
    expect([...machineSelect().options].map((o) => o.textContent).filter((l) => /xcell/i.test(l ?? ""))).toEqual(["Apilus xCell Pur"]);
    expect(shown()).toEqual(["Apilus xCell Pur"]);
    expect(host!.textContent).not.toMatch(/not specified/i);
  });
});
describe("the panel acts on the host form's MultiPlex request (there is no second selector here)", () => {
  const rerender = (extra: Record<string, unknown>) =>
    act(() => root!.render(createElement(MachineFirstSetupPanel, { devices: [UNIT], scope: SCOPE, catalogue: MACHINE_CATALOGUE, legacyMachine: LEGACY, multiplexRoute: ROUTE, ...extra } as never)));
  it("no xCell-mode selector exists at all", () => {
    mount();
    set(machineSelect(), "legacy:xcell");
    expect(modeSelect()).toBeNull();
  });
  it("a request for MultiPlex selects the routed unit with the multiplex mode (native) while the selector still reads xCell", async () => {
    const seen: unknown[] = []; const kinds: string[] = [];
    const onSelectMachine = vi.fn(async () => ({ ok: true }));
    const outcomes: unknown[] = [];
    const onMultiplexOutcome = (seq: number, o: string) => outcomes.push([seq, o]);
    mount({ onSelectMachine, onResolvedChoice: (c: unknown) => seen.push(c), onKindChange: (k: string) => kinds.push(k), onMultiplexOutcome });
    set(machineSelect(), "legacy:xcell");
    await act(async () => { await Promise.resolve(); });
    rerender({ onSelectMachine, onResolvedChoice: (c: unknown) => seen.push(c), onKindChange: (k: string) => kinds.push(k), onMultiplexOutcome, multiplexRequest: { seq: 1, want: true } });
    await act(async () => { await Promise.resolve(); });
    expect(outcomes, "an applied request is reported EXACTLY once, under its token").toEqual([[1, "applied"]]);
    expect(seen.at(-1)).toEqual({ deviceId: "unit-1", modeKey: "multiplex" });
    expect(kinds.at(-1)).toBe("native");
    expect(machineSelect().value).toBe("legacy:xcell");
    expect(host!.textContent).not.toMatch(/Dectro xCell/i);
  });
  it("the same sequence again changes nothing; a request to leave returns to the existing workflow", async () => {
    const seen: unknown[] = []; const kinds: string[] = [];
    const common = { onSelectMachine: vi.fn(async () => ({ ok: true })), onResolvedChoice: (c: unknown) => seen.push(c), onKindChange: (k: string) => kinds.push(k) };
    mount(common);
    set(machineSelect(), "legacy:xcell");
    await act(async () => { await Promise.resolve(); });
    rerender({ ...common, multiplexRequest: { seq: 1, want: true } });
    await act(async () => { await Promise.resolve(); });
    rerender({ ...common, multiplexRequest: { seq: 2, want: false } });
    await act(async () => { await Promise.resolve(); });
    expect(kinds.at(-1)).toBe("legacy");
    expect(seen.at(-1)).toEqual({ deviceId: null, modeKey: null, legacy: true });
  });
  it("THE FREEZE WINS (P1): a request made while a save is pending is dropped, and is not applied when the freeze lifts", async () => {
    const seen: unknown[] = []; const kinds: string[] = [];
    const outcomes: unknown[] = [];
    const common = { onSelectMachine: vi.fn(async () => ({ ok: true })), onResolvedChoice: (c: unknown) => seen.push(c), onKindChange: (k: string) => kinds.push(k), onMultiplexOutcome: (seq: number, o: string) => outcomes.push([seq, o]) };
    mount({ ...common, settingDraftFrozen: true });
    set(machineSelect(), "legacy:xcell");
    rerender({ ...common, settingDraftFrozen: true, multiplexRequest: { seq: 1, want: true } });
    await act(async () => { await Promise.resolve(); });
    expect(outcomes, "a request refused by the freeze is REPORTED as not applied, so the host never waits on it").toEqual([[1, "not_applied"]]);
    expect(kinds.at(-1)).toBe("legacy");
    expect(seen.some((c) => (c as { modeKey?: string } | null)?.modeKey === "multiplex")).toBe(false);
    rerender({ ...common, settingDraftFrozen: false, multiplexRequest: { seq: 1, want: true } });
    await act(async () => { await Promise.resolve(); });
    expect(kinds.at(-1), "the dropped request is not replayed").toBe("legacy");
  });
  it("HALF 1 (selectionPending): a request made while a machine pick is still pending is dropped", async () => {
    const seen: unknown[] = []; const kinds: string[] = [];
    const common = { onSelectMachine: vi.fn(() => new Promise(() => undefined)), onResolvedChoice: (c: unknown) => seen.push(c), onKindChange: (k: string) => kinds.push(k) };
    mount(common);
    set(machineSelect(), "legacy:xcell");
    const held: unknown[] = [];
    rerender({ ...common, onMultiplexOutcome: (seq: number, o: string) => held.push([seq, o]), multiplexRequest: { seq: 1, want: true } });
    await act(async () => { await Promise.resolve(); });
    expect(held, "held, not decided: nothing is reported until the pick settles").toEqual([]);
    expect(seen.some((c) => (c as { modeKey?: string } | null)?.modeKey === "multiplex")).toBe(false);
    expect(kinds.at(-1)).not.toBe("native");
  });
  it("HALF 2 (identityFrozen via revisionUnresolved): a request made while a save is unresolved is dropped", async () => {
    const { DraftRegistryProvider, useDraftRegistryState } = await import("@/components/machines/draft-registry");
    function UnresolvedHost({ children }: { children?: unknown }) {
      const { api } = useDraftRegistryState();
      return createElement(DraftRegistryProvider, { api, view: { anyDraft: true, anyUnresolved: true }, children } as never);
    }
    const seen: unknown[] = []; const kinds: string[] = [];
    const common = { onSelectMachine: vi.fn(async () => ({ ok: true })), onResolvedChoice: (c: unknown) => seen.push(c), onKindChange: (k: string) => kinds.push(k) };
    const render = (extra: Record<string, unknown>) =>
      act(() => root!.render(createElement(UnresolvedHost, null, createElement(MachineFirstSetupPanel, {
        devices: [UNIT], scope: SCOPE, catalogue: MACHINE_CATALOGUE, legacyMachine: LEGACY, multiplexRoute: ROUTE, ...common, ...extra,
      } as never)) as never));
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    render({});
    await act(async () => { await Promise.resolve(); });
    render({ initialLegacyChosen: true });
    await act(async () => { await Promise.resolve(); });
    render({ initialLegacyChosen: true, multiplexRequest: { seq: 1, want: true } });
    await act(async () => { await Promise.resolve(); });
    expect(seen.some((c) => (c as { modeKey?: string } | null)?.modeKey === "multiplex")).toBe(false);
    expect(kinds.at(-1)).not.toBe("native");
  });
  it("a SAVED area ignores a request: it keeps the identity it was saved with", async () => {
    const onSelectMachine = vi.fn(async () => ({ ok: true }));
    mount({ blockId: "b1", initialLegacyChosen: true, onSelectMachine });
    const outcomes: unknown[] = [];
    rerender({ blockId: "b1", initialLegacyChosen: true, onSelectMachine, onMultiplexOutcome: (seq: number, o: string) => outcomes.push([seq, o]), multiplexRequest: { seq: 1, want: true } });
    await act(async () => { await Promise.resolve(); });
    expect(onSelectMachine).not.toHaveBeenCalled();
    expect(outcomes).toEqual([[1, "not_applied"]]);
  });
});
describe("Settings > Machines shows no second xCell", () => {
  async function registerModels(publishedFor: (p: { profileId: string; modes: { key: string; availability: string }[] }) => string[], live: { profileId: string }[], allowed = true) {
    const { activeProfiles } = await import("@/lib/machines/profile-contract");
    const { listableProfiles } = await import("@/lib/machines/listable-profiles");
    const { machineModelLabel, registrableProfiles } = await import("@/lib/machines/display-name");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { MachineRegisterForm } = await import("@/components/machines/machine-register-form");
    const listable = listableProfiles(activeProfiles(MACHINE_CATALOGUE), publishedFor as never);
    const models = registrableProfiles(listable, live, allowed).map((p) => ({ profileId: p.profileId, label: machineModelLabel(p) }));
    const html = renderToStaticMarkup(createElement(MachineRegisterForm, { models, register: async () => ({ ok: true }) } as never));
    return { models, html };
  }
  const allPublished = (p: { modes: { key: string; availability: string }[] }) => p.modes.filter((m) => m.availability === "active").map((m) => m.key);
  it("PUBLISHED and none registered: the owner is offered ONE xCell model, labelled with its Settings name 'Apilus xCell Pur' (HON-81)", async () => {
    const { models, html } = await registerModels(allPublished, []);
    expect(models.filter((m) => m.profileId === "dectro-apilus:xcell-pur").map((m) => m.label)).toEqual(["Apilus xCell Pur"]);
    expect(html).toContain("Apilus xCell Pur");
    expect(html).not.toContain("Dectro xCell");
  });
  it("UNPUBLISHED: stays hidden", async () => {
    const { models } = await registerModels((p) => (p.profileId === "dectro-apilus:xcell-pur" ? [] : allPublished(p)), []);
    expect(models.map((m) => m.profileId)).not.toContain("dectro-apilus:xcell-pur");
    expect(models.length).toBeGreaterThan(0);
  });
  it("a studio that already has its xCell unit is not offered a second", async () => {
    const { models } = await registerModels(allPublished, [{ profileId: "dectro-apilus:xcell-pur" }]);
    expect(models.map((m) => m.profileId)).not.toContain("dectro-apilus:xcell-pur");
  });
  it("a studio that is not on the rollout allowlist is offered no xCell even though it is published", async () => {
    const { models } = await registerModels(allPublished, [], false);
    expect(models.map((m) => m.profileId)).not.toContain("dectro-apilus:xcell-pur");
    expect(models.map((m) => m.profileId)).toContain("dectro-apilus:senior-3g");
  });
});

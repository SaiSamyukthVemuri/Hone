// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { StudioMachinesForm } = await import("@/components/machines/studio-machines-form");
const { STUDIO_MACHINE_MODELS } = await import("@/lib/machines/studio-machine-settings");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = root = null; });

const PUR = "dectro-apilus:xcell-pur";
const PRO = "dectro-apilus:xcell-pro";
const SEN = "dectro-apilus:senior-3g";
const models = STUDIO_MACHINE_MODELS.map((m) => ({ modelId: m.modelId, family: m.family, name: m.name, chartable: m.chartable }));
type State = { enabled: string[]; defaultModel: string };
function mount(initial: State, over: Record<string, unknown> = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(StudioMachinesForm, { models, initial, setModel: async () => ({ ok: true, state: initial }), setDefault: async () => ({ ok: true, state: initial }), ...over } as never)));
}
const sw = (id: string) => host!.querySelector(`[data-testid="studio-machine-switch-${id}"]`) as HTMLInputElement;
const select = () => host!.querySelector('[data-testid="studio-machine-default"]') as HTMLSelectElement;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe("Machines used in treatments", () => {
  it("lists the four Dectro models under one Dectro heading, each with its own switch showing what is on", () => {
    mount({ enabled: [PUR, SEN], defaultModel: PUR });
    expect([...host!.querySelectorAll("h4")].map((h) => h.textContent)).toEqual(["Dectro"]);
    expect([...host!.querySelectorAll('[role="switch"]')].map((e) => (e as HTMLInputElement).checked)).toEqual([true, false, true, false]);
    expect(host!.textContent).toContain("Apilus XCell Pur");
    expect(host!.textContent).toContain("Apilus XCell Pro");
    expect(host!.textContent).toContain("Apilus Senior 3G");
    expect(host!.textContent).toContain("Apilus Junior 3G");
  });

  it("the default offers only the models that are on, and its own switch cannot be turned off", () => {
    mount({ enabled: [PUR, SEN], defaultModel: SEN });
    expect([...select().options].map((o) => o.value)).toEqual([PUR, SEN]);
    expect(select().value).toBe(SEN);
    expect(sw(SEN).disabled).toBe(true);
    expect(sw(PUR).disabled).toBe(false);
    expect(host!.querySelector(`[data-testid="studio-machine-note-${SEN}"]`)?.textContent).toBe("Default machine");
  });

  it("XCell Pro is listed but cannot be switched on yet, and says so", () => {
    mount({ enabled: [PUR], defaultModel: PUR });
    expect(sw(PRO).disabled).toBe(true);
    expect(host!.querySelector(`[data-testid="studio-machine-note-${PRO}"]`)?.textContent).toBe("Not available yet");
  });

  it("a change shows what the database returned; a refusal shows its sentence and keeps the state", async () => {
    const next: State = { enabled: [PUR, SEN], defaultModel: PUR };
    const calls: unknown[] = [];
    mount({ enabled: [PUR], defaultModel: PUR }, { setModel: async (...a: unknown[]) => { calls.push(a); return { ok: true, state: next }; } });
    act(() => sw(SEN).click());
    await flush();
    expect(calls).toEqual([[SEN, true]]);
    expect(sw(SEN).checked).toBe(true);
    expect(host!.querySelector('[data-testid="studio-machines-message"]')?.textContent).toBe("Apilus Senior 3G turned on.");
    act(() => root?.unmount());
    host?.remove();
    mount({ enabled: [PUR, SEN], defaultModel: PUR }, { setDefault: async () => ({ ok: false, error: "Turn this machine on before making it the default." }) });
    act(() => {
      select().value = SEN;
      select().dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    expect(host!.querySelector('[data-testid="studio-machines-message"]')?.textContent).toBe("Turn this machine on before making it the default.");
    expect(select().value).toBe(PUR);
  });
});

describe("the server's state", () => {
  it("a re-render with new server state updates the switches and KEEPS the confirmation just shown (no remount)", async () => {
    const after: State = { enabled: [PUR, SEN], defaultModel: SEN };
    const props = { models, setModel: async () => ({ ok: true, state: after }), setDefault: async () => ({ ok: true, state: after }) };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(StudioMachinesForm, { ...props, initial: { enabled: [PUR, SEN], defaultModel: PUR } } as never)));
    act(() => {
      select().value = SEN;
      select().dispatchEvent(new Event("change", { bubbles: true }));
    });
    await flush();
    act(() => root!.render(createElement(StudioMachinesForm, { ...props, initial: after } as never)));
    expect(host!.querySelector('[data-testid="studio-machines-message"]')?.textContent).toBe("Default machine saved.");
    act(() => root!.render(createElement(StudioMachinesForm, { ...props, initial: { enabled: [PUR, SEN, "dectro-apilus:junior-3g"], defaultModel: SEN } } as never)));
    expect(sw("dectro-apilus:junior-3g").checked, "a model switched on elsewhere shows on").toBe(true);
  });
});

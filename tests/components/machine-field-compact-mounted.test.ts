// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/clients/c1/sessions/s1" }));
vi.mock("@/lib/machines/machine-queries", async (orig) => ({ ...(await orig<object>()), listStudioMachines: vi.fn() }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<object>()), studioHasLegacyMachineHistory: vi.fn() }));
vi.mock("@/lib/machines/xcell-standing", async (orig) => ({ ...(await orig<object>()), readXcellStanding: vi.fn(async () => "used") }));
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { MachineFirstSetupConnected } from "@/components/machines/machine-first-setup-connected";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { legacyMachineOffer } from "@/lib/machines/legacy-machine";
import { listStudioMachines } from "@/lib/machines/machine-queries";
import { readSoleMachine } from "@/lib/machines/sole-machine";
import { catalogueForRuntime } from "@/lib/machines/synthetic-profile";
import { readXcellStanding } from "@/lib/machines/xcell-standing";
import { studioHasLegacyMachineHistory } from "@/lib/supabase/queries";
import { NO_MACHINE_REGISTERED } from "@/lib/machines/owner-input-copy";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const listed = vi.mocked(listStudioMachines);
const history = vi.mocked(studioHasLegacyMachineHistory);
const LEGACY = { profileId: "dectro-apilus:xcell", label: "Apilus xCell Pur" };
const PROFILE = {
  profileId: "fixture:m", version: 1, manufacturer: "Fixture", model: "Mounted", availability: "active", availabilityReason: null, openQuestions: [], options: [], maxPulseGroups: 1,
  modes: [{ key: "galvanic", nativeLabel: "Galvanic", stages: [{ key: "main", nativeLabel: null, fields: [{ key: "galvanic_time", nativeLabel: "Time", unit: "s", decimals: 0, required: false, min: 1, max: 999 }] }] }],
};
const unit = (deviceId: string, displayName: string) => ({ deviceId, studioId: "st1", profileId: "fixture:m", profileVersion: 1, displayName, installedOptions: [], retiredAt: null });
const CTX = {
  scope: { studioId: "st1", practitionerId: "p1" }, devices: [] as unknown[], inventoryReason: NO_MACHINE_REGISTERED as string | null, rolloutNotice: null, remembered: null as unknown, rememberedUnavailable: null, persistence: { kind: "database", persisted: true },
  catalogue: [PROFILE], canManageMachines: true, priorSetup: [], recordedSetup: [], priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null, restoredSelection: null,
  legacyMachine: LEGACY as typeof LEGACY | null, multiplexRoute: null, clientLastMachine: null, defaultMachine: null,
};
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
const onIdentityDraft = vi.fn();
const onKindChange = vi.fn();
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function show(view: "new" | "current", load: () => Promise<unknown>, more: object = {}) {
  await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } },
    h(MachineFirstSetupConnected, { clientId: "c1", sessionId: "s1", blockId: null, load, onIdentityDraft, onKindChange, ...more } as never))));
}
const EXPLANATION = "Record which machine you are working on";

beforeEach(() => {
  onIdentityDraft.mockReset();
  onKindChange.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("the machine field where a studio's machine switches are off", () => {
  it("New names the only possible machine as plain text, reads nothing, asks for nothing and stores nothing", async () => {
    const load = vi.fn(async () => CTX);
    await show("new", load, { soleMachine: "Apilus xCell Pur" });
    expect(host.textContent).toBe("MachineApilus xCell Pur");
    expect(host.querySelectorAll("button, select")).toHaveLength(0);
    expect(load).not.toHaveBeenCalled();
    expect(onIdentityDraft).not.toHaveBeenCalled();
    expect(onKindChange).not.toHaveBeenCalled();
  });

  it("New keeps one press for a studio with several machines, and that press chooses as before", async () => {
    const load = vi.fn(async () => ({ ...CTX, devices: [unit("u1", "Room 1"), unit("u2", "Room 2")], inventoryReason: null, remembered: { deviceId: "u2", modeKey: "galvanic" } }));
    await show("new", load);
    expect(host.textContent).toBe("MachineChoose machine");
    expect(load).not.toHaveBeenCalled();
    await act(async () => byId("machine-first-open")!.click());
    expect((byId("machine-select") as HTMLSelectElement).value).toBe("u2");
  });

  it("New never names a machine on a saved area that has none stored", async () => {
    await show("new", async () => CTX, { blockId: "b1", soleMachine: "Apilus xCell Pur" });
    expect(host.textContent).toBe("MachineChoose machine");
  });

  it("New says when the machines cannot be read, and the next press tries again", async () => {
    const load = vi.fn(async (): Promise<unknown> => { throw new Error("offline"); });
    await show("new", load);
    await act(async () => byId("machine-first-open")!.click());
    expect(host.textContent).toContain("Your machines could not be loaded.");
    load.mockImplementation(async () => ({ ...CTX, devices: [unit("u1", "Room 1")] }));
    await act(async () => byId("machine-first-open")!.click());
    expect(byId("machine-select")).not.toBeNull();
  });

  it("New keeps the small field while a pilot studio's machine is being read", async () => {
    let answer: (ctx: unknown) => void = () => undefined;
    await show("new", () => new Promise<unknown>((resolve) => { answer = resolve; }), { openOnMount: true });
    expect(host.textContent).toBe("MachineLoading…");
    await act(async () => answer(CTX));
    expect(byId("machine-first-panel")).not.toBeNull();
  });

  it("Classic keeps its words and its button", async () => {
    await show("current", async () => CTX, { soleMachine: "Apilus xCell Pur" });
    expect(host.textContent).toContain(EXPLANATION);
    await act(async () => byId("machine-first-open")!.click());
    expect((byId("machine-select") as HTMLSelectElement).value).toBe("");
  });

  it("the page hands the name down to the open form", async () => {
    await act(async () => root.render(h(ChartingViewContext.Provider, { value: { view: "new", setView: vi.fn(), notice: null } },
      h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [], soleMachine: "Apilus xCell Pur" } as never))));
    expect(byId("machine-single")!.textContent).toBe("Apilus xCell Pur");
  });
});

describe("which studio has only one possible machine", () => {
  const live = (profileId: string, retiredAt: string | null = null) => ({ ...unit("d1", "Room 1"), profileId, retiredAt });
  const ask = async (value: unknown[], charted = true, ok = true) => {
    listed.mockResolvedValue((ok ? { ok, value } : { ok, error: "x" }) as never);
    history.mockResolvedValue(charted);
    return readSoleMachine({} as never, "st1");
  };
  it("names the xCell where areas were charted and nothing else can be picked", async () => {
    const name = legacyMachineOffer(catalogueForRuntime())!.label;
    expect(name).toContain("xCell");
    expect(await ask([])).toBe(name);
    expect(await ask([live("dectro-apilus:xcell-pur")])).toBe(name);
    expect(await ask([live("dectro-apilus:senior-3g", "2026-01-01")])).toBe(name);
  });
  it("names nothing beside another machine, without any charted area, or when something cannot be read", async () => {
    expect(await ask([live("dectro-apilus:senior-3g")])).toBeNull();
    expect(await ask([], false)).toBeNull();
    expect(await ask([], true, false)).toBeNull();
    for (const standing of ["removed", "unknown"] as const) {
      vi.mocked(readXcellStanding).mockResolvedValueOnce(standing);
      expect(await ask([]), standing).toBeNull();
    }
    history.mockRejectedValue(new Error("offline"));
    expect(await readSoleMachine({} as never, "st1")).toBeNull();
  });
});

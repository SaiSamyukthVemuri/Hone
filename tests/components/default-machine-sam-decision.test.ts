// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { StudioDevice } from "@/lib/machines/selection";
const seen = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
const actions = vi.hoisted(() => ({ remember: vi.fn(async () => ({ ok: true })), clear: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/components/machines/machine-first-setup-panel", () => ({
  MachineFirstSetupPanel: (p: Record<string, unknown>) => {
    seen.props = p;
    return null;
  },
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", () => ({
  rememberMachineSelectionAction: actions.remember,
  clearMachineSelectionAction: actions.clear,
}));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MachineFirstSetupConnected } = await import("@/components/machines/machine-first-setup-connected");
const { ChartingViewContext } = await import("@/components/charting-view-context");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SENIOR = MACHINE_CATALOGUE.find((p) => p.profileId === "dectro-apilus:senior-3g" && p.availability === "active")!;
const JUNIOR = MACHINE_CATALOGUE.find((p) => p.profileId === "dectro-apilus:junior-3g" && p.availability === "active") ?? SENIOR;
const unit = (deviceId: string, profile = SENIOR): StudioDevice => ({
  deviceId, studioId: "st", profileId: profile.profileId, profileVersion: profile.version, displayName: deviceId, installedOptions: [], retiredAt: null,
});
const seniorRoom1 = unit("senior-room-1");
const seniorRoom2 = unit("senior-room-2");
const junior = unit("junior-room-3", JUNIOR);
const ctx = (over: Record<string, unknown> = {}) => ({
  scope: { studioId: "st", practitionerId: "p" }, devices: [seniorRoom1, seniorRoom2, junior], inventoryReason: null, remembered: null, rememberedUnavailable: null,
  persistence: { kind: "database", persisted: true }, catalogue: MACHINE_CATALOGUE, canManageMachines: false, priorSetup: [], recordedSetup: [],
  priorSetupUnavailable: false, recordedSetupUnavailable: false, unitNames: {}, suggestedMachine: null, restoredSelection: null, clientLastMachine: null,
  legacyMachine: null, multiplexRoute: null, defaultMachine: null, ...over,
});
let host: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); host = root = null; seen.props = null; vi.clearAllMocks(); });

async function mount(over: { ctx?: Record<string, unknown>; props?: Record<string, unknown> } = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const c = ctx(over.ctx);
  await act(async () =>
    root!.render(
      createElement(
        ChartingViewContext.Provider,
        { value: { view: "new", setView: () => undefined, notice: null } },
        createElement(MachineFirstSetupConnected, { clientId: "c1", sessionId: "s2", load: async () => c, ...(over.props ?? {}) } as never),
      ),
    ),
  );
  const open = host.querySelector<HTMLButtonElement>('[data-testid="machine-first-open"]');
  if (open) await act(async () => open.click());
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
  return seen.props!;
}
const opensOn = (p: Record<string, unknown>) =>
  (p.initialDeviceId as string | null) ?? ((p.onlyChoice as { deviceId?: string } | null)?.deviceId ?? null);

describe("Sam, 17 Dec: the studio default beats a practitioner's last pick (HON-129)", () => {
  it("studio default Senior; she picked Junior last appointment (never stored, see below); the next appointment opens on Senior", async () => {
    const p = await mount({ ctx: { remembered: null, defaultMachine: { kind: "native", deviceId: seniorRoom1.deviceId } } });
    expect(opensOn(p)).toBe(seniorRoom1.deviceId);
  });

  it("two Seniors of the same model: the owner's Room 2 is the one chosen, not the lower id", async () => {
    const p = await mount({ ctx: { defaultMachine: { kind: "native", deviceId: seniorRoom2.deviceId } } });
    expect(opensOn(p)).toBe(seniorRoom2.deviceId);
  });

  it("with no studio default and three machines, nothing is selected", async () => {
    const p = await mount();
    expect(opensOn(p)).toBeNull();
  });

  it("rank 3: an explicitly configured practitioner default, when one exists, comes before the studio default", async () => {
    const p = await mount({ ctx: { remembered: { deviceId: junior.deviceId, modeKey: null }, defaultMachine: { kind: "native", deviceId: seniorRoom1.deviceId } } });
    expect(opensOn(p)).toBe(junior.deviceId);
  });

  it("a machine chosen in an earlier area of THIS visit carries forward", async () => {
    const p = await mount({ ctx: { clientLastMachine: { deviceId: junior.deviceId, modeKey: null, legacy: false }, defaultMachine: { kind: "native", deviceId: seniorRoom1.deviceId } } });
    expect(opensOn(p)).toBe(junior.deviceId);
  });

  it("a saved area reopens on its own machine, whatever the defaults", async () => {
    const p = await mount({
      ctx: { defaultMachine: { kind: "native", deviceId: seniorRoom2.deviceId } },
      props: { blockId: "b1", savedIdentity: { profileId: JUNIOR.profileId, deviceId: junior.deviceId, modeKey: null } },
    });
    expect(p.onlyChoice).toBeNull();
    expect((p.restoredSelection as { deviceId: string }).deviceId).toBe(junior.deviceId);
  });

  it("choosing a machine for one appointment never saves it as her preference", async () => {
    const p = await mount();
    const choose = p.onSelectMachine as (c: { deviceId: string | null; modeKey: string | null; legacy?: boolean }) => Promise<unknown>;
    await act(async () => void (await choose({ deviceId: junior.deviceId, modeKey: null })));
    await act(async () => void (await choose({ deviceId: null, modeKey: null })));
    expect(actions.remember).not.toHaveBeenCalled();
    expect(actions.clear).not.toHaveBeenCalled();
  });
});

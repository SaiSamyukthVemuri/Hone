// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({ addElectrolysisEntryAction: vi.fn() }));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { registeredGuardCount } = await import("@/lib/sessions/use-unsaved-guard");
const { NextVisitNoteForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/NextVisitNoteForm");
const { SimplifiedEntryForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/simplified-entry-form");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BLOCK = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: null, apilus_modality: null, energy_level: null,
  minutes_performed: null, machine_frequency: null, primary_area: "Upper lip", side: "center", custom_area_detail: null,
  probe_key: null, probe_lot_number: null, probe_lot_confirmed: false, block_notes: null, machine_profile_id: null,
  studio_machine_id: null, machine_mode_key: null, updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  document.querySelectorAll("a[data-away]").forEach((a) => a.remove());
});
async function mount(el: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
}
const type = (el: HTMLTextAreaElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
async function clickAwayLink() {
  const a = document.createElement("a");
  a.href = "/calendar";
  a.dataset.away = "1";
  a.textContent = "Calendar";
  document.body.appendChild(a);
  const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  await act(async () => {
    a.dispatchEvent(ev);
  });
  return ev;
}

describe("unsaved charting entries ask before leaving (PERF-02)", () => {
  it("a typed next-visit note arms the leave guard and a nav link opens the Leave prompt", async () => {
    await mount(createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "", action: vi.fn() as never }));
    expect(registeredGuardCount()).toBe(0);
    await type(host!.querySelector("textarea") as HTMLTextAreaElement, "Bring numbing cream next time");
    expect(registeredGuardCount()).toBe(1);
    const ev = await clickAwayLink();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.body.textContent).toMatch(/Leave without saving\?/);
  });

  it("an untouched next-visit note arms nothing", async () => {
    await mount(createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "Saved earlier", action: vi.fn() as never }));
    expect(registeredGuardCount()).toBe(0);
  });

  it("a pass entry with typed notes arms the leave guard and a nav link opens the Leave prompt", async () => {
    await mount(createElement(SimplifiedEntryForm, { block: BLOCK as never, sessionId: "s1", clientId: "c1" }));
    expect(registeredGuardCount()).toBe(0);
    await type(host!.querySelector('[data-testid="additional-notes"]') as HTMLTextAreaElement, "Client flinched at the chin");
    expect(registeredGuardCount()).toBe(1);
    const ev = await clickAwayLink();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.body.textContent).toMatch(/Leave without saving\?/);
  });
});

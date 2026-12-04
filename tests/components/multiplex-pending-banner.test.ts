// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// HON-8 (Insurance P2): the offer on a legacy area with a MultiPlex look-alike. "Finish" lists the readings to be retired and calls the RETIRE-ONLY action, never
// the create. "Keep both areas" dismisses it and calls nothing.
const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
const acts = vi.hoisted(() => ({ finishMultiplexSwitchAction: vi.fn(), areaPhotoCountAction: vi.fn(), convertAreaToMultiplexAction: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/convert-multiplex-actions", () => acts);

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { MultiplexPendingBanner } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/MultiplexPendingBanner");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
beforeEach(() => {
  vi.clearAllMocks();
  try { window.localStorage.clear(); } catch { /* none */ }
  acts.areaPhotoCountAction.mockResolvedValue({ ok: true, count: 2 });
  acts.finishMultiplexSwitchAction.mockResolvedValue({ ok: true });
});
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });
const byId = (id: string) => host!.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
async function mount() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(MultiplexPendingBanner, { clientId: "c1", sessionId: "s1", blockId: "L", legacyUpdatedAt: "2026-06-01T10:00:00.000Z", legacyPassIds: ["p1"], twinBlockId: "N", groups: [{ title: "This area", rows: [{ label: "Modality", value: "Picoflash" }] }, { title: "Pass 1 of 2", rows: [{ label: "Thermolysis intensity", value: "40%" }] }, { title: "Pass 2 of 2", rows: [{ label: "Thermolysis intensity", value: "55%" }, { label: "Notes", value: "second pass note" }] }], passCount: 2, carried: [{ label: "Body areas", value: "Chin (left)" }] })));
}

describe("the look-alike offer", () => {
  it("opens a panel that lists the readings and the photos, and finish calls the retire-only action with the twin", async () => {
    await mount();
    expect(byId("multiplex-finish-confirm"), "nothing to confirm until it is opened").toBeNull();
    await act(async () => { byId("multiplex-convert-pending-finish")!.click(); });
    await act(async () => { await Promise.resolve(); });
    const listed = host!.querySelector('[data-testid="multiplex-finish-readings"]')!.textContent ?? "";
    for (const part of ["Picoflash", "Pass 1 of 2", "40%", "Pass 2 of 2", "55%", "second pass note"]) expect(listed, "every pass that will be voided is listed").toContain(part);
    expect(host!.querySelector('[data-testid="multiplex-finish-carried"]')!.textContent, "what carries forward is separate from the history").toContain("Chin (left)");
    expect(host!.querySelector('[data-testid="multiplex-finish-pass-count"]')!.textContent).toBe("2 passes in this area are removed with it.");
    expect(host!.querySelector('[data-testid="multiplex-finish-photos"]')!.textContent).toMatch(/^2 photos are attached/);
    await act(async () => { byId("multiplex-finish-confirm")!.click(); });
    expect(acts.finishMultiplexSwitchAction).toHaveBeenCalledWith({ clientId: "c1", sessionId: "s1", legacyBlockId: "L", twinBlockId: "N", legacyUpdatedAt: "2026-06-01T10:00:00.000Z", legacyPassIds: ["p1"], legacyCaptureIds: [] });
    expect(acts.convertAreaToMultiplexAction, "the offer can never create an area").not.toHaveBeenCalled();
    expect(nav.refresh).toHaveBeenCalled();
  });
  it("a late pass that was set aside is told to the practitioner before the page refreshes", async () => {
    acts.finishMultiplexSwitchAction.mockResolvedValue({ ok: true, notice: "A pass added while switching was set aside with the earlier area; re-enter it in the MultiPlex area if you need it." });
    await mount();
    await act(async () => { byId("multiplex-convert-pending-finish")!.click(); });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { byId("multiplex-finish-confirm")!.click(); });
    expect(host!.querySelector('[data-testid="multiplex-finish-notice"]')!.textContent).toMatch(/A pass added while switching was set aside/);
    expect(nav.refresh, "not refreshed away until it is read").not.toHaveBeenCalled();
    await act(async () => { byId("multiplex-finish-continue")!.click(); });
    expect(nav.refresh).toHaveBeenCalled();
  });
  it("Keep both areas dismisses the offer, calls nothing, and stays dismissed on remount", async () => {
    await mount();
    await act(async () => { byId("multiplex-keep-both")!.click(); });
    expect(byId("multiplex-convert-pending")).toBeNull();
    expect(acts.finishMultiplexSwitchAction).not.toHaveBeenCalled();
    expect(acts.convertAreaToMultiplexAction).not.toHaveBeenCalled();
    act(() => root!.unmount()); host!.remove();
    await mount();
    expect(byId("multiplex-convert-pending")).toBeNull();
  });
});

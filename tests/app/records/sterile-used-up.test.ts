// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rpc: vi.fn(), practitioner: vi.fn(), revalidate: vi.fn(), action: vi.fn(), refresh: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidate }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.refresh }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.practitioner }));

import { setSterileItemUsedUpAction } from "@/app/(app)/records/actions";
import { SterileUsedUpControl } from "@/app/(app)/records/sterile-used-up-control";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ITEM = "0b0b0b0b-3070-4307-8307-000000000307";
const STUDIO = "0c0c0c0c-3070-4307-8307-000000000307";

describe("setSterileItemUsedUpAction", () => {
  beforeEach(() => {
    m.rpc.mockReset();
    m.practitioner.mockResolvedValue({ practitioner: { id: "p", active: true }, studio: { id: STUDIO } });
  });

  it("calls the attributed command for the current studio and revalidates Records", async () => {
    m.rpc.mockResolvedValue({ data: [{ result: "marked", used_up_on: "2026-12-17" }], error: null });
    expect(await setSterileItemUsedUpAction(ITEM, true)).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledWith("set_sterile_item_used_up", { p_studio_id: STUDIO, p_item_id: ITEM, p_used_up: true });
    expect(m.revalidate).toHaveBeenCalledWith("/records");
  });

  it("undo clears it through the same command", async () => {
    m.rpc.mockResolvedValue({ data: [{ result: "undone", used_up_on: null }], error: null });
    expect(await setSterileItemUsedUpAction(ITEM, false)).toEqual({ ok: true });
    expect(m.rpc).toHaveBeenCalledWith("set_sterile_item_used_up", { p_studio_id: STUDIO, p_item_id: ITEM, p_used_up: false });
  });

  it("refuses a malformed id without calling the database", async () => {
    expect((await setSterileItemUsedUpAction("not-a-uuid", true)).ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("names the condition when the lot is not in this studio", async () => {
    m.rpc.mockResolvedValue({ data: [{ result: "not_found", used_up_on: null }], error: null });
    expect(await setSterileItemUsedUpAction(ITEM, true)).toEqual({ ok: false, error: "That record isn't in your studio's records." });
  });

  it("an inactive practitioner is refused", async () => {
    m.practitioner.mockResolvedValue({ practitioner: { id: "p", active: false }, studio: { id: STUDIO } });
    expect((await setSterileItemUsedUpAction(ITEM, true)).ok).toBe(false);
    expect(m.rpc).not.toHaveBeenCalled();
  });
});

describe("SterileUsedUpControl", () => {
  let root: Root;
  let el: HTMLDivElement;
  beforeEach(() => {
    el = document.createElement("div");
    document.body.appendChild(el);
    root = createRoot(el);
    m.action.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    el.remove();
  });

  it("offers Mark used up on a lot in stock, and calls the action once", async () => {
    m.action.mockResolvedValue({ ok: true });
    act(() => root.render(h(SterileUsedUpControl, { itemId: ITEM, usedUpOn: null, action: m.action })));
    const button = el.querySelector<HTMLButtonElement>('[data-testid="sterile-used-up-toggle"]')!;
    expect(button.textContent).toBe("Mark used up");
    await act(async () => button.click());
    expect(m.action).toHaveBeenCalledWith(ITEM, true);
    expect(el.querySelector('[role="dialog"]')).toBeNull();
  });

  it("shows the date and offers Undo on a used-up lot", async () => {
    m.action.mockResolvedValue({ ok: true });
    act(() => root.render(h(SterileUsedUpControl, { itemId: ITEM, usedUpOn: "2026-12-10", action: m.action })));
    expect(el.textContent).toContain("Used up: 2026-12-10");
    const button = el.querySelector<HTMLButtonElement>('[data-testid="sterile-used-up-toggle"]')!;
    expect(button.textContent).toBe("Undo used up");
    await act(async () => button.click());
    expect(m.action).toHaveBeenCalledWith(ITEM, false);
  });

  it("shows a refusal inline", async () => {
    m.action.mockResolvedValue({ ok: false, error: "That record isn't in your studio's records." });
    act(() => root.render(h(SterileUsedUpControl, { itemId: ITEM, usedUpOn: null, action: m.action })));
    await act(async () => el.querySelector<HTMLButtonElement>('[data-testid="sterile-used-up-toggle"]')!.click());
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("That record isn't in your studio's records.");
  });
});

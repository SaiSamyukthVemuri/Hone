// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { ChartingViewContext } from "@/components/charting-view-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { ChartRailProvider, useChartRailSend } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-rail";
import { CopyPreviousAreasPanel } from "@/app/(app)/clients/[id]/sessions/[sessionId]/CopyPreviousAreasPanel";
import * as blockActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();
const inView = (view: "current" | "new", child: React.ReactNode) =>
  h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, child);

const saved = {
  id: "blk-chin", session_id: "s1", sort_order: 0, block_name: null, primary_area: "Chin", side: "left",
  structured_areas: [{ area: "Chin", side: "left" }], custom_area_detail: null,
  mode: "blend", apilus_modality: null, energy_level: 8, minutes_performed: 12, machine_frequency: null,
  probe_label: null, probe_type: null, probe_size: null, probe_lot_number: null, probe_lot_confirmed: false,
  probe_key: null, probe_inventory_item_id: null, numbing_status: null, numbing_notes: null,
  tolerance_rating: 4, reaction_type: null, reaction_notes: null, studio_machine_id: null, machine_profile_id: null,
  machine_mode_key: null, deleted_at: null, created_at: "2026-12-13T00:00:00Z", updated_at: "2026-12-13T00:00:00Z",
  electrolysis_entries: [],
};

function Trigger() {
  const send = useChartRailSend();
  return h("div", null,
    h("button", { type: "button", onClick: () => send?.("new") }, "+ New settings block"),
    h("button", { type: "button", onClick: () => send?.("reuse", "blk-chin") }, "Reuse for another area"));
}

describe("Charting V11: new-block and reuse plumbing", () => {
  it("labels the last-session copy like the reference in New view and leaves Current view as it was", () => {
    const render = (view: "current" | "new") => {
      const el = document.createElement("div");
      el.innerHTML = renderToStaticMarkup(inView(view, h(CopyPreviousAreasPanel, { clientId: "c1", sessionId: "s1" })));
      return el;
    };
    const fresh = render("new");
    expect(fresh.querySelector('[data-testid="copy-previous-fast-start"]')?.textContent).toBe("Copy last session");
    expect(fresh.querySelector('[data-testid="copy-previous-preview"]')?.textContent).toBe("Preview the copy first");
    expect(render("current").querySelector('[data-testid="copy-previous-fast-start"]')?.textContent).toBe("Start from last session");
  });

  it("opens a new draft seeded from the latest saved block for Reuse, and a blank one for + New, without touching saved blocks", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    const tree = inView("new", h(ChartRailProvider, null,
      h(Trigger),
      h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [saved], orphanEntries: [] } as never)));
    await act(async () => root.render(tree));
    expect(el.querySelector("[data-regions]")).toBeNull();
    const button = (t: string) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === t)!;
    await act(async () => button("Reuse for another area").click());
    expect(el.textContent).toContain("Reusing settings from Chin. Choose the new area, then save.");
    expect(el.querySelector("[data-regions]")).not.toBeNull();
    expect(el.querySelector('[data-testid="add-settings-block-cta"]')).toBeNull();
    const form = el.querySelector("#new-settings-block")!.nextElementSibling!;
    expect(Array.from(form.querySelectorAll("button[aria-pressed='true']"), (b) => b.textContent)).toContain("Blend");
    expect(Array.from(form.querySelectorAll("[data-regions] button[aria-pressed='true']"))).toHaveLength(0);
    for (const fn of Object.values(blockActions)) if (typeof fn === "function" && "mock" in fn) expect(fn).not.toHaveBeenCalled();
    await act(async () => root.unmount());

    const el2 = document.createElement("div");
    const root2 = createRoot(el2);
    await act(async () => root2.render(tree));
    await act(async () => Array.from(el2.querySelectorAll("button")).find((b) => b.textContent === "+ New settings block")!.click());
    expect(el2.querySelector("[data-regions]")).not.toBeNull();
    expect(el2.textContent).not.toContain("Reusing settings from");
    expect(Array.from(el2.querySelector("#new-settings-block")!.nextElementSibling!.querySelectorAll("button[aria-pressed='true']"), (b) => b.textContent)).not.toContain("Blend");
    await act(async () => root2.unmount());
  });

});

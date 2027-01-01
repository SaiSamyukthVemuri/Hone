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
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions", () => ({ getWholeSessionCopySourceAction: vi.fn(async () => ({ ok: true, eligible: false })), commitWholeSessionCopyAction: vi.fn() }));
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { ChartingViewContext } from "@/components/charting-view-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { ChartRailProvider, useChartRailSend } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-rail";
import { CopyPreviousAreasPanel } from "@/app/(app)/clients/[id]/sessions/[sessionId]/CopyPreviousAreasPanel";
import * as copyActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions";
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
  return h("button", { type: "button", onClick: () => send?.("new") }, "+ New settings block");
}

describe("Charting V11: new-block and reuse plumbing", () => {
  it("previews the whole last visit in New and saves nothing until it is confirmed", async () => {
    const el = document.createElement("div");
    const root = createRoot(el);
    const onClose = vi.fn();
    await act(async () => root.render(inView("new", h(CopyPreviousAreasPanel, { clientId: "c1", sessionId: "s1", previewOnly: true, onClose }))));
    expect(copyActions.getWholeSessionCopySourceAction).toHaveBeenCalledTimes(1);
    expect(copyActions.commitWholeSessionCopyAction).not.toHaveBeenCalled();
    expect(el.querySelector('[data-testid="copy-previous-fast-start"]')).toBeNull();
    expect(el.textContent).toContain("There's nothing from a previous visit to copy here.");
    await act(async () => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "Close")!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it("opens a blank draft for + New, without touching saved blocks", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    await act(async () => root.render(inView("new", h(ChartRailProvider, null,
      h(Trigger),
      h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [saved], orphanEntries: [], chartFinished: true } as never)))));
    expect(el.querySelector("[data-regions]")).toBeNull();
    await act(async () => Array.from(el.querySelectorAll("button")).find((b) => b.textContent === "+ New settings block")!.click());
    expect(el.querySelector("[data-regions]")).not.toBeNull();
    expect(el.querySelector("[data-copy-note]")).toBeNull();
    expect(Array.from(el.querySelector("[data-focus-editor]")!.querySelectorAll("button[aria-pressed='true']"), (b) => b.textContent)).not.toContain("Blend");
    for (const fn of Object.values(blockActions)) if (typeof fn === "function" && "mock" in fn) expect(fn).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });
});

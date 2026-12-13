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
import { createElement as h, useState } from "react";
import { readFileSync } from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { ChartingViewContext } from "@/components/charting-view-context";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import type { BlockArea } from "@/lib/sessions/block-areas";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
Element.prototype.scrollIntoView = vi.fn();
const inView = (view: "current" | "new", child: React.ReactNode) =>
  h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, child);
import { ChartRailProvider } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-rail";
import { FocusActionRow } from "@/app/(app)/clients/[id]/sessions/[sessionId]/FocusActionRow";
import { ChartPaymentDetails } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { ChartingViewShell } from "@/components/charting-view-shell";
import { LastTreatmentMemoryCard } from "@/components/last-treatment-memory-card";
import { LastTreatmentWatch } from "@/components/last-treatment-watch";
import type { PointOfCareMemory } from "@/lib/sessions/point-of-care-memory";
import { saved } from "./charting-v11-batch-e.fixture";

const B = "app/(app)/clients/[id]/sessions/[sessionId]/";
const PAGE = readFileSync(B + "page.tsx", "utf8");
const CSS = readFileSync(B + "workspace.module.css", "utf8");

async function mount(node: React.ReactNode) {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(node));
  return { el, unmount: () => act(async () => root.unmount()) };
}
const button = (el: HTMLElement, t: string) => Array.from(el.querySelectorAll("button")).find((b) => b.textContent?.trim() === t);

describe("Charting Focus layout: items 1-3", () => {
  it("1: no sidebars, Jump to, Visit checklist or This visit panel on the chart page", () => {
    for (const gone of ["ChartNavigation", "ChartSectionBar", "./TreatmentMemory", "ChartingVisitSummary", "styles.pinnedWide", "styles.fromWide"]) expect(PAGE, gone).not.toContain(gone);
    expect(PAGE).toContain("summary={null}");
    expect(CSS).not.toMatch(/grid-template-columns: 13\.375rem/);
  });

  it("1: the shell renders no This visit aside and no two-column grid when there is no summary", async () => {
    const { el, unmount } = await mount(h(ChartingViewShell, { initialView: "new", summary: null, children: h("p", null, "chart") }));
    expect(el.querySelector('[data-testid="charting-view-summary"]')).toBeNull();
    expect(el.querySelector('[data-testid="charting-view-root"]')!.className).not.toContain("grid");
    await unmount();
  });

  it("2: the header drops the empty Charting badge and the running-total line in Focus", () => {
    expect(CSS).toContain('[data-charting-view="new"] .chartingBadge { display: none; }');
    expect(PAGE).toContain("styles.chartingBadge");
    expect(PAGE).toMatch(/className=\{`\$\{styles\.currentOnly\}[^`]*`\}>\s*\{runningTotal\.sessionNumber === 1/);
  });

  it("3: pinned notes and the last-visit reminder sit in a context row above the treatment editor", () => {
    const context = PAGE.indexOf("className={styles.context}");
    expect(context).toBeGreaterThan(0);
    expect(PAGE.indexOf("<FromLastVisitBand", context)).toBeGreaterThan(context);
    expect(PAGE.indexOf("{pinnedNotes}", context)).toBeGreaterThan(context);
    expect(context).toBeLessThan(PAGE.indexOf('id="chart-treatment"'));
    expect(CSS).toContain('[data-charting-view="new"] .context { display: grid;');
  });
});

it("keeps laterality beside each selected region and retains custom and legacy areas", async () => {
  function Editor() {
    const [areas, onChange] = useState<BlockArea[]>([
      { area: "Upper lip", laterality: "left" },
      { area: "Back", laterality: "bilateral" },
      { area: "Full face", laterality: "not_applicable" },
      { area: "Outer ankle", laterality: "right" },
    ]);
    return h(MultiAreaEditor, { value: areas, onChange, idPrefix: "focus" });
  }
  const { el, unmount } = await mount(inView("new", h(Editor)));
  const upperLip = el.querySelector('[data-testid="area-row-Upper lip"]')!;
  const face = upperLip.closest('[data-region]');
  expect(face?.getAttribute("data-region")).toBe("Face & neck");
  expect(upperLip.querySelector('[data-testid="laterality-Upper lip-left"]')?.getAttribute("aria-pressed")).toBe("true");
  expect(el.querySelector('[data-region="Torso"] [data-testid="area-row-Back"]')).not.toBeNull();
  expect(el.querySelector('[data-testid="area-row-Full face"]')).not.toBeNull();
  expect(el.querySelector('[data-testid="area-row-Outer ankle"]')).not.toBeNull();
  const right = upperLip.querySelector<HTMLButtonElement>('[data-testid="laterality-Upper lip-right"]')!;
  await act(async () => right.click());
  expect(right.getAttribute("aria-pressed")).toBe("true");
  await act(async () => upperLip.querySelector<HTMLButtonElement>('[aria-label="Remove Upper lip"]')!.click());
  expect(face!.querySelector('[data-testid="area-row-Upper lip"]')).toBeNull();
  await unmount();
});

it.each([
  ["new", false, false],
  ["new", true, true],
  ["current", false, true],
] as const)("shows the same payment controls in %s view with attention %s", async (view, needsAttention, open) => {
  const child = h("button", { type: "button" }, "Send receipt");
  const { el, unmount } = await mount(inView(view, h(ChartPaymentDetails, { needsAttention, children: child })));
  const disclosure = el.querySelector("details")!;
  expect(disclosure.open).toBe(open);
  expect(disclosure.querySelector("summary")?.textContent).toBe("Payment details");
  expect(button(disclosure, "Send receipt")).toBeTruthy();
  await unmount();
});

describe("Charting Focus layout: item 4, the action row", () => {
  const row = (props: Record<string, unknown>) => h(FocusActionRow, { copy: h("button", { type: "button" }, "Copy last session"), previous: h("p", null, "Chin, last visit"), reuseBlockId: null, canAdd: true, ...props } as never);
  const chart = (props: Record<string, unknown>) => inView("new", h(ChartRailProvider, null,
    row(props), h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [saved], orphanEntries: [] } as never)));

  it("shows Copy last session, + New settings block, Reuse for another area and View previous settings in Focus", async () => {
    const { el, unmount } = await mount(inView("new", h(ChartRailProvider, null, row({}))));
    expect(button(el, "Copy last session")).toBeTruthy();
    expect(button(el, "+ New settings block")!.disabled).toBe(false);
    expect(button(el, "Reuse for another area")!.disabled).toBe(true);
    const details = el.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")!.textContent).toContain("View previous settings");
    expect(details.textContent).toContain("Chin, last visit");
    await unmount();
  });

  it("keeps recorded Watch today warnings outside the closed previous-settings disclosure", async () => {
    const caution = "Left Chin: recorded caution for today";
    const memory: PointOfCareMemory = {
      sessionId: "previous", startedAt: "2026-12-01T10:00:00Z", modality: "electrolysis",
      areaHeadline: "Left Chin", totalMinutes: 10, totalHairs: null, areas: [], watchLines: [caution],
      plan: "Plan specific to the last chart", consultationNote: null, skinHairNote: null,
      blocklessNote: null, supersededByEmptySession: false,
    };
    const previous = h(LastTreatmentMemoryCard, { clientId: "c1", memory, notesHref: "/clients/c1?tab=notes" });
    const layout = (view: "current" | "new") => inView(view, h(ChartRailProvider, null,
      h(LastTreatmentWatch, { watchLines: memory.watchLines, showCautionsIn: "new" }),
      row({ previous }),
    ));
    const { el, unmount } = await mount(layout("new"));
    try {
      const settings = el.querySelector("details")!;
      expect(settings.open).toBe(false);
      const warnings = Array.from(el.querySelectorAll("p")).filter((p) => p.textContent?.includes(caution));
      expect(warnings).toHaveLength(1);
      expect(warnings[0].closest("details")).toBeNull();
      expect(settings.textContent).toContain(memory.plan);
    } finally {
      await unmount();
    }
    const classic = await mount(layout("current"));
    try {
      expect(classic.el.querySelectorAll('[data-testid="previous-treatment-cautions"]')).toHaveLength(1);
      expect(classic.el.querySelector('[data-testid="last-treatment-memory"]')?.textContent).toContain(caution);
    } finally {
      await classic.unmount();
    }
    expect(PAGE).toMatch(/className=\{styles\.focusContext\}>\s*<LastTreatmentWatch watchLines=\{previousCautions\} showCautionsIn="new" \/>\s*\{pinnedNotes\}/);
  });

  it("opens a seeded draft for Reuse and a blank one for + New", async () => {
    const a = await mount(chart({ reuseBlockId: saved.id }));
    expect(a.el.querySelector("#new-settings-block")).toBeNull();
    await act(async () => button(a.el, "Reuse for another area")!.click());
    expect(a.el.textContent).toContain("Reusing settings from Chin");
    await a.unmount();
    const b = await mount(chart({ reuseBlockId: saved.id }));
    await act(async () => button(b.el, "+ New settings block")!.click());
    expect(b.el.querySelector("#new-settings-block")).not.toBeNull();
    expect(b.el.textContent).not.toContain("Reusing settings from");
    await b.unmount();
  });

  it("keeps the Current view as before: the memory card then the copy panel, no new buttons", async () => {
    const { el, unmount } = await mount(inView("current", h(ChartRailProvider, null, row({ reuseBlockId: "b1" }))));
    expect(el.textContent).toBe("Chin, last visitCopy last session");
    expect(el.querySelector("details")).toBeNull();
    await unmount();
  });

  it("hides the add buttons when the chart cannot add a block", async () => {
    const { el, unmount } = await mount(inView("new", h(ChartRailProvider, null, row({ canAdd: false }))));
    expect(button(el, "+ New settings block")).toBeUndefined();
    expect(button(el, "Reuse for another area")).toBeUndefined();
    await unmount();
  });
});

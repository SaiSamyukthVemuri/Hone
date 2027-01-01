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
import { ChartingViewContext, ClassicViewOnly } from "@/components/charting-view-context";
import { MultiAreaEditor } from "@/components/multi-area-editor";
import type { BlockArea } from "@/lib/sessions/block-areas";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();

import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
Element.prototype.scrollIntoView = vi.fn();
const inView = (view: "current" | "new", child: React.ReactNode) =>
  h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, child);
import { ChartRailProvider } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-rail";
import { LastVisitBox } from "@/app/(app)/clients/[id]/sessions/[sessionId]/LastVisitBox";
import { ChartPaymentDetails } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { ChartingViewShell } from "@/components/charting-view-shell";
import { LastTreatmentMemoryCard } from "@/components/last-treatment-memory-card";
import { ChartWarnings } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWarnings";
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

  it("2: the header drops the running-total line in Focus", () => {
    expect(PAGE).toMatch(/className=\{`\$\{styles\.currentOnly\}[^`]*`\}>\s*\{runningTotal\.sessionNumber === 1/);
  });

  it("3: allergies, cautions and an unread note stand right under the name, then the pinned notes and an unread note, before the states, the plan and the last-visit reminder", () => {
    const order = ["</h1>", "<ChartWarnings", "{pinnedNotes}", "className={styles.unreadNote}", "<VisitStateStrip states={states} placement=\"header\" />", "className={styles.belowHeader}", "className={styles.context}", "<TreatmentPlanBanner", "<LastVisitBox"].map((part) => PAGE.indexOf(part, PAGE.indexOf("className={styles.clientName}")));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const context = PAGE.indexOf("className={styles.context}");
    expect(context).toBeLessThan(PAGE.indexOf('id="chart-treatment"'));
    expect(CSS).toContain('[data-charting-view="new"] .context { display: grid;');
  });

  it("3b: the warnings are drawn over every bar that is fixed to the screen", () => {
    const layer = (rule: RegExp) => Math.max(...[...CSS.matchAll(rule)].map((m) => Number(m[1])));
    const bars = layer(/position: fixed; z-index: (\d+)/g);
    expect(bars).toBeGreaterThan(0);
    expect(layer(/\.warnings \{ position: relative; z-index: (\d+);[^}]*background: var\(--color-canvas\)/g)).toBeGreaterThan(bars);
  });
  it("3c: a long list of areas never squeezes Reuse, and Add area is as high as a finger needs", () => {
    expect(CSS).toMatch(/\.passHead button \{[^}]*flex: none/);
    const touch = [...CSS.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
    expect(touch).toMatch(/\[data-testid\$="-area-custom-add"\][^{]*\{ min-height: 2\.75rem; \}/);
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

describe("Charting Focus layout: item 4, the last visit", () => {
  const session = { id: "previous", startedAt: "2026-12-01T10:00:00Z" };
  const box = (props: Record<string, unknown> = {}) => h(LastVisitBox, { note: "Start lower on the chin.", session, clientId: "c1", details: h("p", null, "Chin, last visit"), ...props } as never);
  const chart = (more: Record<string, unknown> = {}) => inView("new", h(ChartRailProvider, null,
    h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [saved], orphanEntries: [], ...more } as never)));

  it("shows the whole note, and the date opens what was recorded then, with the way to that visit", async () => {
    const { el, unmount } = await mount(inView("new", box()));
    expect(el.textContent).toContain("Start lower on the chin.");
    expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
    const open = el.querySelector<HTMLButtonElement>('[data-testid="last-visit-open"]')!;
    expect(open.textContent).toContain("Show the visit on");
    await act(async () => open.click());
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog.textContent).toContain("Chin, last visit");
    expect(dialog.querySelector('[data-testid="from-last-visit-link"]')!.getAttribute("href")).toBe("/clients/c1/sessions/previous");
    await act(async () => button(dialog as HTMLElement, "Close")!.click());
    await unmount();
  });

  it("without a note it says so, and without a visit it shows nothing", async () => {
    const a = await mount(inView("new", box({ note: null })));
    expect(a.el.textContent).toContain("No note was left for today.");
    expect(a.el.querySelector('[data-testid="last-visit-open"]')).not.toBeNull();
    await a.unmount();
    const b = await mount(inView("new", box({ note: null, session: null, details: null })));
    expect(b.el.textContent).toBe("");
    await b.unmount();
  });

  it("never says that no note was left when the note could not be loaded", async () => {
    const { el, unmount } = await mount(inView("new", box({ note: null, session: null, unavailable: true })));
    expect(el.textContent).not.toContain("No note was left");
    expect(el.textContent).toContain("The note could not be loaded. Reload to try again.");
    await unmount();
  });

  it("the Classic view keeps the band with its link, only for a note", async () => {
    const a = await mount(inView("current", box()));
    expect(a.el.textContent).toContain("From last visit, for today");
    expect(a.el.querySelector('[data-testid="from-last-visit-link"]')).not.toBeNull();
    expect(a.el.querySelector('[data-testid="last-visit-open"]')).toBeNull();
    await a.unmount();
    const b = await mount(inView("current", box({ note: null })));
    expect(b.el.textContent).toBe("");
    await b.unmount();
  });

  it.each(["new", "current"] as const)("shows the last visit's cautions once, above the previous settings and never inside them (%s view)", async (view) => {
    const caution = "Left Chin: recorded caution for today";
    const memory: PointOfCareMemory = {
      sessionId: "previous", startedAt: "2026-12-01T10:00:00Z", modality: "electrolysis",
      areaHeadline: "Left Chin", totalMinutes: 10, totalHairs: null, areas: [], watchLines: [caution],
      plan: "Plan specific to the last chart", consultationNote: null, skinHairNote: null,
      blocklessNote: null, supersededByEmptySession: false,
    };
    const details = h(LastTreatmentMemoryCard, { clientId: "c1", memory, notesHref: "/clients/c1?tab=notes" });
    const { el, unmount } = await mount(inView(view, h(ChartRailProvider, null,
      h(ChartWarnings, { allergies: null, lastVisitCautions: memory.watchLines }),
      box({ details }),
      h(ClassicViewOnly, null, details),
    )));
    try {
      if (view === "new") await act(async () => el.querySelector<HTMLButtonElement>('[data-testid="last-visit-open"]')!.click());
      const warnings = Array.from(document.querySelectorAll("p")).filter((p) => p.textContent?.includes(caution));
      expect(warnings).toHaveLength(1);
      expect(warnings[0].closest("details")).toBeNull();
      expect(warnings[0].closest('[data-testid="previous-treatment-cautions"]')).not.toBeNull();
      expect(document.querySelectorAll('[data-testid="last-treatment-memory"]')).toHaveLength(1);
      const card = document.querySelector('[data-testid="last-treatment-memory"]')!;
      expect(card.textContent).not.toContain(caution);
      expect(card.textContent).toContain(memory.plan);
    } finally {
      await unmount();
    }
    expect(PAGE).toMatch(/className=\{styles\.focusContext\}>\s*\{pinnedNotes\}/);
  });

  it("opens a blank block at the left of an unfinished chart, and only on request on a finished one", async () => {
    const a = await mount(chart());
    expect(a.el.querySelector("#new-settings-block")).not.toBeNull();
    expect(a.el.querySelector('[data-testid="add-settings-block-cta"]')).not.toBeNull();
    await a.unmount();
    const b = await mount(chart({ chartFinished: true }));
    expect(b.el.querySelector("#new-settings-block")).toBeNull();
    const add = Array.from(b.el.querySelectorAll("button")).filter((x) => /settings block/.test(x.textContent ?? ""));
    expect(add.map((x) => x.textContent)).toEqual(["+ Add settings block"]);
    await act(async () => add[0].click());
    expect(b.el.querySelector("#new-settings-block")).not.toBeNull();
    expect(b.el.querySelector("[data-copy-note]")).toBeNull();
    await b.unmount();
  });

  it("pinned notes stand under the cautions, also for a client without cautions", async () => {
    const pinned = h("p", null, "Prefers short breaks.");
    const a = await mount(inView("new", h(ChartWarnings, { allergies: "Latex", lastVisitCautions: [], children: pinned } as never)));
    const box = a.el.querySelector('[data-testid="chart-warnings"]')!;
    expect(box.lastElementChild!.textContent).toBe("Prefers short breaks.");
    expect(box.textContent).toContain("Latex");
    expect(box.className).not.toContain("notesOnly");
    await a.unmount();
    const b = await mount(inView("new", h(ChartWarnings, { allergies: null, lastVisitCautions: [], children: pinned } as never)));
    expect(b.el.textContent).toBe("Prefers short breaks.");
    expect(b.el.querySelector('[data-testid="chart-warnings"]')!.className).toContain("notesOnly");
    await b.unmount();
  });
});

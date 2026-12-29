// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
import { act, createElement as h, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { createRoot } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { AftercareExplainedToggle } from "@/app/(app)/records/record-forms";
import { RecordedCard } from "@/app/(app)/clients/[id]/sessions/[sessionId]/recorded-card";
import { saved } from "./charting-v11-batch-e.fixture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;
async function show(node: ReactNode, view: "new" | "current" = "new") {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, node)));
}
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});

const pass = (id: string, chips: string[], pulses: number) => ({
  id, session_block_id: saved.id, mode: "blend", hairs_treated: 40, thermolysis_pulse_count: pulses,
  observation_chips: chips, comments: null, area: null, areas: null, deleted_at: null, created_at: "2026-12-13T00:00:00Z",
});
const card = (entries: unknown[]) => h(RecordedCard, {
  block: { ...saved, numbing_status: "none", tolerance_rating: 4, electrolysis_entries: entries },
  title: { text: "Chin · Left", placeholder: false }, entries, probeLine: "Ballet F3 Gold", disabledInSettings: false,
  native: null, unitName: null, sources: [], onEdit: vi.fn(), onAddPass: vi.fn(), onReuse: vi.fn(),
  removePass: () => null, removeArea: h("button", { type: "button" }, "Remove this area"), record: null,
} as never);
const rows = () => [...host.querySelectorAll("[class*=chips]")].map((p) => [...p.querySelectorAll("span")].map((s) => s.textContent));

describe("a recorded treatment in the New view", () => {
  it("one pass: what was seen, the numbing and the tolerance stand in one row, after the probe", async () => {
    await show(card([pass("e1", ["Mild redness"], 1)]));
    expect(rows()).toHaveLength(1);
    expect(rows()[0][0]).toBe("Mild redness");
    expect(rows()[0]).toHaveLength(3);
    expect(rows()[0][2]).toMatch(/^Tolerance: /);
    expect(host.querySelector("[data-recorded-probe]")!.textContent).toBe("Ballet F3 Gold");
  });

  it("two passes: numbing and tolerance belong to the area and are said once, above the passes", async () => {
    await show(card([pass("e1", ["Mild redness"], 1), pass("e2", ["Swelling"], 2)]));
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toHaveLength(2);
    expect(rows().slice(1)).toEqual([["Mild redness"], ["Swelling"]]);
    expect(host.querySelectorAll("[data-recorded-probe]")).toHaveLength(1);
    expect(host.textContent).toContain("Pass 1");
    expect(host.textContent).toContain("Pass 2");
  });

  it("removing stays possible, behind More and never beside Edit", async () => {
    await show(card([pass("e1", [], 1)]));
    const remove = [...host.querySelectorAll("button")].find((b) => b.textContent === "Remove this area")!;
    expect(remove.closest("details")!.open).toBe(false);
    expect(host.querySelector('[data-testid="edit-area-blk-chin"]')!.closest("details")).toBeNull();
  });
});

describe("the aftercare line", () => {
  const toggle = (explainedAt: string | null, action = vi.fn(async () => ({ ok: true }))) => ({ action, node: h(AftercareExplainedToggle, { sessionId: "s1", explainedAt, action } as never) });
  it("reads as one sentence that can be ticked, and sends the same mark in both views", async () => {
    const sent: string[] = [];
    for (const view of ["new", "current"] as const) {
      const t = toggle(null, vi.fn(async (fd?: FormData) => { sent.push(String(fd!.get("explained"))); return { ok: true }; }) as never);
      await show(t.node, view);
      const b = host.querySelector("button")!;
      expect(b.getAttribute("aria-pressed")).toBe("false");
      expect(b.textContent).toBe(view === "new" ? "I explained the procedure risks and provided aftercare information." : "Mark: procedure risks explained and aftercare information provided");
      await act(async () => b.click());
      if (view === "new") { await act(async () => root!.unmount()); host.remove(); }
    }
    expect(sent).toEqual(["true", "true"]);
  });
  it("a mark already given is shown as pressed", async () => {
    await show(toggle("2026-12-13T00:00:00Z").node);
    expect(host.querySelector("button")!.getAttribute("aria-pressed")).toBe("true");
  });
});

it("what a saved machine record leaves out of the editor is left out of the editor only", () => {
  const css = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
  const rules = css.split("}").filter((r) => /data-absent|recorded-source-/.test(r));
  expect(rules.length).toBeGreaterThan(0);
  for (const r of rules) expect(r).toContain('[data-charting-view="new"] .editor [data-focus-editor]');
});

it("shows a negated list as recorded without inferring findings", async () => {
  const comments = "Absent findings: pain, redness, slight swelling";
  await show(card([{ ...pass("e1", [], 1), comments }]));
  expect(host.textContent).toContain(comments);
  expect(host.textContent).not.toMatch(/Redness \(erythema\)|Slight swelling \(edema\)/);
});

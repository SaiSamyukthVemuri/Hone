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

import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import { hairsTreatedApplies } from "@/lib/machines/hairs-field";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = vi.fn();
const inView = (view: "current" | "new", child: React.ReactNode) =>
  h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, child);

async function freshForm(view: "current" | "new", extra: Record<string, unknown> = {}) {
  const el = document.createElement("div");
  document.body.append(el);
  const root = createRoot(el);
  await act(async () => root.render(inView(view, h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [], defaultMachineFrequency: "27.12 MHz", ...extra } as never))));
  if (view === "current") await act(async () => (el.querySelector('[data-testid="add-settings-block-cta"]') as HTMLButtonElement).click());
  const text = el.textContent ?? "";
  await act(async () => root.unmount());
  return text;
}

describe("Charting Focus milestone 1", () => {
  it("6: hides machine frequency in the Focus editor but keeps it in Current view", async () => {
    expect(await freshForm("new")).not.toContain("Machine frequency");
    expect(await freshForm("current")).toContain("Machine frequency");
  });

  it("8: hairs treated does not apply to Apilus Senior 3G or Junior 3G, and does to every other machine", () => {
    for (const m of ["Apilus Senior 3G", "Apilus Junior 3G", "dectro-apilus:senior-3g", "dectro-apilus:junior-3g"]) expect(hairsTreatedApplies(m), m).toBe(false);
    for (const m of ["Dectro xCell", "dectro-apilus:xcell-pur", "Apilus Pro", null]) expect(hairsTreatedApplies(m), String(m)).toBe(true);
    const form = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx", "utf8");
    expect(form).toMatch(/\(hairsTreatedApplies\(chosenModel \?\? block\?\.machine_profile_id \?\? null\) \|\| draft\.hairsTreated\.trim\(\) !== ""\) && \(\s*<label[^>]*>\s*<span[^>]*>Hairs treated</);
    const pass = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/simplified-entry-form.tsx", "utf8");
    expect(pass).toMatch(/\(hairsTreatedApplies\(machineLabel \?\? block\.machine_profile_id \?\? null\) \|\| draft\.hairs_treated\.trim\(\) !== ""\) && \(/);
  });

  it("9: a fresh Focus block does not offer last visit's probe; Current view still does", async () => {
    const priorProbe = { key: "sterex-f3", label: "Sterex F3", lot: "L-1", inventoryId: null };
    expect(await freshForm("new", { priorProbe })).not.toContain("Confirm last visit’s probe");
    expect(await freshForm("current", { priorProbe })).toContain("Confirm last visit’s probe");
  });

  it("6: hides frequency in New view's read-only summaries too", async () => {
    const { TreatmentMemory } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/TreatmentMemory");
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(h(TreatmentMemory, { previous: [{ id: "a", primary_area: "Chin", side: "left", machine_frequency: "27.12 MHz", mode: "blend" }], current: [], aftercare: false } as never));
    expect(el.textContent).not.toContain("MHz");
    expect(el.textContent).not.toContain("Frequency");
    const card = readFileSync("components/last-treatment-memory-card.tsx", "utf8");
    expect(card).toContain('{a.frequency && <span data-frequency="" className="contents"><Chip>{a.frequency}</Chip></span>}');
    const css = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
    expect(css).toContain('[data-charting-view="new"] .page [data-frequency] { display: none; }');
    const view = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view.tsx", "utf8");
    expect(view).toContain("if (block.machine_frequency && !hideFrequency) parts.push(block.machine_frequency);");
  });
});

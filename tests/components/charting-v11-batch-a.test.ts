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
import { ChartCheckout, ChartPaymentDue } from "@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace";
import { chartPaymentBadge } from "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-checkout-entry";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const inView = (view: "current" | "new", child: React.ReactNode) =>
  h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, child);

describe("Charting V11 batch A", () => {
  it("opens the area editor on a fresh chart when the practitioner switches to New view", async () => {
    const el = document.createElement("div");
    document.body.append(el);
    const root = createRoot(el);
    const view = (v: "current" | "new") => inView(v, h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks: [], orphanEntries: [] } as never));
    await act(async () => root.render(view("current")));
    expect(el.querySelector('[data-testid="add-settings-block-cta"]')).not.toBeNull();
    expect(el.querySelector("[data-regions]")).toBeNull();
    await act(async () => root.render(view("new")));
    expect(el.querySelector("[data-regions]")).not.toBeNull();
    await act(async () => root.unmount());
  });

  it("labels the visit's payment state for the header", () => {
    expect(chartPaymentBadge("chargeable")).toBe("Payment due");
    expect(chartPaymentBadge("no_session")).toBe("Payment due");
    expect(chartPaymentBadge("settled_owing")).toBe("Payment due");
    expect(chartPaymentBadge("paid")).toBe("Paid");
    expect(chartPaymentBadge("settled_cash")).toBe("Paid");
    expect(chartPaymentBadge("settled_waived")).toBe("Waived");
    expect(chartPaymentBadge("free")).toBe("No payment due");
    expect(chartPaymentBadge("processing")).toBe("Processing");
    expect(chartPaymentBadge("refunded")).toBe("Refunded");
    expect(chartPaymentBadge("unavailable")).toBeNull();
    expect(chartPaymentBadge(null)).toBeNull();
  });

  it("shows the bottom Payment due card with the amount and Checkout only when checkout is available, in New view", () => {
    const card = (appointmentId: string | null, view: "current" | "new" = "new") => {
      const el = document.createElement("div");
      el.innerHTML = renderToStaticMarkup(inView(view, h(ChartCheckout, { appointmentId, children: h(ChartPaymentDue, { amount: "$135.60" }) })));
      return el;
    };
    const shown = card("appt");
    expect(shown.textContent).toContain("Payment due · $135.60");
    expect(shown.textContent).toContain("Checkout is available before or after charting.");
    expect(shown.querySelectorAll("button")).toHaveLength(1);
    expect(card(null).textContent).toBe("");
    expect(card("appt", "current").textContent).toBe("");
    const noAmount = document.createElement("div");
    noAmount.innerHTML = renderToStaticMarkup(inView("new", h(ChartCheckout, { appointmentId: "appt", children: h(ChartPaymentDue, { amount: null }) })));
    expect(noAmount.querySelector("h2")?.textContent).toBe("Payment due");
  });
});

describe("Charting V11 batch B", () => {
  it("labels every electrolysis mode in Treatment memory and heads the column Today", async () => {
    const { TreatmentMemory } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/TreatmentMemory");
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(h(TreatmentMemory, {
      previous: [{ id: "a", primary_area: "Chin", side: "left", mode: "blend" }],
      current: [{ id: "b", primary_area: "Chin", side: "left", mode: "galv" }],
      aftercare: false,
    } as never));
    expect(Array.from(el.querySelectorAll("thead th"), (t) => t.textContent)).toEqual(["Setting", "Last", "Today"]);
    expect(el.querySelector("tbody")?.textContent).toBe("ModeBlendGalvanic");
  });

  it("puts pinned notes and the last-visit note at the top of the left rail below desktop width", () => {
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    const css = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
    const rail = page.slice(page.indexOf("<aside className={styles.previous}>"), page.indexOf("</aside>"));
    expect(rail).toContain("styles.pinnedNarrow");
    expect(rail).toContain("styles.fromNarrow");
    expect(css).toMatch(/\.pinnedNarrow \{ display: block; order: -2; \}/);
    expect(css).toMatch(/@media \(min-width: 768px\)/);
  });
});

describe("Charting V11 batch C", () => {
  const bar = (props: Record<string, unknown>) => {
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(inView("new", h(ChartCheckout, { appointmentId: null, children: h(ChartActionBarForTest as never, props as never) })));
    return el;
  };
  let ChartActionBarForTest: unknown;

  it("labels the sticky bar like the reference and offers Complete chart through the existing visit completion", async () => {
    ({ ChartActionBar: ChartActionBarForTest } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace"));
    const needsBlock = bar({ blocks: 0, complete: { kind: "needs_block" }, paymentLabel: null });
    expect(needsBlock.textContent).toContain("Treatment chart");
    expect(needsBlock.textContent).toContain("Save each settings block before leaving this page");
    expect(Array.from(needsBlock.querySelectorAll("button"), (b) => b.textContent)).toContain("Complete chart");

    const ready = bar({ blocks: 2, complete: { kind: "ready", appointmentId: "appt", startsAt: "2026-12-13T10:00:00Z" }, paymentLabel: null });
    expect(ready.textContent).toContain("2 treatment blocks");
    expect(Array.from(ready.querySelectorAll("button"), (b) => b.textContent)).toContain("Complete chart");
    expect(ready.textContent).not.toContain("Mark completed");

    const done = bar({ blocks: 1, complete: { kind: "done", href: "/clients/c1?tab=sessions" }, paymentLabel: "Payment due" });
    expect(done.textContent).toContain("Chart complete");
    expect(done.textContent).toContain("Payment due");
    expect(done.querySelector('a[href="/clients/c1?tab=sessions"]')?.textContent).toBe("Back to Sessions");
    expect(done.textContent).not.toContain("Complete chart");
  });

  it("shows the machine in Treatment memory from the saved profile, by name", async () => {
    const { TreatmentMemory } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/TreatmentMemory");
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(h(TreatmentMemory, {
      previous: [{ id: "a", primary_area: "Chin", side: "left" }],
      current: [{ id: "b", primary_area: "Chin", side: "left" }],
      machines: { a: "dectro-apilus:senior-3g", b: "dectro-apilus:junior-3g" },
      aftercare: false,
    } as never));
    expect(el.querySelector("tbody")?.textContent).toBe("MachineApilus Senior 3GApilus Junior 3G");
  });
});

describe("Charting V11 batch D", () => {
  it("heads the finish section like the reference and says there is no separate review step", () => {
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    expect(page).toContain('title={finishState.completion.kind === "completed" ? "Visit documentation" : "Visit documentation & completion"}');
    expect(page).toContain("Finish on this page. No separate review step.");
    expect(page).not.toContain('title="Review & finish"');
  });

  it("shows the visit checklist as marked rows that jump to their section, with a minutes summary", async () => {
    const { TreatmentMemory } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/TreatmentMemory");
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(h(TreatmentMemory, {
      previous: [],
      current: [{ id: "b", primary_area: "Chin", side: "left", minutes_performed: 12, tolerance_rating: 4 }, { id: "c", primary_area: "Neck", side: null, minutes_performed: 8, tolerance_rating: 3 }],
      aftercare: true,
      bookedMinutes: 30,
    } as never));
    const rows = Array.from(el.querySelectorAll("a[data-check]"));
    expect(rows.map((a) => [a.getAttribute("data-check"), a.getAttribute("href"), a.getAttribute("data-done")])).toEqual([
      ["Areas recorded", "#chart-treatment", "true"],
      ["Probe lot", "#chart-treatment", "false"],
      ["Client tolerance", "#chart-treatment", "true"],
      ["Aftercare", "#finish-appointment", "true"],
    ]);
    expect(rows[1].textContent).toContain("Review");
    expect(rows[0].textContent).not.toContain("Review");
    expect(el.textContent).toContain("20 min recorded · 30 booked");
  });

  it("adds the reference section bar for tablet and phone, in New view only", async () => {
    const { ChartSectionBar } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartWorkspace");
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(inView("new", h(ChartSectionBar, { laser: false, memory: true })));
    const nav = el.querySelector("nav[aria-label='Chart sections bar']");
    expect(Array.from(nav!.querySelectorAll("a"), (a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Area", "#chart-treatment"], ["Settings", "#new-view-step-2"], ["Response", "#new-view-step-3"],
      ["Notes", "#chart-next"], ["Finish", "#finish-appointment"], ["Memory", "#treatment-memory"],
    ]);
    const laser = document.createElement("div");
    laser.innerHTML = renderToStaticMarkup(inView("new", h(ChartSectionBar, { laser: true, memory: false })));
    expect(Array.from(laser.querySelectorAll("a"), (a) => a.textContent)).toEqual(["Area", "Notes", "Finish"]);
    expect(renderToStaticMarkup(inView("current", h(ChartSectionBar, { laser: false, memory: true })))).toBe("");
    const css = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
    expect(css).toMatch(/@media \(min-width: 1120px\) \{[^}]*\.sectionBar \{ display: none; \}/);
  });

  it("lays the area regions out as label-left rows from tablet width, like the reference", () => {
    const css = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/workspace.module.css", "utf8");
    expect(css).toMatch(/@media \(min-width: 640px\) \{\s*\[data-charting-view="new"\] \.editor \[data-region\] \{ display: grid; grid-template-columns: 5\.5rem minmax\(0, 1fr\);/);
    expect(css).toContain('[data-charting-view="new"] .editor [data-region] > span { text-transform: none;');
  });
});

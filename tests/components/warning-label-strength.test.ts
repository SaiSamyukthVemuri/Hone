// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { StatusPill } from "@/components/ui/status-pill";
import { ErrorState } from "@/components/ui/feedback-state";
import { PaymentBadge } from "@/components/payment-badge";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {} }) }));
vi.mock("@/components/checkout-button", () => ({ CheckoutButton: () => null }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: async () => ({ studio: { id: "s", name: "Synthetic", timezone: "UTC" }, practitioner: { id: "33333333-3333-4333-8333-333333333333", role: "owner" } }) }));
vi.mock("@/app/(app)/notifications/actions", () => ({ markAllNotificationsAsReadAction: async () => ({ ok: true, updated: 0 }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "lte", "order", "range", "limit", "not", "or"]) q[m] = () => q;
      q.then = (resolve: (v: unknown) => unknown) =>
        resolve({ data: table === "record_keeping_disinfectants" ? [{ id: "d", disinfectant_name: "Spray", discard_due_date: "2020-01-01", date_discarded: null }] : [], error: null });
      return q;
    },
  }),
}));
const { default: NotificationsPage } = await import("@/app/(app)/notifications/page");
const { AppointmentCheckoutCell } = await import("@/components/appointment-checkout-cell");

// The labels that announce a caution, a pinned note, a consent answer, an
// overdue item or money still owed. A change of look may move them, but may not
// make them lighter, smaller or paler than this table. Raise a minimum freely;
// lowering one is a safety decision, not a style decision.

const read = (file: string) => readFileSync(path.resolve(__dirname, "../..", file), "utf8");
const CSS = read("app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
const KEEPS_WEIGHT = new Set(
  [...(CSS.match(/:where\(([^)]*)\)\s*\{\s*font-synthesis-weight: auto;/)?.[1] ?? "").matchAll(/\.([\w-]+)/g)].map((m) => m[1]),
);
const CHART = "app/(app)/clients/[id]/sessions/[sessionId]";

/** Light-theme classes of the element that holds `words`, with those of the `levels - 1` elements opened before it. */
function classesOf(file: string, words: string, levels = 1): string[] {
  const source = read(file);
  const at = source.indexOf(words);
  expect(at, `"${words}" is still in ${file}`).toBeGreaterThan(-1);
  const strings = [...source.slice(0, at).matchAll(/class(?:Name)?="([^"]*)"/g)].slice(-levels);
  return strings.flatMap((m) => m[1].split(/\s+/)).filter((c) => !c.includes("dark:"));
}

function sizeOf(classes: string[]): number {
  const named: Record<string, number> = { "text-xs": 12, "text-sm": 14, "text-base": 16 };
  const sizes = classes.flatMap((c) => named[c] ?? c.match(/^text-\[(\d+)px\]$/)?.[1] ?? []).map(Number);
  return sizes.at(-1) ?? 0;
}

const DARK_TONE = /^text-(?:(?:rose|amber|red|blue)-(?:800|900|950)|warning-fg|danger-fg)$/;

type Label = { label: string; file: string; words: string; minPx: number; levels?: number };
const LABELS: Label[] = [
  { label: "Allergies", file: "components/clinical-caution-box.tsx", words: "{title}</h2>", minPx: 13 },
  { label: "Watch today", file: "components/appointment-prep-memory-card.tsx", words: "Watch today", minPx: 12 },
  { label: "Pinned notes, client page", file: "components/client-pinned-notes-card.tsx", words: "Pinned notes\n", minPx: 12 },
  { label: "Pinned notes, read only", file: "components/pinned-notes-readonly.tsx", words: "Pinned notes\n", minPx: 12 },
  { label: "Pinned notes, dashboard row", file: "app/(app)/dashboard/row-safety-lines.tsx", words: ">Pinned notes<", minPx: 12 },
  { label: "Pinned notes, chart", file: `${CHART}/page.tsx`, words: ">Pinned notes<", minPx: 14, levels: 2 },
  { label: "From last visit, for this visit", file: "app/(app)/dashboard/visit-actions.tsx", words: ">From last visit, for this visit<", minPx: 10 },
  { label: "Unassigned entries", file: `${CHART}/session-blocks-view.tsx`, words: "Unassigned entries", minPx: 14 },
];

describe("warning labels keep their strength", () => {
  it.each(LABELS)("$label", ({ file, words, minPx, levels }) => {
    const classes = classesOf(file, words, levels);
    expect(classes.some((c) => c === "font-semibold" || c === "font-bold"), "semibold or bold").toBe(true);
    expect(classes.some((c) => KEEPS_WEIGHT.has(c)), "its tone is in the keep-weight list of app/globals.css").toBe(true);
    expect(classes.some((c) => DARK_TONE.test(c)), "a dark warning tone").toBe(true);
    expect(sizeOf(classes)).toBeGreaterThanOrEqual(minPx);
  });

  it("a denied photo consent", () => {
    const denied = read("components/signed-consent-viewer.tsx").match(/record\.response === "denied"\s*\?\s*"(rounded[^"]*)"/)?.[1].split(/\s+/) ?? [];
    expect(denied).toEqual(expect.arrayContaining(["font-semibold", "border-amber-300", "bg-amber-50", "text-amber-900"]));
    expect(KEEPS_WEIGHT.has("text-amber-900")).toBe(true);
    expect(sizeOf(denied)).toBeGreaterThanOrEqual(12);
  });

  it("the Needs attention label, which also says Unpaid and Reaction / watch", () => {
    const label = classesOf("app/(app)/dashboard/needs-attention-panel.tsx", "{item.label}\n");
    expect(label).toContain("text-fg");
    expect(sizeOf(label)).toBeGreaterThanOrEqual(14);
  });

  it("payment due and the visit state on the chart", () => {
    const css = read(`${CHART}/workspace.module.css`);
    for (const rule of [/^\.paymentDue h2 \{([^}]*)\}/m, /^\[data-charting-view="new"\] \.badgeGroup\[data-done="false"\]\[data-testid="header-state-payment"\] \{([^}]*)\}/m]) {
      const body = css.match(rule)?.[1] ?? "";
      expect(body).toMatch(/font-weight: [67]00;/);
      expect(body).toContain("font-synthesis-weight: auto;");
    }
  });
});

// The status words that the shared pill, badge and message box draw. Contrast of
// the tones themselves is measured in visual-kit-tokens.test.ts.
describe("status words keep their tone, weight and size", () => {
  const shown = (el: ReactElement, words: string) => {
    const page = new DOMParser().parseFromString(renderToStaticMarkup(el), "text/html").body;
    const own = [...page.querySelectorAll<HTMLElement>("*")].filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent?.includes(words)));
    expect(own, `one element says "${words}"`).toHaveLength(1);
    const chain: string[] = [];
    for (let e: Element | null = own[0]!; e && e !== page; e = e.parentElement) chain.unshift(...(e.getAttribute("class") ?? "").split(/\s+/));
    return chain;
  };
  const px = (classes: string[]) => sizeOf([...classes.filter((c) => !c.endsWith("!")), ...classes.filter((c) => c.endsWith("!")).map((c) => c.slice(0, -1))]);

  it.each([
    ["warning", "bg-warning-surface", "text-warning-fg"],
    ["danger", "bg-danger-surface", "text-danger-fg"],
    ["success", "bg-success-surface", "text-success-fg"],
  ] as const)("a %s pill", (tone, surface, words) => {
    const classes = shown(h(StatusPill, { tone, children: "Edited after completion" }), "Edited after completion");
    expect(classes).toEqual(expect.arrayContaining(["font-medium", surface, words]));
    expect(px(classes)).toBeGreaterThanOrEqual(11);
  });

  it("an overdue disinfectant", async () => {
    const classes = shown(await NotificationsPage({ searchParams: Promise.resolve({}) }), "Overdue");
    expect(classes).toEqual(expect.arrayContaining(["font-semibold!", "bg-danger-surface", "text-danger-fg"]));
    expect(KEEPS_WEIGHT.has("text-danger-fg")).toBe(true);
    expect(px(classes)).toBeGreaterThanOrEqual(11);
  });

  it("a payment badge", () => {
    const classes = shown(h(PaymentBadge, { testId: "t", label: "Refund needs review", tone: "warning" }), "Refund needs review");
    expect(classes).toEqual(expect.arrayContaining(["font-medium", "bg-warning-surface", "text-warning-fg"]));
    expect(px(classes)).toBeGreaterThanOrEqual(12);
  });

  it.each(["refund_pending", "refund_action", "refund_needs_review", "processing"] as const)("a payment that still needs something is amber: %s", (paymentState) => {
    const html = renderToStaticMarkup(h(AppointmentCheckoutCell, { appointmentId: "a", status: "completed", paymentState } as never));
    expect(html).toMatch(/bg-warning-surface text-warning-fg/);
  });

  it("a problem that stops the page", () => {
    const classes = shown(h(ErrorState, { title: "We couldn't check upcoming appointments" }), "We couldn't check");
    expect(classes).toEqual(expect.arrayContaining(["font-medium", "bg-danger-surface", "text-danger-fg"]));
    expect(px(classes)).toBeGreaterThanOrEqual(14);
  });

  it.each([
    ["the chart's save status", "components/charting-view-shell.tsx", /status === "Needs attention" \? "warning"[^>]*text-sm!/],
    ["a chart edited after it was finished", `${CHART}/ChartCompletionControl.tsx`, /<StatusPill tone="warning">Edited after completion</],
    ["an intake that waits for a review", "app/(app)/clients/ClientsDirectory.tsx", /awaiting_review: "warning"/],
    ["a save that clashes with another one, and a possible duplicate", "components/client-form.tsx", /const WARNING = "[^"]*border-amber-300 bg-amber-50[^"]*text-amber-900/],
    ["setup still to do", "app/(app)/settings/launch/page.tsx", /font-medium text-warning-fg">\s*\{needsSetupCount\} still to do/],
  ])("%s", (_name, file, rule) => expect(read(file)).toMatch(rule));
});

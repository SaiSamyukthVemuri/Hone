// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({ default: (p: { href: string; children?: unknown }) => createElement("a", { href: p.href }, p.children as never), useLinkStatus: () => ({ pending: false }) }));
const { NeedsAttentionPanel } = await import("@/app/(app)/dashboard/needs-attention-panel");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (kind: string, i: number) => ({
  id: `${kind}:${i}`, kind, subject: { kind: "supply", id: `r${i}`, label: `Item ${i}` }, reason: "Replace this disinfectant",
  detail: null, action: { href: "/records", label: "Open record" }, priority: 1, occurredAt: null, tone: "normal",
});

function render(studioItems: unknown[]) {
  const host = document.createElement("div");
  const props = {
    needs: { clients: [], studioItems, unavailableChecks: [], detailsWindow: null, notReturnedCount: 0 },
    dismissed: [], isOwner: true, dismissalsEnabled: false, dismissalsUnavailable: false, unpaid: null, unpaidAll: false, unpaidHrefs: { all: "#", recent: "#" },
  } as unknown as Parameters<typeof NeedsAttentionPanel>[0];
  act(() => createRoot(host).render(createElement(NeedsAttentionPanel, props)));
  return host;
}
const rows = (host: HTMLElement) => Array.from(host.querySelectorAll("[data-todo-id]")).map((n) => n.getAttribute("data-todo-id"));
const more = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[data-testid="attention-more-disinfectants"]');

describe("a studio with many open disinfectant batches", () => {
  it("lists five, keeps every other reminder in view, and opens the rest on request", () => {
    const host = render([...Array.from({ length: 8 }, (_, i) => item("disinfectant_due", i)), item("supply_expiry", 99)]);
    expect(rows(host)).toEqual([0, 1, 2, 3, 4].map((i) => `disinfectant_due:${i}`).concat("supply_expiry:99"));
    expect(more(host)!.textContent).toBe("Show 3 more disinfectant batches");
    act(() => more(host)!.click());
    expect(rows(host)).toHaveLength(9);
    expect(more(host)!.getAttribute("aria-expanded")).toBe("true");
  });
  it("shows no button for five or fewer", () => {
    expect(more(render(Array.from({ length: 5 }, (_, i) => item("disinfectant_due", i))))).toBeNull();
  });
});

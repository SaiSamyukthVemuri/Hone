// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/dashboard", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
vi.mock("@/components/completed-visit-checkout", () => ({
  CompletedVisitCheckout: ({ appointmentId, onClose }: { appointmentId: string; onClose: () => void }) =>
    createElement("div", { role: "dialog", "data-appointment": appointmentId }, createElement("button", { type: "button", onClick: onClose }, "Close checkout")),
}));
const { NeedsAttentionPanel } = await import("@/app/(app)/dashboard/needs-attention-panel");
const { buildNeedsAttention } = await import("@/lib/dashboard/needs-attention-model");
const { applyDismissals } = await import("@/lib/dashboard/needs-attention-visibility");
const { buildMissingRecordsAssistant } = await import("@/lib/dashboard/missing-records-assistant");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const needsWith = (ids: string[], blocked: string[] = []) =>
  buildNeedsAttention({
    assistant: buildMissingRecordsAssistant({ unchartedAppointments: [], incompleteIntakes: [], sessions: [] }),
    intakesAwaitingReview: [],
    todo: { items: [], hasItems: false, moreCount: 0 },
    unpaid: ids.map((id) => ({ appointmentId: id, clientId: `client-${id}`, clientName: `Client ${id}`, endsAt: "2026-12-10T15:00:00.000Z", balance: { kind: "owed" as const }, secondPaymentBlocked: blocked.includes(id) })),
  });

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });
const render = async (ids: string[], blocked: string[] = []) => {
  if (!root) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  }
  await act(async () => root!.render(createElement(NeedsAttentionPanel, { needs: needsWith(ids, blocked), isOwner: true })));
};
const collect = () => [...host!.querySelectorAll("button")].filter((b) => b.textContent === "Collect");
const dialog = () => host!.querySelector<HTMLElement>('[role="dialog"]');

describe("Needs attention: Collect", () => {
  it("one tap opens checkout for that visit, in place", async () => {
    await render(["a1", "a2"]);
    expect(dialog()).toBeNull();
    await act(async () => collect()[1].click());
    expect(dialog()!.dataset.appointment).toBe("a2");
    expect(host!.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(host!.querySelector("#needs-attention-list [role=dialog]"), "outside the scrolling list").toBeNull();
  });

  it("the open checkout stays when the paid visit drops off the list, so the result and receipt stay on screen", async () => {
    await render(["a1", "a2"]);
    await act(async () => collect()[0].click());
    await render(["a2"]);
    expect(dialog()?.dataset.appointment).toBe("a1");
    await render([]);
    expect(host!.textContent).toContain("Nothing needs attention right now");
    expect(dialog()?.dataset.appointment).toBe("a1");
    await act(async () => dialog()!.querySelector("button")!.click());
    expect(dialog()).toBeNull();
  });

  it("Collect is a full touch target where the pointer is not fine", async () => {
    await render(["a1"]);
    expect(collect()[0].className).toContain("min-h-[44px]");
  });

  it("a visit where checkout cannot take another payment links to the appointment instead", async () => {
    await render(["a1", "a2"], ["a1"]);
    expect(collect()).toHaveLength(1);
    const link = [...host!.querySelectorAll("a")].find((a) => a.textContent === "Open appointment");
    expect(link?.getAttribute("href")).toBe("/calendar/a1");
    expect(host!.textContent).toContain("Visit not fully paid");
    expect(host!.textContent).not.toMatch(/\$/);
  });

  it("a dismissed unpaid visit links to the appointment and says so, not Collect", () => {
    const { dismissed } = applyDismissals(needsWith(["a1"]), [{ itemKey: "unpaid:a1", instanceToken: "c5000" }], new Set(["unpaid:a1"]));
    expect(dismissed).toHaveLength(1);
    expect(dismissed[0]).toMatchObject({ href: "/calendar/a1", actionLabel: "Open appointment" });
  });
});

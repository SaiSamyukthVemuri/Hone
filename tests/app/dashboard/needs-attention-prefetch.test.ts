// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NeedsAttentionPanel } from "@/app/(app)/dashboard/needs-attention-panel";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({
  dismissAttentionAction: vi.fn(),
  restoreAttentionAction: vi.fn(),
}));
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) =>
    createElement("a", { href, "data-prefetch": prefetch }, children),
  useLinkStatus: () => ({ pending: false }),
}));

it("defers the profile and each client action while leaving studio, unpaid filter and dismissed links automatic", () => {
  const needs = buildNeedsAttention({
    assistant: { items: [], hasItems: false, totalFound: 0 },
    intakesAwaitingReview: [],
    todo: {
      hasItems: true, moreCount: 0,
      items: [{
        id: "no_services:studio", kind: "no_services", subject: { kind: "studio", id: "studio", label: "Booking" },
        reason: "No services yet", detail: null, action: { href: "/settings/services", label: "Add a service" },
        priority: 11, occurredAt: null, tone: "urgent",
      }],
    },
    visitClock: { timezone: "UTC", todayLocal: "2026-12-26" },
    recordDetailGaps: ["2026-12-26", "2026-12-25"].map((day, i) => ({
      clientId: "c1", clientName: "Example", sessionId: `s${i + 1}`, startedAt: `${day}T10:00:00Z`,
      missingOnClient: [], missingOnVisit: ["treatment_area"], unread: [], readOnly: false,
    })),
  });

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    act(() => root.render(createElement(NeedsAttentionPanel, {
      needs, isOwner: true, dismissalsEnabled: true,
      dismissed: [{
        itemKey: "intake:c2:intake_review", kind: "intake_review", who: "Example 2",
        label: "Review intake", detail: null, href: "/clients/c2", actionLabel: "Review",
      }],
      unpaid: { windowDays: 90, unlisted: 0, notReturned: 0 },
    })));
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="needs-attention-toggle"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('[data-testid="attention-dismissed-toggle"]')!.click());

    expect(Array.from(host.querySelectorAll("a"), (a) => [a.getAttribute("href"), a.dataset.prefetch])).toEqual([
      ["/clients/c1", "false"],
      ["/clients/c1/sessions/s1?focus=treatment_area", "false"],
      ["/clients/c1/sessions/s2?focus=treatment_area", "false"],
      ["/settings/services", undefined],
      ["?unpaid=all", undefined],
      ["/clients/c2", undefined],
    ]);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

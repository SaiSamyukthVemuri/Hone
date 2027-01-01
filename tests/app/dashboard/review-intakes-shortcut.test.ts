// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { NeedsAttentionPanel } from "@/app/(app)/dashboard/needs-attention-panel";
import { buildMissingRecordsAssistant } from "@/lib/dashboard/missing-records-assistant";
import { buildNeedsAttention } from "@/lib/dashboard/needs-attention-model";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => createElement("a", { href }, children),
  useLinkStatus: () => ({ pending: false }),
}));

function shortcuts(waiting: number) {
  const needs = buildNeedsAttention({
    assistant: buildMissingRecordsAssistant({ unchartedAppointments: [], sessions: [], incompleteIntakes: [{ clientId: "other", clientName: "Example Other" }] }),
    intakesAwaitingReview: Array.from({ length: waiting }, (_, i) => ({ clientId: `c${i}`, clientName: `Example ${i}`, submittedAt: "2026-12-20T10:00:00Z" })),
    todo: { items: [], hasItems: false, moreCount: 0 },
  });
  const page = new DOMParser().parseFromString(renderToStaticMarkup(createElement(NeedsAttentionPanel, { needs })), "text/html");
  return [...page.querySelectorAll("a")].filter((a) => a.textContent === "Review intakes").map((a) => a.getAttribute("href"));
}

it("several intakes awaiting review share one link to the client list that shows only them", () => {
  expect(shortcuts(2)).toEqual(["/clients?filter=intake_review"]);
  expect(shortcuts(9)).toEqual(["/clients?filter=intake_review"]);
});
it("one intake keeps only its own Review intake, and none shows no link", () => {
  expect(shortcuts(1)).toEqual([]);
  expect(shortcuts(0)).toEqual([]);
});

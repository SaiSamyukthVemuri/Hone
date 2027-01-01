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

it("an incomplete intake opens that client's intake, and the name still opens the client", () => {
  const needs = buildNeedsAttention({
    assistant: buildMissingRecordsAssistant({
      unchartedAppointments: [], sessions: [],
      incompleteIntakes: [{ clientId: "c1", clientName: "Example One" }, { clientId: "c2", clientName: "Example Two" }],
    }),
    intakesAwaitingReview: [],
    todo: { items: [], hasItems: false, moreCount: 0 },
  });
  const html = renderToStaticMarkup(createElement(NeedsAttentionPanel, { needs }));
  const page = new DOMParser().parseFromString(html, "text/html");
  const links = [...page.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.textContent]);

  expect(links).toEqual([
    ["/clients/c1", "Example One"],
    ["/clients/c1/intake", "Open intake"],
    ["/clients/c2", "Example Two"],
    ["/clients/c2/intake", "Open intake"],
  ]);
});

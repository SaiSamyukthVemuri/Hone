import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));

import { NeedsAttentionPanel } from "@/app/(app)/dashboard/needs-attention-panel";
import type { AttentionItemKind, NeedsAttention } from "@/lib/dashboard/needs-attention-model";

const needs = (kind: AttentionItemKind | null): NeedsAttention => ({
  clients: kind === null ? [] : [{ clientId: "c1", clientName: "Example Client", tier: "follow_up", sharesNameWithAnotherClient: false, items: [{ id: "i1", kind, label: "Example reason", detail: null, href: "/clients/c1", actionLabel: "Open" }] }],
  studioItems: [], unavailableChecks: [], notReturnedCount: 0, detailsWindow: null,
} as unknown as NeedsAttention);
const render = (n: NeedsAttention) => renderToStaticMarkup(createElement(NeedsAttentionPanel, { needs: n }));

describe("Needs attention: the words say what is left to do, once, and colour is kept for what comes before a visit", () => {
  const KINDS = ["intake_review", "intake_incomplete", "unfinished", "charting", "chart_open", "aftercare", "probe_lot", "record_details", "treatment_memory", "unpaid"] as const;
  it.each(KINDS)("%s is its reason and its action, with no second label for the same thing", (kind) => {
    const html = render(needs(kind));
    expect(html.match(/Example reason/g)).toHaveLength(1);
    expect(html).toContain(`data-attention-issue="${kind}"`);
    expect(html).not.toMatch(/rounded-full|Follow-up/);
  });
  it("only a client with a visit ahead carries the amber mark", () => {
    const [card] = needs("intake_review").clients;
    const html = render({ ...needs("intake_review"), clients: [{ ...card!, tier: "preparation" }] });
    expect(html).toMatch(/<span class="[^"]*bg-warning-surface[^"]*">Before visit<\/span>/);
  });
  it("an empty list that was fully checked is the calm success state", () => {
    expect(render(needs(null))).toMatch(/bg-success-surface[^>]*>[\s\S]*Nothing needs attention right now/);
  });
  it("a list that could not be fully checked never shows the success state", () => {
    const html = render({ ...needs(null), unavailableChecks: ["missing records"] } as NeedsAttention);
    expect(html).toContain("Could not check missing records just now");
    expect(html).not.toContain("bg-success-surface");
    expect(html).not.toContain("Nothing needs attention");
  });
});

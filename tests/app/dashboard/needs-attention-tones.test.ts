import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));

import { NeedsAttentionPanel } from "@/app/(app)/dashboard/needs-attention-panel";
import type { AttentionItemKind, NeedsAttention } from "@/lib/dashboard/needs-attention-model";

const LABEL: Record<AttentionItemKind, string> = {
  intake_review: "Intake", intake_incomplete: "Intake form", unfinished: "Not finished", charting: "Charting", chart_open: "Chart open",
  aftercare: "Aftercare", probe_lot: "Probe lot", record_details: "Record details", treatment_memory: "Reaction / watch", unpaid: "Unpaid",
};
const needs = (kind: AttentionItemKind | null): NeedsAttention => ({
  clients: kind === null ? [] : [{ clientId: "c1", clientName: "Example Client", tier: "follow_up", sharesNameWithAnotherClient: false, items: [{ id: "i1", kind, label: "Example reason", detail: null, href: "/clients/c1", actionLabel: "Open" }] }],
  studioItems: [], unavailableChecks: [], notReturnedCount: 0, detailsWindow: null,
} as unknown as NeedsAttention);
const render = (n: NeedsAttention) => renderToStaticMarkup(createElement(NeedsAttentionPanel, { needs: n }));
const badge = (html: string, label: string) => new RegExp(`<span class="([^"]*rounded-full[^"]*)">${label}</span>`).exec(html)?.[1] ?? "";

describe("Needs attention: colour says what kind of thing it is, and the words stay", () => {
  it.each(["intake_review", "intake_incomplete", "unfinished", "charting", "chart_open", "aftercare", "probe_lot", "unpaid"] as const)("%s needs a person, so it is amber", (kind) => {
    expect(badge(render(needs(kind)), LABEL[kind])).toContain("bg-warning-surface");
  });
  it.each(["record_details", "treatment_memory"] as const)("%s is information, so it is grey", (kind) => {
    expect(badge(render(needs(kind)), LABEL[kind])).toContain("bg-status-neutral-surface");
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

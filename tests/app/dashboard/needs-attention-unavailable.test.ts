import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/dashboard/attention-actions", () => ({ dismissAttentionAction: vi.fn(), restoreAttentionAction: vi.fn() }));
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NeedsAttentionPanel } from "@/app/(app)/dashboard/needs-attention-panel";
import type { NeedsAttention } from "@/lib/dashboard/needs-attention-model";

// "Errors are never shown as zero": an unreadable check must not render the
// all-clear. Synthetic data only.

const empty: NeedsAttention = {
  clients: [],
  studioItems: [],
  itemCount: 0,
  entries: [],
  issueCount: 0,
  others: [],
  notReturnedCount: 0,
  unavailableChecks: [],
  detailsWindow: null,
};
const html = (n: NeedsAttention) =>
  renderToStaticMarkup(createElement(NeedsAttentionPanel, { needs: n }));

describe("Needs attention honest states", () => {

  it("an unreadable check is stated above a non-empty list", () => {
    const out = html({
      ...empty,
      unavailableChecks: ["payment setup"],
      issueCount: 1,
      itemCount: 1,
      clients: [
        {
          clientId: "c1",
          clientName: "Client One",
          tier: "preparation",
          occurredAt: null,
          sharesNameWithAnotherClient: false,
          items: [
            { id: "intake:c1:intake_review", kind: "intake_review", label: "Intake awaiting review", detail: null, href: "/clients/c1", actionLabel: "Review intake" },
          ],
        },
      ],
      entries: [
        {
          id: "intake:c1",
          scope: "intake",
          tier: "preparation",
          clientId: "c1",
          clientName: "Client One",
          occurredAt: null,
          issues: [
            { kind: "intake_review", label: "Intake awaiting review", href: "/clients/c1", actionLabel: "Review intake" },
          ],
        },
      ],
    });
    expect(out).toContain("Client One");
    expect(out.indexOf("Could not check")).toBeLessThan(out.indexOf("Client One"));
  });

});

describe("Needs attention truncation note", () => {
  it("anything capped away is never an all-clear, even with nothing to list", () => {
    const out = html({ ...empty, notReturnedCount: 3 });
    expect(out).toContain("Older items beyond this list are not included");
    expect(out).not.toContain("Nothing needs attention right now");
  });
});

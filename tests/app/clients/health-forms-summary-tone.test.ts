import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HealthFormsSummary, type IntakeSummaryStatus } from "@/app/(app)/clients/[id]/_profile/HealthFormsSummary";

const html = (intakeStatus: IntakeSummaryStatus) =>
  renderToStaticMarkup(
    createElement(HealthFormsSummary, {
      clientId: "c1",
      intakeStatus,
      fitzpatrickConfirmed: "III",
      fitzpatrickSelfReported: "Not completed",
      consent: { total: 0, needsAttention: 0 } as never,
      consentUnavailable: false,
    }),
  );

describe("the intake pill on the profile", () => {
  it.each([
    ["submitted", "Needs review", "bg-warning-surface"],
    ["reviewed", "Reviewed", "bg-success-surface"],
    ["in_progress", "In progress", "bg-status-neutral-surface"],
    ["none", "Not submitted", "bg-status-neutral-surface"],
  ] as const)("%s reads %s in its own tone", (status, words, tone) => {
    const pill = html(status).match(new RegExp(`<span class="([^"]*)">${words}</span>`));
    expect(pill?.[1]).toContain(tone);
  });
});

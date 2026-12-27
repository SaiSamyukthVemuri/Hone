import { reviewClaim, type ClaimReviewInput } from "./claims";

const reasons = {
  authorization: "Check the authorization number, service date and approved service against the payer notice.",
  records: "Check which records the notice requests and verify the minimum necessary documents before release.",
  coding: "Compare submitted codes and units with the signed chart and the referring clinician’s documentation.",
  eligibility: "Verify enrollment for the service date with the payer.",
  duplicate: "Locate the earlier submission and its disposition before considering another submission.",
  deadline: "Compare the filing deadline in the notice with the submission receipt.",
  unclear: "Check the original response or contact the payer for clarification.",
};

function supportingDraft(claim: ClaimReviewInput) {
  const chart = claim.snapshot.chart;
  if (!chart?.done || !["draft", "ready", "denied", "rejected"].includes(claim.status)) return null;
  const date = claim.service_on;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
    || new Date(date).toISOString().slice(0, 10) !== date) return null;
  const duration = chart.minutes;
  if (duration == null || !Number.isFinite(duration) || duration <= 0) return null;
  const count = new Set(chart.areas?.map(name => name.trim()).filter(Boolean)).size;
  if (!count) return null;
  const request = claim.status === "denied"
    ? "Please reconsider the claim for the visit on " + date + "."
    : "Please review the supporting information for the visit on " + date + ".";
  return [
    request,
    "The completed treatment record documents " + duration + " minutes of treatment across " +
      count + (count === 1 ? " area." : " areas."),
    "Please identify any additional documentation needed to complete your review.",
  ].join("\n\n");
}

export function claimAssistantInput(claim: ClaimReviewInput) {
  const report = reviewClaim(claim);
  return {
    report, draft: supportingDraft(claim),
    issue: ["denied", "rejected"].includes(claim.status) ? claim.reason?.trim().slice(0, 1500) || "" : "",
    gaps: report.findings.map(item => item.field),
  };
}

export const claimPrompt = 'Return {"focus":0,"reason":"unclear"}. Choose the zero-based index of the most relevant gap. Classify the insurer message as authorization, records, coding, eligibility, duplicate, deadline or unclear. Without an explicit reason use unclear. No advice or other fields.';

export function claimHighlight(value: unknown, gaps: string[], hasNotice: boolean) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { focus, reason } = value as Record<string, unknown>;
  if (Object.keys(value).length !== 2 || typeof focus !== "number" || !Number.isSafeInteger(focus)
    || focus < 0 || focus >= gaps.length || typeof reason !== "string" || !Object.hasOwn(reasons, reason)
    || (!hasNotice && reason !== "unclear")) return null;
  return { focus, followUp: hasNotice ? reasons[reason as keyof typeof reasons] : null };
}

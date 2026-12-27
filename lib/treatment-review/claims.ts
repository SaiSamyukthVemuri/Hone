// Security: Only consume owner-authorized claim projections. Server checks remain authoritative.
export type ClaimReviewInput = {
  status: "draft" | "ready" | "submitted" | "pending" | "rejected" | "denied" | "answered" | "closed" | "corrected";
  service_on: string;
  missing: readonly string[];
  reason: string | null;
  snapshot: {
    chart: { done: boolean | null; minutes: number | null; areas: readonly string[] | null } | null;
    approval: { starts_on: string | null; ends_on: string | null } | null;
  };
};

type Finding = { source: string; action: string; field: string };
type Review = { heading: string; summary: string; findings: Finding[] };

const guidance = new Map<string, [string, string]>([
  ["chart", ["Treatment chart", "Finish the chart and refresh the draft."]],
  ["member_id", ["Insurance", "Check the member number against the insurance card."]],
  ["birth_date", ["Client profile", "Confirm the client’s date of birth."]],
  ["address", ["Client profile", "Confirm the client’s address."]],
  ["diagnosis", ["Referral", "Request the recorded diagnosis from the referring clinician."]],
  ["codes", ["Claim lines", "Verify each procedure code and unit count against the service record."]],
  ["charge", ["Visit bill", "Check the charge against the original visit."]],
  ["practice_name", ["Billing settings", "Confirm the legal business name."]],
  ["practice_address", ["Billing settings", "Confirm the practice billing address."]],
  ["practice_numbers", ["Billing settings", "Confirm the practice NPI and tax ID."]],
  ["practitioner_numbers", ["Billing settings", "Check the treating practitioner’s billing number."]],
]);

function validDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day;
}

function chartSummary({ service_on, snapshot: { chart } }: ClaimReviewInput) {
  const parts = [validDay(service_on) ? service_on : "Visit date unavailable"];
  if (!chart?.done) return [...parts, "No completed chart in this snapshot"].join(" · ");
  const minutes = chart.minutes;
  const areas = new Set(chart.areas?.map(area => area.trim()).filter(Boolean)).size;
  parts.push(minutes !== null && Number.isFinite(minutes) && minutes > 0 ? `${minutes} min` : "Duration unavailable");
  parts.push(areas ? `${areas} ${areas === 1 ? "area" : "areas"} recorded` : "Areas unavailable");
  return parts.join(" · ");
}

export function reviewClaim(claim: ClaimReviewInput): Review {
  const { status, service_on, snapshot: { approval, chart } } = claim;
  const summary = chartSummary(claim);
  const findings: Finding[] = [];
  if (status === "corrected" || status === "closed") {
    return { heading: status === "corrected" ? "Replaced claim" : "Closed claim", summary, findings };
  }
  if (status === "submitted" || status === "pending" || status === "answered") {
    return { heading: status === "answered" ? "Check the insurer’s response" : "Awaiting insurer response", summary, findings };
  }
  if (status === "rejected" || status === "denied") {
    findings.push({
      source: "Insurer response", field: "reason",
      action: !claim.reason?.trim() ? "Obtain the original insurer response before deciding what to do."
        : status === "denied" ? "Check the denial reason, requested evidence and appeal deadline on the notice."
          : "Compare the rejection notice with the original claim before preparing a correction.",
    });
  }
  const missing = new Set(claim.missing);
  if (!chart?.done) missing.add("chart");
  for (const key of missing) {
    const hint = guidance.get(key);
    if (hint) findings.push({ field: key, source: hint[0], action: hint[1] });
    else findings.push({ field: "missing", source: "Claim", action: "Review the unresolved item in the original claim." });
  }
  const start = approval?.starts_on;
  const end = approval?.ends_on;
  if (!validDay(service_on)) {
    findings.push({ field: "service_on", source: "Visit", action: "Verify the service date." });
  } else if (approval && ((start != null && (!validDay(start) || start > service_on))
    || (end != null && (!validDay(end) || end < service_on)))) {
    findings.push({ field: "approval", source: "Authorization", action: "Check the approval dates against the visit date." });
  }
  const heading = status === "denied" ? "Review denial" : status === "rejected" ? "Review rejection"
    : findings.length ? "Check these items" : "Review the original claim";
  return { heading, summary, findings };
}

export const demoClaim: ClaimReviewInput = {
  status: "draft", service_on: "2026-12-21", missing: ["diagnosis", "codes"], reason: null,
  snapshot: {
    chart: { done: true, minutes: 45, areas: ["Chin", "Upper lip"] },
    approval: { starts_on: "2026-11-01", ends_on: "2026-12-20" },
  },
};

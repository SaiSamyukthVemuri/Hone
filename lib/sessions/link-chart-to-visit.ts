export const LINK_CHART_CODES = [
  "linked",
  "already_linked",
  "not_owner",
  "not_found",
  "linked_elsewhere",
  "chart_finalized",
  "different_client",
  "different_practitioner",
  "not_checkout_eligible",
  "appointment_has_chart",
  "chart_has_card_attempt",
] as const;

export type LinkChartCode = (typeof LINK_CHART_CODES)[number];

export type LinkableVisit = { id: string; timeLabel: string; dateLabel?: string };

export type LinkChartOutcome = { ok: true } | { ok: false; error: string };

export const LINK_CHART_FAILED = "This chart could not be linked to the visit. Try again in a moment.";

const SENTENCE: Record<Exclude<LinkChartCode, "linked" | "already_linked">, string> = {
  not_owner: "Only the studio owner can link a chart to a visit.",
  not_found: "That visit or this chart is no longer in your studio. Reload the page and try again.",
  linked_elsewhere: "This chart is already linked to another visit, so it cannot be linked again.",
  chart_finalized: "This chart is a finalized record, so it cannot be linked to a visit.",
  different_client: "That visit is for another client.",
  different_practitioner: "That visit is booked with another practitioner.",
  not_checkout_eligible: "That visit is cancelled or not booked, so it cannot be checked out.",
  appointment_has_chart: "That visit already has its own chart. Check out from that chart instead.",
  chart_has_card_attempt: "A card payment was already started on this chart, so it cannot be linked to a visit. Contact Hone support.",
};

export function linkChartOutcome(code: unknown): LinkChartOutcome {
  if (code === "linked" || code === "already_linked") return { ok: true };
  if (typeof code === "string" && Object.hasOwn(SENTENCE, code)) {
    return { ok: false, error: SENTENCE[code as keyof typeof SENTENCE] };
  }
  return { ok: false, error: LINK_CHART_FAILED };
}

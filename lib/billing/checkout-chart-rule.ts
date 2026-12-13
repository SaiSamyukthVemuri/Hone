const CHARTABLE = new Set(["electrolysis", "laser"]);

export type CheckoutChartVisit = {
  clientId: string | null | undefined;
  practitionerId: string | null | undefined;
  modality: string | null | undefined;
};

// Constraint: only the visit's own practitioner opens its chart, so checkout offers the card only where this holds.
export function checkoutChartOpenable(visit: CheckoutChartVisit, chargingPractitionerId: string): boolean {
  return Boolean(
    visit.clientId &&
      visit.practitionerId &&
      visit.practitionerId === chargingPractitionerId &&
      visit.modality &&
      CHARTABLE.has(visit.modality),
  );
}

const ET = "America/New_York";
const CT = "America/Chicago";
const MT = "America/Denver";
const PT = "America/Los_Angeles";

export type TaxPlace = { key: string; name: string; tax: string; country: "CA" | "US"; region: string | null; zone: string };
export type TaxKind = "standard" | "simplified";

const canada = (region: string | null, name: string, tax: string, zone: string): TaxPlace =>
  ({ key: region ? "CA-" + region : "CA", name, tax, country: "CA", region, zone });
const state = (region: string, name: string, zone: string): TaxPlace =>
  ({ key: "US-" + region, name, tax: "Sales tax", country: "US", region, zone });

// Constraint: only places Stripe takes; it refuses the four states without sales tax. No rates here.
export const TAX_PLACES: readonly TaxPlace[] = [
  canada(null, "Canada", "GST and HST", "America/Toronto"),
  canada("BC", "British Columbia", "PST", "America/Vancouver"),
  canada("MB", "Manitoba", "RST", "America/Winnipeg"),
  canada("QC", "Quebec", "QST", "America/Toronto"),
  canada("SK", "Saskatchewan", "PST", "America/Regina"),
  state("AL", "Alabama", CT), state("AK", "Alaska", "America/Anchorage"), state("AZ", "Arizona", "America/Phoenix"),
  state("AR", "Arkansas", CT), state("CA", "California", PT), state("CO", "Colorado", MT), state("CT", "Connecticut", ET),
  state("DC", "District of Columbia", ET), state("FL", "Florida", ET), state("GA", "Georgia", ET), state("HI", "Hawaii", "Pacific/Honolulu"),
  state("ID", "Idaho", MT), state("IL", "Illinois", CT), state("IN", "Indiana", ET), state("IA", "Iowa", CT), state("KS", "Kansas", CT),
  state("KY", "Kentucky", ET), state("LA", "Louisiana", CT), state("ME", "Maine", ET), state("MD", "Maryland", ET),
  state("MA", "Massachusetts", ET), state("MI", "Michigan", ET), state("MN", "Minnesota", CT), state("MS", "Mississippi", CT),
  state("MO", "Missouri", CT), state("NE", "Nebraska", CT), state("NV", "Nevada", PT), state("NJ", "New Jersey", ET),
  state("NM", "New Mexico", MT), state("NY", "New York", ET), state("NC", "North Carolina", ET), state("ND", "North Dakota", CT),
  state("OH", "Ohio", ET), state("OK", "Oklahoma", CT), state("PA", "Pennsylvania", ET), state("RI", "Rhode Island", ET),
  state("SC", "South Carolina", ET), state("SD", "South Dakota", CT), state("TN", "Tennessee", CT), state("TX", "Texas", CT),
  state("UT", "Utah", MT), state("VT", "Vermont", ET), state("VA", "Virginia", ET), state("WA", "Washington", PT),
  state("WV", "West Virginia", ET), state("WI", "Wisconsin", CT), state("WY", "Wyoming", MT),
];

export const taxPlace = (key: unknown): TaxPlace | null => TAX_PLACES.find((place) => place.key === key) ?? null;
export const kindsOf = (place: TaxPlace): readonly TaxKind[] => (place.key === "CA" ? ["standard", "simplified"] : []);
export const isIn = (place: TaxPlace, at: { country: string | null; state: string | null }) =>
  at.country === place.country && (place.region === null || at.state === place.region);

export const BILLING_IS_OFF = "Billing is switched off here, so collecting cannot be started or ended.";

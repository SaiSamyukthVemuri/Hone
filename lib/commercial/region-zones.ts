import type { PaymentCountry } from "@/lib/billing/payment-jurisdiction";

// Constraint: only a suggestion. Some regions have two zones, so the operator can always choose another one.
const ZONES: Record<PaymentCountry, Record<string, string>> = {
  CA: {
    "America/St_Johns": "NL", "America/Halifax": "NS PE", "America/Moncton": "NB", "America/Toronto": "ON QC", "America/Iqaluit": "NU",
    "America/Winnipeg": "MB", "America/Regina": "SK", "America/Edmonton": "AB NT", "America/Vancouver": "BC", "America/Whitehorse": "YT",
  },
  US: {
    "America/New_York": "CT DE DC FL GA KY ME MD MA NH NJ NY NC OH PA RI SC VT VA WV", "America/Detroit": "MI", "America/Indiana/Indianapolis": "IN",
    "America/Chicago": "AL AR IL IA KS LA MN MS MO NE ND OK SD TN TX WI", "America/Denver": "CO MT NM UT WY", "America/Boise": "ID", "America/Phoenix": "AZ",
    "America/Los_Angeles": "CA NV OR WA", "America/Anchorage": "AK", "Pacific/Honolulu": "HI", "America/Puerto_Rico": "PR",
  },
};

export const suggestedZone = (country: PaymentCountry, region: string): string | null =>
  Object.entries(ZONES[country]).find(([, regions]) => regions.split(" ").includes(region))?.[0] ?? null;

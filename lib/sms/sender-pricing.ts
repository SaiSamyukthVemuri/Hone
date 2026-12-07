import "server-only";


export type SenderCostLine = { item: string; amount: string };

export type SenderPricing = {
  asOf: string;
  lines: SenderCostLine[];
  note: string;
  payer: string | null;
};

export const SENDER_PRICING_AS_OF = "2026-12-06";

export const SENDER_COST_LINES: readonly SenderCostLine[] = [
  { item: "Number (Twilio US local long code)", amount: "$1.15/month" },
  { item: "Brand registration", amount: "$4.50 one-time (Sole Proprietor or Low-Volume Standard); $46 one-time (Standard)" },
  { item: "Campaign vetting", amount: "$15 one-time" },
  { item: "Campaign", amount: "$1.50/month (Low-Volume Mixed) or $2/month (Sole Proprietor)" },
];

export const SENDER_COST_NOTE = "Carrier per-message fees are extra.";

export const SENDER_COST_PAYER_ENV = "HONE_SMS_SENDER_COST_PAYER";

export function senderPricing(env: Record<string, string | undefined>): SenderPricing {
  const payer = (env[SENDER_COST_PAYER_ENV] ?? "").trim();
  return { asOf: SENDER_PRICING_AS_OF, lines: [...SENDER_COST_LINES], note: SENDER_COST_NOTE, payer: payer || null };
}

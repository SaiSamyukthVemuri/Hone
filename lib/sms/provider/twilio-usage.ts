import "server-only";
import type { TwilioCredentials } from "../twilio-account";
import { accountRequest } from "./twilio-subaccounts";
import { asArray, asRecord } from "./types";

export type TextingCost = { messages: number; carrierFees: number; numbers: number; total: number };

const LIMIT_MS = 8_000;
const CATEGORIES = { messages: "sms", carrierFees: "sms-messages-carrierfees", numbers: "phonenumbers", total: "totalprice" } as const;

async function price(account: TwilioCredentials, category: string, from: string, through: string): Promise<number | null> {
  const query = new URLSearchParams({ Category: category, StartDate: from, EndDate: through, IncludeSubaccounts: "false" });
  const res = await accountRequest(account, `https://api.twilio.com/2010-04-01/Accounts/${account.accountSid}/Usage/Records.json?${query}`, undefined, LIMIT_MS);
  const rows = res.ok ? asArray(asRecord(res.json)?.usage_records) : null;
  if (!rows || rows.length > 1) return null;
  if (rows.length === 0) return 0;
  const row = asRecord(rows[0]);
  const amount = typeof row?.price === "string" || typeof row?.price === "number" ? Number(row.price) : NaN;
  // Security: another account, category or currency, or a price that is no number, counts as not read.
  const fits = row?.account_sid === account.accountSid && row.category === category && String(row.price_unit).toLowerCase() === "usd";
  return fits && String(row?.price).trim() !== "" && Number.isFinite(amount) && amount >= 0 ? amount : null;
}

// Constraint: one missing figure makes the whole reading missing, so a total is never shown without its parts.
export async function readTextingCost(account: TwilioCredentials, from: string, through: string): Promise<TextingCost | null> {
  const cost: TextingCost = { messages: 0, carrierFees: 0, numbers: 0, total: 0 };
  for (const name of Object.keys(CATEGORIES) as (keyof TextingCost)[]) {
    const amount = await price(account, CATEGORIES[name], from, through);
    if (amount === null) return null;
    cost[name] = amount;
  }
  // Constraint: no total while a part of it cost something is a figure that is not ready yet.
  return cost.total === 0 && cost.messages + cost.carrierFees + cost.numbers > 0 ? null : cost;
}

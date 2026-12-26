import { PLATFORM_FEE_POINTS, platformFeeSummary } from "@/lib/billing/platform-fee-copy";
import { letter } from "./frame";

export const PLATFORM_FEE_NOTICE_SUBJECT = "Hone’s platform fee on card payments: 30 days’ notice";

// Constraint: DRAFT words; the owner of Hone approves them before the fee wording gets its final name.
export function buildPlatformFeeNoticeEmail({ studioName, currency, earliestDay, origin }: { studioName: string; currency: "usd" | "cad"; earliestDay: string; origin: string }): { subject: string; html: string; text: string } {
  const studio = studioName.replace(/[*[\]\s]+/g, " ").trim();
  return letter(PLATFORM_FEE_NOTICE_SUBJECT, `Hi,

You own **${studio}** on Hone, and your studio takes card payments through Hone. We plan to start our 0.5% platform fee for your studio. This is your notice, at least 30 days before.

**What the fee is**

${platformFeeSummary(currency)}

${PLATFORM_FEE_POINTS.map((point) => "- " + point).join("\n")}

**When it starts**

- Not before **${earliestDay}**.
- Only after an owner of your studio has read and accepted it in Hone.
- Only when we switch it on after that. Until then you pay no platform fee.

**What to do**

Read the fee and accept it under Payments in your settings: ${origin}/settings/payments

If you do not accept it, the fee does not start. Questions, or you do not agree? Reply to this email.

The Hone team`);
}

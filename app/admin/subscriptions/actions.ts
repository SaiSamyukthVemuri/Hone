"use server";

import { readHeldPurchases } from "@/lib/admin/console-reads";
import { settleHeld } from "@/lib/admin/held";
import { HELD_REASON_MAX, isHeldChoice, type HeldAnswer, type HeldChoice } from "@/lib/admin/held-choices";
import { commercialOperator } from "@/lib/commercial/server";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";

const keySet = () => Boolean(process.env.HONE_BILLING_STRIPE_SECRET_KEY);

export async function settleHeldAction(input: { attempt: string; choice: HeldChoice; studio: string | null; reason: string }): Promise<HeldAnswer> {
  const operator = await commercialOperator("held_purchase_settled", null);
  if (!keySet()) return { status: "no_key" };
  const reason = String(input.reason ?? "").trim();
  const studio = input.choice === "link" ? input.studio : null;
  if (!STUDIO_ID_SHAPE.test(input.attempt) || !isHeldChoice(input.choice) || reason.length < 1 || reason.length > HELD_REASON_MAX ||
      (input.choice === "link" && !STUDIO_ID_SHAPE.test(studio ?? ""))) return { status: "invalid" };
  const list = await readHeldPurchases(operator.admin);
  if (!list) return { status: "unread" };
  const held = list.find((one) => one.id === input.attempt);
  if (!held) return { status: "gone" };
  return settleHeld(operator, { attempt: held.id, choice: input.choice, studio, subscription: held.subscription, reason });
}

export async function recordHeldAgainAction(attempt: string): Promise<HeldAnswer> {
  const operator = await commercialOperator("held_purchase_settled", null);
  if (!keySet()) return { status: "no_key" };
  if (!STUDIO_ID_SHAPE.test(attempt)) return { status: "invalid" };
  return settleHeld(operator, { attempt, choice: "record", studio: null, subscription: null, reason: "Recording the state in Stripe again" });
}

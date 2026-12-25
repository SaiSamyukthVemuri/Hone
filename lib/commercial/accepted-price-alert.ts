import "server-only";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";

const MESSAGES = {
  refused: "An owner wanted to accept Hone's new offer, but their live subscription is already running and Hone does not change a live subscription. Nothing was accepted and the price stays the same. Withdraw the offer in Admin and write to the owner.",
  not_set: "An owner accepted Hone's new offer while their first payment arrived, so the live subscription goes on at the price they paid. Hone does not change a live subscription. Compare the offer with the subscription in Stripe and write to the owner.",
  page_open: "An owner accepted Hone's new offer, but Hone could not make sure that no payment page with the older price is open. Such a page ends by itself after 31 minutes. Look in Stripe whether this studio paid the older price in that time.",
};

export async function alertAcceptedPrice(kind: keyof typeof MESSAGES, studioId: string, agreementId: string): Promise<void> {
  await recordOpsAlertDurably({
    severity: "critical", event: "studio_offer_price_" + kind, message: MESSAGES[kind], route: "app/(app)/settings/subscription",
    // Security: without studioId, members of the studio cannot read it.
    safeDetails: { studio_id: studioId, agreement: agreementId }, dedupeKey: kind + ":" + agreementId,
  });
}

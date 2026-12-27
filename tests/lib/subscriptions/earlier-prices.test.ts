import { describe, expect, it } from "vitest";
import { planForPriceId, planPriceLabel, planPriceOf } from "@/lib/subscriptions/plans";
import { decideBillingEvent } from "@/lib/subscriptions/webhook";
import { ENV_ON, event, SOLO_PRICE, STUDIO_PRICE, subscription } from "./helpers/fake-billing-client";

const env = { ...ENV_ON, HONE_STRIPE_EARLIER_PRICES: "price_old1:solo:3900, price_old2:studio:7950" };

describe("prices that Hone no longer sells", () => {
  it("knows the plan and the amount of each, beside the two that are sold", () => {
    expect(planPriceOf("price_old1", env)).toEqual({ plan: "solo", amount: 3900 });
    expect(planPriceOf("price_old2", env)).toEqual({ plan: "studio", amount: 7950 });
    expect(planPriceOf(SOLO_PRICE, env)).toEqual({ plan: "solo", amount: 4900 });
    expect(planForPriceId(STUDIO_PRICE, env)).toBe("studio");
    expect(planPriceOf("price_other", env)).toBeNull();
    expect(planPriceOf("price_old1", ENV_ON)).toBeNull();
  });

  it("the list never changes what a sold price costs", () => {
    expect(planPriceOf(SOLO_PRICE, { ...ENV_ON, HONE_STRIPE_EARLIER_PRICES: SOLO_PRICE + ":solo:100" })).toEqual({ plan: "solo", amount: 4900 });
  });

  it.each(["price_a:solo", "price_a:team:4900", "price_a:solo:49.00", "price_a:solo:0", "price_a:solo:-4900", ":solo:4900", "price a:solo:4900"])("a wrong entry (%s) counts for nothing and leaves the others", (entry) => {
    const mixed = { ...ENV_ON, HONE_STRIPE_EARLIER_PRICES: entry + ",price_old1:solo:3900" };
    expect(planPriceOf("price_a", mixed)).toBeNull();
    expect(planPriceOf("price_old1", mixed)).toEqual({ plan: "solo", amount: 3900 });
  });

  it("a subscription at an earlier price is accepted at exactly its amount", () => {
    const decide = (unit_amount: number) => decideBillingEvent({
      event: event(), subscription: subscription({}, { id: "price_old1", unit_amount }), env,
      known: { eventProcessed: false, subscription: null, userStudioCreationUnlocked: false },
    });
    expect(decide(3900)).toMatchObject({ kind: "apply", entitlement: { plan: "solo" } });
    expect(decide(4900)).toEqual({ kind: "refused", reason: "amount" });
  });

  it("the page shows what the studio pays", () => {
    expect(planPriceLabel("solo")).toBe("$49 USD/month");
    expect(planPriceLabel("solo", 3900)).toBe("$39 USD/month");
    expect(planPriceLabel("studio", 7950)).toBe("$79.50 USD/month");
  });
});

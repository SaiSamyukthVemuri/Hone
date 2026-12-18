import type Stripe from "stripe";

export function connectedAccountCreateParams(country: "CA", studioId: string): Stripe.AccountCreateParams {
  return {
    type: "express",
    country,
    capabilities: {
      card_payments: { requested: true },
      transfers: { requested: true },
    },
    metadata: {
      hone_studio_id: studioId,
    },
  };
}

export type UsAccountCreateParams = {
  identity: { country: "us" };
  dashboard: "full";
  defaults: { currency: "usd"; responsibilities: { fees_collector: "stripe"; losses_collector: "stripe" } };
  configuration: { merchant: { capabilities: { card_payments: { requested: true } } } };
  metadata: { hone_studio_id: string };
};

export function usAccountCreateParams(studioId: string): UsAccountCreateParams {
  return {
    identity: { country: "us" },
    dashboard: "full",
    defaults: { currency: "usd", responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
    configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
    metadata: { hone_studio_id: studioId },
  };
}

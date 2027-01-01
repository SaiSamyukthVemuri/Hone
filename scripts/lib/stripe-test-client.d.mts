import type Stripe from "stripe";

export const RAW_CARD_REFUSED: string;
export function sendsRawCard(body: string | Uint8Array | null | undefined): boolean;
export function openStripeTestClient(key: string | undefined, config?: Stripe.StripeConfig): Stripe;

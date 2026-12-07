import Stripe from "stripe";

export function isDefinitiveChargeRefusal(err: unknown): boolean {
  return isDefinitiveStripeRefusal(err) && !(err instanceof Stripe.errors.StripeRateLimitError);
}

export function isDefinitiveStripeRefusal(err: unknown): boolean {
  return (
    err instanceof Stripe.errors.StripeCardError ||
    err instanceof Stripe.errors.StripeInvalidRequestError ||
    err instanceof Stripe.errors.StripeAuthenticationError ||
    err instanceof Stripe.errors.StripePermissionError ||
    err instanceof Stripe.errors.StripeRateLimitError
  );
}

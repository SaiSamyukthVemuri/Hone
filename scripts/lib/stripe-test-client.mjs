import Stripe from "stripe";

export const RAW_CARD_REFUSED =
  "Refused before sending: this request carries a card number or security code. " +
  "Use a Stripe test PaymentMethod such as pm_card_visa, or type a test card into Stripe Checkout or Elements in a browser.";

/** True when a Stripe request body has a card number or security code field, form-encoded (v1) or JSON (v2). */
export function sendsRawCard(body) {
  if (!body) return false;
  let text = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
  try {
    text = decodeURIComponent(text);
  } catch {
    // A stray percent sign is not an encoding; read the body as it is.
  }
  return /(?:^|&)[^=&]*\[(?:number|cvc)\]=/.test(text) || /"(?:number|cvc)"\s*:/.test(text);
}

/** A Stripe client for sandbox work. It accepts test keys only and never sends a card number or security code. */
export function openStripeTestClient(key, config = {}) {
  if (!/^(?:sk|rk)_test_/.test(key ?? "")) throw new Error("A Stripe test key is required.");
  const http = config.httpClient ?? Stripe.createNodeHttpClient();
  const send = http.makeRequest.bind(http);
  http.makeRequest = (host, port, path, method, headers, body, ...rest) => {
    if (sendsRawCard(body)) return Promise.reject(new Error(RAW_CARD_REFUSED));
    return send(host, port, path, method, headers, body, ...rest);
  };
  return new Stripe(key, { ...config, httpClient: http });
}

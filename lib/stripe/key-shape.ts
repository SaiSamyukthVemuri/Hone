// The one place that reads a Stripe secret key's shape. Stripe issues two kinds of secret key, standard (sk_) and restricted (rk_),
// each in a test and a live mode. Mode is all the live/test gates look at: an rk_live_ key is live and gets every gate an sk_live_
// key gets, and an rk_test_ key is test exactly like sk_test_. Pure and free of "server-only" so the e2e helpers can use it too.
//
// Exact-case prefix match only, with no body rule: a bare "sk_live_" or "rk_live_" is still live, so every live refusal keeps firing
// on a short or garbage body. Anything else (pk_, whsec_, an rk_ key without a mode, empty) is not a secret key.

export type StripeSecretKeyShape = { mode: "test" | "live"; kind: "standard" | "restricted" };

const PREFIXES: ReadonlyArray<readonly [prefix: string, shape: StripeSecretKeyShape]> = [
  ["sk_test_", { mode: "test", kind: "standard" }],
  ["sk_live_", { mode: "live", kind: "standard" }],
  ["rk_test_", { mode: "test", kind: "restricted" }],
  ["rk_live_", { mode: "live", kind: "restricted" }],
];

const match = (raw: string) => PREFIXES.find(([prefix]) => raw.startsWith(prefix));

export function parseStripeSecretKey(raw: string): StripeSecretKeyShape | null {
  const hit = match(raw);
  return hit ? { ...hit[1] } : null;
}

/** The key with its secret-key prefix removed, or the input unchanged when it has none. */
export function stripeSecretKeyBody(raw: string): string {
  const hit = match(raw);
  return hit ? raw.slice(hit[0].length) : raw;
}

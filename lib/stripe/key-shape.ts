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

export function stripeSecretKeyBody(raw: string): string {
  const hit = match(raw);
  return hit ? raw.slice(hit[0].length) : raw;
}

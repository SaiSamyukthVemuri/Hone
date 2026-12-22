import "server-only";

export function depositsEnabled(): boolean {
  return process.env.HONE_STRIPE_DEPOSITS_ENABLED === "true";
}

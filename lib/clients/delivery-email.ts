// Constraint: a first-visit client kept under pending_email (0471) is emailed at that address.
export function clientDeliveryEmail(
  client: { email?: string | null; pending_email?: string | null } | null | undefined,
): string | null {
  return client?.email ?? client?.pending_email ?? null;
}

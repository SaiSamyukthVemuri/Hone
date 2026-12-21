const POLICY_HASH = /^[0-9a-f]{64}$/;

export function firstVisitFinishHref(slug: string, holdId: string, policyHash: string | null): string {
  const base = `/book/${slug}/visit/finish?hold=${holdId}`;
  return policyHash ? `${base}&policy=${policyHash}` : base;
}

// Constraint: use the hash carried from the booking step; a recomputed one would defeat 0508's policy_changed.
export function finishPolicyHash(input: {
  scoped: boolean;
  policy: string | null;
  currentHash: string;
  carriedHash: string | null | undefined;
}): string | null {
  if (!input.scoped) return input.policy ? input.currentHash : null;
  return input.carriedHash && POLICY_HASH.test(input.carriedHash) ? input.carriedHash : null;
}

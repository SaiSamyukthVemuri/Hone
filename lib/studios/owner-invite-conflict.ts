export type PendingOwnerInviteRow = { expires_at?: string | null };

// Constraint: a row without expires_at predates 0447 and counts as live, so the check is safe before the apply.
export function isLivePendingInvitation(row: PendingOwnerInviteRow, now: Date): boolean {
  if (row.expires_at == null) return true;
  const expiresAt = Date.parse(row.expires_at);
  return Number.isNaN(expiresAt) || expiresAt > now.getTime();
}

export function hasLivePendingInvitation(rows: readonly PendingOwnerInviteRow[] | null | undefined, now: Date): boolean {
  return (rows ?? []).some((row) => isLivePendingInvitation(row, now));
}

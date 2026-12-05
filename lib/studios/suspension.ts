// HON-83. Whether a studio row is suspended (migration 0412, studios.suspended_at).
//
// ABSENT OR NULL MEANS ACTIVE. Until 0412 is applied the column does not exist, and a row read
// with `select *` simply has no such key: every studio then behaves exactly as it does today.
// That is also why suspended_at is NOT on the generated Studio type, which must match the
// hosted schema; callers pass the row as a plain object.
//
// ANY OTHER PRESENT VALUE MEANS SUSPENDED. A timestamp is the normal case; a value this code
// does not understand must never be what grants access.
//
// PURE AND ISOMORPHIC: pages, actions, crons, the self-service policy and tests import it.

export function studioIsSuspended(studio: object | null | undefined): boolean {
  if (!studio) return false;
  const value = (studio as { suspended_at?: unknown }).suspended_at;
  return value !== undefined && value !== null;
}

/** Staff-facing copy for /no-access. Never shown to clients or the public. */
export function studioSuspendedStaffMessage(studioNames: readonly string[]): string {
  const names = studioNames.map((n) => n.trim()).filter((n) => n.length > 0);
  if (names.length > 1) {
    return `${names.join(", ")} are suspended on Hone. Their data is kept, but nobody can sign in to them until they are restored. Contact Hone support.`;
  }
  const which = names[0] ?? "Your studio";
  return `${which} is suspended on Hone. Its data is kept, but nobody can sign in to it until it is restored. Contact Hone support.`;
}

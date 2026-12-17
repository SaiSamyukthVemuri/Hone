
export function studioIsSuspended(studio: object | null | undefined): boolean {
  if (!studio) return false;
  const value = (studio as { suspended_at?: unknown }).suspended_at;
  return value !== undefined && value !== null;
}

export function studioSuspendedStaffMessage(studioNames: readonly string[]): string {
  const names = studioNames.map((n) => n.trim()).filter((n) => n.length > 0);
  if (names.length > 1) {
    return `${names.join(", ")} are suspended on Hone. Their data is kept, but nobody can sign in to them until they are restored. Contact Hone support.`;
  }
  const which = names[0] ?? "Your studio";
  return `${which} is suspended on Hone. Its data is kept, but nobody can sign in to it until it is restored. Contact Hone support.`;
}

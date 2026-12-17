export const UNKNOWN_AUTHOR = "Unknown author";

export function authorLabel(name: string | null | undefined): string {
  const trimmed = name?.trim();
  return trimmed ? trimmed : UNKNOWN_AUTHOR;
}

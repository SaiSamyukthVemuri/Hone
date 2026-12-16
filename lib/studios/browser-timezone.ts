export function browserTimezone(): string | null {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
}

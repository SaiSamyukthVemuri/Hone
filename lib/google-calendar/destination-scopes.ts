export type CalendarDestinationMode = "dedicated_app_created" | "existing_owned";

export const CALENDAR_DESTINATION_MODES: readonly CalendarDestinationMode[] = [
  "dedicated_app_created",
  "existing_owned",
] as const;

export const CALENDAR_APP_CREATED_SCOPE =
  "https://www.googleapis.com/auth/calendar.app.created";
export const CALENDAR_EVENTS_OWNED_SCOPE =
  "https://www.googleapis.com/auth/calendar.events.owned";

export function isCalendarDestinationMode(
  mode: unknown,
): mode is CalendarDestinationMode {
  return mode === "dedicated_app_created" || mode === "existing_owned";
}

export function requiredEventScopesForDestination(
  mode: string | null | undefined,
): string[] | null {
  switch (mode) {
    case "dedicated_app_created":
      return [CALENDAR_APP_CREATED_SCOPE];
    case "existing_owned":
      return [CALENDAR_EVENTS_OWNED_SCOPE];
    case undefined:
    case null:
    default:
      return null;
  }
}

export function requiredEventScopeFor(
  mode: string | null | undefined,
): string | null {
  const scopes = requiredEventScopesForDestination(mode);
  return scopes && scopes.length === 1 ? scopes[0] : null;
}

export function normalizeGrantedScopes(
  providerScopes: string | readonly string[] | null | undefined,
): string[] {
  if (providerScopes == null) return [];
  const parts = Array.isArray(providerScopes)
    ? providerScopes
    : String(providerScopes).split(/\s+/);
  const seen = new Set<string>();
  for (const raw of parts) {
    const s = typeof raw === "string" ? raw.trim() : "";
    if (s.length > 0) seen.add(s);
  }
  return [...seen];
}

export function hasRequiredEventScopes(
  mode: string | null | undefined,
  grantedScopes: string | readonly string[] | null | undefined,
): boolean {
  const required = requiredEventScopesForDestination(mode);
  if (required == null || required.length === 0) return false;
  const granted = new Set(normalizeGrantedScopes(grantedScopes));
  return required.every((scope) => granted.has(scope));
}

export function missingRequiredEventScopes(
  mode: string | null | undefined,
  grantedScopes: string | readonly string[] | null | undefined,
): string[] {
  const required = requiredEventScopesForDestination(mode);
  if (required == null) return [];
  const granted = new Set(normalizeGrantedScopes(grantedScopes));
  return required.filter((scope) => !granted.has(scope));
}

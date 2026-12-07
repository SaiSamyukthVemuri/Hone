const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AnalyticsActor =
  | { readonly kind: "user"; readonly id: string }
  | { readonly kind: "studio"; readonly id: string };

declare const distinctIdBrand: unique symbol;
export type AnalyticsDistinctId = string & {
  readonly [distinctIdBrand]: "AnalyticsDistinctId";
};

export function isAnalyticsUuid(id: unknown): id is string {
  return typeof id === "string" && UUID_RE.test(id);
}

export function resolveDistinctId(
  actor: AnalyticsActor,
): AnalyticsDistinctId | null {
  if (!isAnalyticsUuid(actor.id)) return null;
  const value = actor.kind === "studio" ? `studio:${actor.id}` : actor.id;
  return value as AnalyticsDistinctId;
}

const ALLOWED_ROLES = new Set(["owner", "practitioner"]);

export type AnalyticsRole = "owner" | "practitioner";

export function validateRole(role: unknown): AnalyticsRole | null {
  return typeof role === "string" && ALLOWED_ROLES.has(role)
    ? (role as AnalyticsRole)
    : null;
}

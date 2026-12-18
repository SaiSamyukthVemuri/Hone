export const SENTRY_EGRESS_GUARD_MARK = Symbol.for("hone.e2e.sentryEgressGuard");

export function isSentryEgressGuardArmed(scope: object = globalThis): boolean {
  const mark: unknown = (scope as Record<symbol, unknown>)[SENTRY_EGRESS_GUARD_MARK];
  return (
    typeof mark === "object" &&
    mark !== null &&
    (mark as { active?: unknown }).active === true
  );
}

export function localE2eBuildSentryOverrides(scope: object = globalThis): {
  authToken?: string;
} {
  return isSentryEgressGuardArmed(scope) ? { authToken: "" } : {};
}

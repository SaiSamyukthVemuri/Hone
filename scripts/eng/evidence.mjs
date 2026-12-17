#!/usr/bin/env node

export const UNKNOWN = "UNKNOWN";

export const COMPLETE = "COMPLETE";
export const INCOMPLETE = "INCOMPLETE";

export const AUTHORIZED = "AUTHORIZED";
export const UNAUTHORIZED = "UNAUTHORIZED";

export function evidence(value, { completeness, authority, reason }) {
  return Object.freeze({ value, completeness, authority, reason });
}

export function mayAssertPositive(env) {
  return env?.completeness === COMPLETE && env?.authority === AUTHORIZED;
}

export const CODEX_ACTOR = Object.freeze({
  id: 199175422,
  type: "Bot",
  login: "chatgpt-codex-connector[bot]",
});

export function actorAuthority(user, trusted = CODEX_ACTOR) {
  if (!user || user.id === undefined || user.id === null) {
    return { authority: UNKNOWN, reason: "actor identity is missing from the object" };
  }
  if (user.id === trusted.id && user.type === trusted.type) {
    return { authority: AUTHORIZED, reason: `actor id ${user.id} is the trusted reviewer` };
  }
  return {
    authority: UNAUTHORIZED,
    reason: `actor id ${user.id} (${user.login ?? "unknown login"}) is not the trusted reviewer`,
  };
}

export function collectionEvidence(items, { totalCount = null, error = null, pages = null } = {}) {
  if (error) {
    return evidence(UNKNOWN, {
      completeness: UNKNOWN,
      authority: UNKNOWN,
      reason: `collection could not be read: ${error}`,
    });
  }
  const collected = Array.isArray(items) ? items.length : 0;
  if (totalCount !== null && totalCount !== undefined && collected < totalCount) {
    return evidence(items, {
      completeness: INCOMPLETE,
      authority: AUTHORIZED,
      reason: `collected ${collected} of ${totalCount} reported by the API${pages ? ` across ${pages} page(s)` : ""}`,
    });
  }
  return evidence(items, {
    completeness: COMPLETE,
    authority: AUTHORIZED,
    reason:
      totalCount === null || totalCount === undefined
        ? `collected ${collected} item(s); the API reported no total to check against`
        : `collected ${collected} of ${totalCount} reported by the API`,
  });
}

export function verdictEvidence({ sourceType, sourceId, user, reviewedCommit, clean, hasBody = true }) {
  const { authority, reason } = actorAuthority(user);
  const completeness = hasBody && reviewedCommit ? COMPLETE : INCOMPLETE;
  const completenessReason = !hasBody
    ? "the review object carries no body, so it states no verdict"
    : !reviewedCommit
      ? "no reviewed commit is declared, so the verdict names no head"
      : "verdict text and reviewed commit are both present";
  return Object.freeze({
    sourceType,
    sourceId,
    actor: user?.login ?? UNKNOWN,
    actorId: user?.id ?? null,
    reviewedCommit: reviewedCommit ?? null,
    clean: clean ?? null,
    completeness,
    authority,
    reason: `${completenessReason}; ${reason}`,
  });
}

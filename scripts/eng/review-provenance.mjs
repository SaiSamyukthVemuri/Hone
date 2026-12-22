#!/usr/bin/env node

import { AUTHORIZED, COMPLETE, mayAssertPositive, UNKNOWN } from "./evidence.mjs";

export function shaMatches(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const n = Math.min(a.length, b.length);
  if (n < 7) return false;
  return a.slice(0, n).toLowerCase() === b.slice(0, n).toLowerCase();
}

const valueOf = (env) => (!env || env.value === null || env.value === UNKNOWN ? UNKNOWN : env.value);

export function classifyInlineComment(c, head) {
  const isFinding = Boolean(c.severity);
  const raisedAt = c.originalCommitId;
  const displayedAt = c.commitId;
  const reAnchored =
    Boolean(raisedAt) && Boolean(displayedAt) && !shaMatches(raisedAt, displayedAt);

  let freshness;
  if (!raisedAt || head === UNKNOWN) freshness = UNKNOWN;
  else if (shaMatches(raisedAt, head)) freshness = "fresh";
  else freshness = "carried";

  return {
    id: c.id,
    kind: isFinding ? "finding" : "acknowledgement",
    severity: c.severity ?? null,
    title: c.title ?? null,
    path: c.path,
    line: c.line,
    raisedAt,
    displayedAt,
    reAnchored,
    freshness,
    isReply: c.inReplyToId !== null && c.inReplyToId !== undefined,
  };
}

export function collectVerdicts(facts) {
  const head = facts.head;
  const reviews = valueOf(facts.reviews);
  const issues = valueOf(facts.issueComments);
  if (head === UNKNOWN || reviews === UNKNOWN || issues === UNKNOWN) return UNKNOWN;

  const all = [
    ...issues.filter((c) => c.verdict).map((c) => c.verdict),
    ...reviews.map((r) => r.verdict),
  ];

  return all.map((v) => ({
    ...v,
    atHead: shaMatches(v.reviewedCommit ?? "", head),
    usable: mayAssertPositive(v),
  }));
}

export function reviewCompletionAtHead(facts) {
  const head = facts.head;
  const inline = valueOf(facts.inlineComments);
  const issues = valueOf(facts.issueComments);
  const verdicts = collectVerdicts(facts);

  if (head === UNKNOWN || inline === UNKNOWN || issues === UNKNOWN || verdicts === UNKNOWN) {
    return {
      status: UNKNOWN,
      reason: "one or more review surfaces could not be read",
      evidence: [],
      staleEvidence: [],
      unauthorizedEvidence: [],
      freshFindings: UNKNOWN,
    };
  }

  const atHead = verdicts.filter((v) => v.atHead);
  const usable = atHead.filter((v) => v.usable);
  const unauthorizedEvidence = atHead.filter((v) => v.authority !== AUTHORIZED);
  const incompleteAtHead = atHead.filter((v) => v.authority === AUTHORIZED && v.completeness !== COMPLETE);
  const staleEvidence = verdicts.filter((v) => !v.atHead);

  const classified = inline.map((c) => classifyInlineComment(c, head));
  const freshFindings = classified.filter((c) => c.kind === "finding" && c.freshness === "fresh");
  const carriedFindings = classified.filter((c) => c.kind === "finding" && c.freshness === "carried");

  const requestsAtHead = issues.filter(
    (c) => c.isReviewRequest && (c.requestedCommit === null || shaMatches(c.requestedCommit, head)),
  );

  const codexAtHead = issues.map((c) => c.reviewState).filter((s) => s && shaMatches(s.commit, head));
  const running = codexAtHead.some((s) => s.running);

  let status;
  let reason;
  if (running && freshFindings.length === 0) {
    status = "REQUESTED_UNANSWERED";
    reason = "the trusted reviewer says its review of this head is still running";
  } else if (usable.length === 0) {
    if (unauthorizedEvidence.length > 0) {
      status = UNKNOWN;
      reason = `a verdict names this head but its actor is not the trusted reviewer (${unauthorizedEvidence[0].reason})`;
    } else if (incompleteAtHead.length > 0) {
      status = UNKNOWN;
      reason = `a trusted review object exists at this head but states no verdict (${incompleteAtHead[0].reason})`;
    } else if (codexAtHead.some((s) => !s.running)) {
      status = UNKNOWN;
      reason = "the trusted reviewer finished at this head but does not say it is clean; read its findings on GitHub";
    } else if (requestsAtHead.length > 0) {
      status = "REQUESTED_UNANSWERED";
      reason = "a review was requested for this head and no usable verdict for this head exists yet";
    } else {
      status = "NONE";
      reason = "no usable verdict names this head";
    }
  } else if (freshFindings.length > 0) {
    status = "COMPLETE_WITH_FINDINGS";
    reason = `trusted verdict for this head, with ${freshFindings.length} finding(s) raised at it`;
  } else if (usable.some((v) => v.clean === true)) {
    status = "COMPLETE_CLEAN";
    reason = "trusted, complete verdict for this head reports no findings";
  } else {
    status = UNKNOWN;
    reason = "a trusted verdict names this head but states neither a clean result nor findings";
  }

  return {
    status,
    reason,
    running,
    evidence: usable,
    staleEvidence,
    unauthorizedEvidence,
    freshFindings,
    carriedFindings,
    acknowledgements: classified.filter((c) => c.kind === "acknowledgement").length,
    reAnchored: classified.filter((c) => c.reAnchored).length,
    requestsAtHead: requestsAtHead.length,
  };
}

export function ciAtHead(facts) {
  const head = facts.head;
  const env = facts.checkRuns;
  const runs = valueOf(env);

  if (head === UNKNOWN || runs === UNKNOWN) {
    return {
      status: UNKNOWN,
      reason: env?.reason ?? "check runs could not be read",
      completeness: env?.completeness ?? UNKNOWN,
      atHead: 0,
      failing: [],
      pending: [],
    };
  }

  const bound = runs.filter((c) => shaMatches(c.headSha ?? "", head));
  const foreign = runs.length - bound.length;
  const pending = bound.filter((c) => c.status !== "completed").map((c) => c.name);
  const failing = bound
    .filter((c) => c.status === "completed" && !["success", "skipped", "neutral"].includes(c.conclusion))
    .map((c) => c.name);

  const base = {
    completeness: env.completeness,
    atHead: bound.length,
    foreign,
    failing,
    pending,
  };

  if (failing.length > 0) return { status: "RED", reason: `${failing.length} check(s) failing at this head`, ...base };

  if (!mayAssertPositive(env)) {
    return { status: UNKNOWN, reason: env.reason, ...base };
  }
  if (bound.length === 0) {
    return {
      status: UNKNOWN,
      reason: "no check run is bound to this head; nothing ran is not the same as nothing failed",
      ...base,
    };
  }
  if (pending.length > 0) return { status: "PENDING", reason: `${pending.length} check(s) still running`, ...base };
  return { status: "GREEN", reason: `${bound.length} complete check(s) bound to this head`, ...base };
}

export function summarize(facts) {
  const review = reviewCompletionAtHead(facts);
  const ci = ciAtHead(facts);
  return {
    repo: facts.repo,
    pr: facts.pr,
    head: facts.head,
    pullRequest: facts.pullRequest,
    ci,
    review: {
      status: review.status,
      reason: review.reason,
      evidenceCount: review.evidence.length,
      staleEvidenceCount: review.staleEvidence.length,
      unauthorizedEvidenceCount: review.unauthorizedEvidence.length,
      requestsAtHead: review.requestsAtHead,
    },
    findings: {
      fresh: review.freshFindings === UNKNOWN ? UNKNOWN : review.freshFindings.length,
      carried: review.carriedFindings === undefined ? UNKNOWN : review.carriedFindings.length,
      reAnchored: review.reAnchored ?? UNKNOWN,
      acknowledgements: review.acknowledgements ?? UNKNOWN,
      bySeverity:
        review.freshFindings === UNKNOWN
          ? UNKNOWN
          : review.freshFindings.reduce((acc, f) => {
              acc[f.severity] = (acc[f.severity] ?? 0) + 1;
              return acc;
            }, {}),
    },
    unavailable: facts.unavailable,
  };
}

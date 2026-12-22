#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { actorAuthority, AUTHORIZED, collectionEvidence, evidence, verdictEvidence, UNKNOWN } from "./evidence.mjs";

export { UNKNOWN };

export const DEFAULT_REPO = "SaiSamyukthVemuri/Hone";

const SEVERITY_BADGE = /!\[(P[0-3]) Badge\]/;

const FINDING_TITLE = /<\/sub><\/sub>\s+(.+?)\*\*/s;

const REVIEWED_COMMIT = /Reviewed commit:\*\*\s*`([0-9a-f]{7,40})`/;

const CLEAN_VERDICT = /Didn't find any major issues/i;

const REVIEW_REQUEST = /@codex\s+review/i;

const CODEX_STATE = /<!-- codex-review-state:v1 (\{.*?\}) -->/;

const FULL_SHA = /^[0-9a-f]{40}$/;

const SHA_IN_TEXT = /`([0-9a-f]{7,40})`/;

export function ghFetcher({ repo = DEFAULT_REPO } = {}) {
  return (path, { paginate = false } = {}) => {
    const args = ["api", path.replace("{repo}", repo)];
    if (paginate) args.push("--paginate", "--slurp");
    try {
      const out = execFileSync("gh", args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      });
      return { ok: true, data: JSON.parse(out) };
    } catch (err) {
      const stderr = String(err.stderr ?? err.message ?? "").trim().split("\n")[0];
      return { ok: false, reason: stderr || "gh api call failed" };
    }
  };
}

const shortSha = (sha) => (typeof sha === "string" ? sha.slice(0, 10) : sha);

export function projectInlineComment(c) {
  const body = String(c.body ?? "");
  const severity = body.match(SEVERITY_BADGE)?.[1] ?? null;
  const title = body.match(FINDING_TITLE)?.[1]?.trim().replace(/\*+$/, "") ?? null;
  return {
    id: c.id,
    author: c.user?.login ?? UNKNOWN,
    authorId: c.user?.id ?? null,
    commitId: c.commit_id ?? null,
    originalCommitId: c.original_commit_id ?? null,
    path: c.path ?? null,
    line: c.line ?? c.original_line ?? null,
    inReplyToId: c.in_reply_to_id ?? null,
    severity,
    title: severity ? title : null,
    reactionCount: c.reactions?.total_count ?? 0,
    createdAt: c.created_at ?? null,
  };
}

export function projectReview(r) {
  const body = String(r.body ?? "");
  const hasBody = body.trim().length > 0;
  const reviewedCommit = body.match(REVIEWED_COMMIT)?.[1] ?? null;
  return {
    id: r.id,
    author: r.user?.login ?? UNKNOWN,
    authorId: r.user?.id ?? null,
    state: r.state ?? UNKNOWN,
    commitId: r.commit_id ?? null,
    submittedAt: r.submitted_at ?? null,
    hasBody,
    verdict: verdictEvidence({
      sourceType: "review_object",
      sourceId: r.id,
      user: r.user,
      reviewedCommit: reviewedCommit ?? r.commit_id ?? null,
      clean: hasBody ? CLEAN_VERDICT.test(body) : null,
      hasBody,
    }),
  };
}

function codexState(body) {
  try {
    const review = JSON.parse(body.match(CODEX_STATE)?.[1] ?? "null")?.code_review;
    if (!FULL_SHA.test(review?.commit_sha) || !["running", "completed"].includes(review.status)) return null;
    return { commit: review.commit_sha, running: review.status === "running", findings: review.has_any_findings ?? null };
  } catch {
    return null;
  }
}

export function projectIssueComment(c) {
  const body = String(c.body ?? "");
  const fromCodex = actorAuthority(c.user).authority === AUTHORIZED;
  const reviewState = fromCodex ? codexState(body) : null;
  const saysClean = reviewState !== null && !reviewState.running && reviewState.findings === false;
  const verdictCommit = body.match(REVIEWED_COMMIT)?.[1] ?? (saysClean ? reviewState.commit : null);
  const isRequest = !fromCodex && REVIEW_REQUEST.test(body);
  return {
    id: c.id,
    author: c.user?.login ?? UNKNOWN,
    authorId: c.user?.id ?? null,
    createdAt: c.created_at ?? null,
    isVerdictCandidate: verdictCommit !== null,
    verdict:
      verdictCommit === null
        ? null
        : verdictEvidence({
            sourceType: "issue_comment",
            sourceId: c.id,
            user: c.user,
            reviewedCommit: verdictCommit,
            clean: saysClean || CLEAN_VERDICT.test(body),
            hasBody: body.trim().length > 0,
          }),
    reviewState,
    isReviewRequest: isRequest,
    requestedCommit: isRequest ? (body.match(SHA_IN_TEXT)?.[1] ?? null) : null,
  };
}

export function projectCheckRun(c) {
  return {
    name: c.name ?? UNKNOWN,
    status: c.status ?? UNKNOWN,
    conclusion: c.conclusion ?? null,
    headSha: c.head_sha ?? null,
    startedAt: c.started_at ?? null,
    app: c.app?.slug ?? null,
    suiteId: c.check_suite?.id ?? null,
  };
}

export function flattenCheckRunPages(data) {
  const pages = Array.isArray(data) ? data : [data];
  const items = [];
  let totalCount = null;
  for (const p of pages) {
    if (!p || typeof p !== "object") continue;
    if (typeof p.total_count === "number") totalCount = p.total_count;
    for (const r of p.check_runs ?? []) items.push(projectCheckRun(r));
  }
  return { items, totalCount, pages: pages.length };
}

function flattenArrayPages(data) {
  const pages = Array.isArray(data) && Array.isArray(data[0]) ? data : [data];
  return { items: pages.flat().filter(Boolean), pages: pages.length };
}

export function collectFacts({ pr, fetcher, repo = DEFAULT_REPO }) {
  const fetch = fetcher ?? ghFetcher({ repo });
  const unavailable = [];

  const raw = (name, path, opts) => {
    const r = fetch(path, opts);
    if (!r.ok) {
      unavailable.push({ surface: name, reason: r.reason });
      return { error: r.reason };
    }
    return { data: r.data };
  };

  const prRaw = raw("pull_request", `repos/{repo}/pulls/${pr}`);
  const head = prRaw.error ? UNKNOWN : (prRaw.data.head?.sha ?? UNKNOWN);

  const listSurface = (name, path, project) => {
    const r = raw(name, path, { paginate: true });
    if (r.error) return collectionEvidence(null, { error: r.error });
    const { items, pages } = flattenArrayPages(r.data);
    return collectionEvidence(items.map(project), { totalCount: null, pages });
  };

  const reviews = listSurface("reviews", `repos/{repo}/pulls/${pr}/reviews`, projectReview);
  const inlineComments = listSurface("inline_comments", `repos/{repo}/pulls/${pr}/comments`, projectInlineComment);
  const issueComments = listSurface("issue_comments", `repos/{repo}/issues/${pr}/comments`, projectIssueComment);

  let checkRuns;
  if (head === UNKNOWN) {
    checkRuns = collectionEvidence(null, { error: "the head sha is unknown, so no check runs can be bound to it" });
  } else {
    const r = raw("check_runs", `repos/{repo}/commits/${head}/check-runs`, { paginate: true });
    if (r.error) checkRuns = collectionEvidence(null, { error: r.error });
    else {
      const { items, totalCount, pages } = flattenCheckRunPages(r.data);
      checkRuns = collectionEvidence(items, { totalCount, pages });
    }
  }

  return {
    repo,
    pr: Number(pr),
    head,
    pullRequest: prRaw.error
      ? UNKNOWN
      : {
          number: prRaw.data.number,
          state: prRaw.data.state,
          isDraft: Boolean(prRaw.data.draft),
          head: prRaw.data.head?.sha ?? UNKNOWN,
          baseRef: prRaw.data.base?.ref ?? UNKNOWN,
          baseSha: prRaw.data.base?.sha ?? UNKNOWN,
          mergedAt: prRaw.data.merged_at ?? null,
          mergeCommit: prRaw.data.merge_commit_sha ?? null,
        },
    checkRuns,
    reviews,
    inlineComments,
    issueComments,
    unavailable,
  };
}

export function serializeFacts(facts) {
  const env = (e, sort) =>
    !e || e.value === UNKNOWN || e.value === null
      ? { value: UNKNOWN, completeness: e?.completeness ?? UNKNOWN, authority: e?.authority ?? UNKNOWN, reason: e?.reason ?? UNKNOWN }
      : { value: sort ? sort([...e.value]) : e.value, completeness: e.completeness, authority: e.authority, reason: e.reason };
  const byId = (xs) => xs.sort((a, b) => a.id - b.id);
  return JSON.stringify(
    {
      repo: facts.repo,
      pr: facts.pr,
      head: facts.head,
      pullRequest: facts.pullRequest,
      checkRuns: env(facts.checkRuns, (xs) => xs.sort((a, b) => a.name.localeCompare(b.name))),
      reviews: env(facts.reviews, byId),
      inlineComments: env(facts.inlineComments, byId),
      issueComments: env(facts.issueComments, byId),
      unavailable: facts.unavailable,
    },
    null,
    2,
  );
}

export { shortSha, evidence };

import {
  CI_DEFINITION_FILES,
  FAILED_CONCLUSIONS,
  JOB,
  PENDING_STATUSES,
  PRODUCTION_REF,
  TARGET_REPO_ID,
  WORKFLOW_ID,
  type RunSpec,
  type World,
} from "./world";

export type Outcome = "SUCCEEDED" | "FAILED" | "PENDING" | "NO_RUN" | "INCOMPLETE";
export type Result = { ok: true; outcome: Outcome; runs: number[] } | { ok: false; reason: string };

export interface Mutations {
  anyRunAtHead?: boolean;
  ignoreActivity?: boolean;
  useTotalCount?: boolean;
  stringTimeCompare?: boolean;
  strictlyAfter?: boolean;
  newestRunOnly?: boolean;
  skippedIsSuccess?: boolean;
  noSharedHead?: boolean;
  noBaseRefChanged?: boolean;
  noWindow?: boolean;
  noCiDefinition?: boolean;
  acceptInvalidTime?: boolean;
  oldStep8?: boolean;
  ignoreCreation?: boolean;
  geqNotStrict?: boolean;
  manualBaseChangesOnly?: boolean;
}

export const BASE_CHANGE_TYPES = ["BaseRefChangedEvent", "AutomaticBaseChangeSucceededEvent", "AutomaticBaseChangeFailedEvent"] as const;

const DAY = 86_400_000;

export function modelRequiredJobs(c: Record<string, boolean>): string[] {
  const out: string[] = [JOB.changes, JOB.aggregator];
  if (!c.docs_only) out.push(JOB.validate);
  if (c.database || c.security || c.full_matrix_required) out.push(JOB.db);
  if (c.payment || c.full_matrix_required) out.push(JOB.payment);
  if (c.mobile || c.full_matrix_required) out.push(JOB.mobile);
  if (c.google_calendar || c.full_matrix_required) out.push(JOB.google);
  return out.sort();
}

export function specModel(w: World, m: Mutations = {}): Result {
  const fail = (reason: string): Result => ({ ok: false, reason });
  const instant = (s: string) => !Number.isNaN(Date.parse(s));
  if (!m.acceptInvalidTime) {
    if (!w.runs.every((r) => instant(r.createdAt))) return fail("malformed");
    const events = [...w.activity.forcePush, ...w.activity.branchDeletion, ...w.activity.branchCreation];
    if (!events.every((e) => instant(e.timestamp))) return fail("malformed");
  }
  if ((w.compare.baseSha ?? w.pr.baseSha) !== w.pr.baseSha) return fail("malformed");
  const extraBaseEvents = w.prContext.extraBaseEvents ?? [];
  if (extraBaseEvents.some((t) => !(BASE_CHANGE_TYPES as readonly string[]).includes(t))) return fail("malformed");
  const counted = m.manualBaseChangesOnly ? extraBaseEvents.filter((t) => t === "BaseRefChangedEvent").length : extraBaseEvents.length;
  if (w.pr.baseRef !== PRODUCTION_REF) return fail("base_ref");
  const files = w.compare.files;
  const filesCapped = files.length >= 300;
  const baseRefChanges: number | "too_many" = w.prContext.baseRefHasNext
    ? "too_many"
    : m.useTotalCount && w.prContext.timelineTotalCount !== undefined
      ? w.prContext.timelineTotalCount
      : w.prContext.baseRefEvents + counted;
  const associated: number[] | "too_many" = w.prContext.associatedHasNext ? "too_many" : w.prContext.associated;

  if (w.pr.headRepoId !== TARGET_REPO_ID) return fail("fork_head");
  if (filesCapped || files.length !== w.prContext.changedFiles) return fail("diff_too_large");
  if (!m.noCiDefinition && files.some((f) => (CI_DEFINITION_FILES as readonly string[]).includes(f)))
    return fail("ci_definition_changed");
  if (!m.noBaseRefChanged && baseRefChanges !== 0) return fail("base_ref_changed");
  if (!m.noSharedHead) {
    const numbers = w.headBranchPrs.map((p) => p.number);
    const capped = numbers.length >= 100;
    if (capped || numbers.length !== 1 || numbers[0] !== w.pr.number) return fail("shared_head");
    if (associated === "too_many" || associated.length !== 1 || associated[0] !== w.pr.number)
      return fail("shared_head");
  }
  if (!(w.rules.includes("non_fast_forward") && w.rules.includes("deletion"))) return fail("base_history_unverified");
  const applicable = w.runs.filter((r) =>
    m.anyRunAtHead
      ? r.headSha === w.pr.headSha
      : r.workflowId === WORKFLOW_ID &&
        r.event === "pull_request" &&
        r.headSha === w.pr.headSha &&
        r.headRepoId === w.pr.headRepoId &&
        r.headBranch === w.pr.headRef,
  );
  const ids = (rs: RunSpec[]) => rs.map((r) => r.id).sort((a, b) => a - b);
  if (applicable.length === 0) return { ok: true, outcome: "NO_RUN", runs: [] };
  const at = (s: string) => Date.parse(s);
  const earliest = applicable
    .map((r) => r.createdAt)
    .reduce((a, b) => (m.stringTimeCompare ? (b < a ? b : a) : at(b) < at(a) ? b : a));
  if (!m.noWindow && at(w.observedAt) - at(earliest) > 360 * DAY) return fail("base_history_unverified");
  if (!m.ignoreActivity) {
    const { forcePush, branchDeletion, branchCreation } = w.activity;
    if (forcePush.length >= 100 || branchDeletion.length >= 100 || (!m.oldStep8 && branchCreation.length >= 100))
      return fail("base_history_unverified");
    const notBefore = (t: string) =>
      m.stringTimeCompare
        ? m.strictlyAfter
          ? t > earliest
          : t >= earliest
        : m.strictlyAfter
          ? at(t) > at(earliest)
          : m.geqNotStrict
            ? at(t) >= at(earliest)
            : !(at(t) < at(earliest));
    if (m.oldStep8) {
      if ([...forcePush, ...branchDeletion].some((e) => notBefore(e.timestamp))) return fail("base_history_unverified");
    } else {
      if (forcePush.length > 0 || branchDeletion.length > 0) return fail("base_history_unverified");
      if (!m.ignoreCreation && branchCreation.some((e) => notBefore(e.timestamp))) return fail("base_history_unverified");
    }
  }
  const considered = m.newestRunOnly
    ? [applicable.reduce((a, b) => (b.runNumber > a.runNumber ? b : a))]
    : applicable;
  const states: string[] = [];
  for (const r of considered) {
    if (r.status === "completed") {
      if (r.conclusion === null) return fail("malformed");
      if (r.conclusion === "success") states.push("SUCCEEDED");
      else if ((FAILED_CONCLUSIONS as readonly string[]).includes(r.conclusion)) states.push("FAILED");
      else return fail("unrecognized_ci_conclusion");
    } else if ((PENDING_STATUSES as readonly string[]).includes(r.status)) states.push("PENDING");
    else return fail("unrecognized_ci_status");
  }
  const value = (outcome: Outcome): Result => ({ ok: true, outcome, runs: ids(applicable) });
  if (states.includes("FAILED")) return value("FAILED");
  if (states.includes("PENDING")) return value("PENDING");
  const required = modelRequiredJobs(w.classification);
  if (considered.some((r) => !Array.isArray(w.jobs[r.id]))) return fail("ci_candidate_listing_too_large");
  let incomplete = false;
  for (const r of considered) {
    const listing = w.jobs[r.id];
    if (!Array.isArray(listing)) continue;
    for (const name of required) {
      const named = listing.filter((j) => j.name === name);
      const good = (j: { status: string; conclusion: string | null }) =>
        j.status === "completed" && (j.conclusion === "success" || (m.skippedIsSuccess && j.conclusion === "skipped"));
      if (named.length === 0 || !named.every(good)) incomplete = true;
    }
  }
  return value(incomplete ? "INCOMPLETE" : "SUCCEEDED");
}

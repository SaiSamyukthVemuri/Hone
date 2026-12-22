import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { UNKNOWN } from "./evidence.mjs";
import { collectFacts, DEFAULT_REPO, ghFetcher } from "./github-facts.mjs";
import { buildReadiness, parseEvidence } from "./readiness.mjs";

export const DEFAULT_EVIDENCE_DIR = path.join(homedir(), ".hone", "release-evidence");

const EVIDENCE_FILE = /^([1-9]\d*)\.json$/;

export const isFolder = (dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;

export function recordedPullRequests(dir) {
  try {
    return readdirSync(dir).map((name) => Number(EVIDENCE_FILE.exec(name)?.[1] ?? 0)).filter(Boolean).sort((a, b) => a - b);
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
}

function readEvidence(dir, pr) {
  try {
    return parseEvidence(readFileSync(path.join(dir, pr + ".json"), "utf8"), pr);
  } catch (e) {
    if (e.code === "ENOENT") return parseEvidence(JSON.stringify({ pr }), pr);
    return { ok: false, problem: "it could not be read (" + (e.code ?? "unknown error") + ")" };
  }
}

function readFileAt(fetch, file, ref) {
  const r = fetch("repos/{repo}/contents/" + file + "?ref=" + encodeURIComponent(ref));
  if (!r.ok) return /HTTP 404/.test(r.reason) ? null : UNKNOWN;
  if (r.data?.encoding !== "base64" || !r.data.content) return UNKNOWN;
  return Buffer.from(r.data.content, "base64").toString("utf8");
}

function readReceipt(fetch, pr, head) {
  const text = readFileAt(fetch, "docs/production/pending-releases/" + pr + ".json", head);
  if (text === null || text === UNKNOWN) return text;
  try {
    const receipt = JSON.parse(text);
    return typeof receipt === "object" && receipt !== null ? receipt : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

function readChangedFiles(fetch, pr) {
  const r = fetch("repos/{repo}/pulls/" + pr + "/files", { paginate: true });
  if (!r.ok || !Array.isArray(r.data)) return UNKNOWN;
  return r.data.flat();
}

function readWorkflowRuns(fetch, head) {
  const r = fetch("repos/{repo}/actions/runs?head_sha=" + head, { paginate: true });
  if (!r.ok || !Array.isArray(r.data)) return UNKNOWN;
  const runs = r.data.flatMap((page) => page.workflow_runs ?? []);
  if (runs.length !== r.data[0]?.total_count || runs.some((w) => !w.run_started_at)) return UNKNOWN;
  return runs.map((w) => ({
    id: w.id,
    suiteId: w.check_suite_id,
    workflow: JSON.stringify([w.workflow_id, w.event, w.head_branch]),
    startedAt: w.run_started_at,
  }));
}

function readRequiredChecks(fetch, branch) {
  const r = fetch("repos/{repo}/rules/branches/" + encodeURIComponent(branch));
  if (!r.ok || !Array.isArray(r.data)) return UNKNOWN;
  const names = r.data
    .filter((rule) => rule.type === "required_status_checks")
    .flatMap((rule) => rule.parameters.required_status_checks.map((c) => c.context));
  return names.length ? [...new Set(names)] : UNKNOWN;
}

function readRecords(fetch, head, base) {
  const file = "docs/production/migration-state.json";
  const folder = "supabase/migrations";
  const tree = fetch("repos/{repo}/git/trees/" + encodeURIComponent(base + ":" + folder));
  if (!tree.ok || tree.data?.truncated !== false || !Array.isArray(tree.data.tree)) return UNKNOWN;
  const at = { head: readFileAt(fetch, file, head), base: readFileAt(fetch, file, base), onBase: tree.data.tree.map((f) => folder + "/" + f.path) };
  return typeof at.head === "string" && typeof at.base === "string" && at.head !== UNKNOWN && at.base !== UNKNOWN ? at : UNKNOWN;
}

export function readReadiness({ pr, repo = DEFAULT_REPO, fetcher = ghFetcher({ repo }), evidenceDir = DEFAULT_EVIDENCE_DIR }) {
  const facts = collectFacts({ pr, fetcher, repo });
  if (facts.head === UNKNOWN) return { pr, repo, error: "GitHub could not be read: " + (facts.unavailable[0]?.reason ?? "it named no commit") };

  const baseRef = facts.pullRequest.baseRef;
  const workflowRuns = readWorkflowRuns(fetcher, facts.head);
  const required = readRequiredChecks(fetcher, baseRef);
  const receipt = readReceipt(fetcher, pr, facts.head);
  const listed = readChangedFiles(fetcher, pr);
  const paths = listed === UNKNOWN ? [] : listed.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const needsRecords = paths.some((p) => p.startsWith("supabase/migrations/"));
  const records = needsRecords ? readRecords(fetcher, facts.head, baseRef) : UNKNOWN;
  const last = fetcher("repos/{repo}/pulls/" + pr);
  if (!last.ok) return { pr, repo, error: "GitHub could not be read: " + last.reason };
  if (last.data.head.sha !== facts.head) return { pr, repo, error: "A new commit arrived while this was being read. Run it again." };
  const files = listed !== UNKNOWN && listed.length === last.data.changed_files ? paths : UNKNOWN;

  const evidence = readEvidence(evidenceDir, pr);
  const unread = [files, required, receipt, needsRecords ? records : null].includes(UNKNOWN);
  const report = buildReadiness({
    facts,
    workflowRuns,
    required,
    change: { files, entries: listed, receipt, records },
    evidence,
    pull: {
      title: last.data.title,
      state: last.data.state,
      merged: Boolean(last.data.merged_at),
      draft: Boolean(last.data.draft),
      mergeable: last.data.mergeable,
      baseRef,
    },
  });
  return { ...report, complete: report.checksMatched && !unread && evidence.ok && facts.unavailable.length === 0 };
}

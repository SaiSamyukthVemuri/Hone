import { collectFacts, DEFAULT_REPO, ghFetcher } from "../github-facts.mjs";
import { summarize } from "../review-provenance.mjs";
import { buildPlan } from "../../ci-plan.mjs";
import { overlaps, scope } from "./registry.mjs";

const sha = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const plain = value => typeof value === "string" && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value);

function validate(pulls) {
  if (!Array.isArray(pulls) || pulls.length < 1 || pulls.length > 50 ||
      new Set(pulls.map(p => p.number)).size !== pulls.length) throw new Error("Supply 1–50 distinct open pull requests.");
  return pulls.map(({ number, head, base, headRef, baseRef, draft, title, files }) => {
    if (!Number.isSafeInteger(number) || number < 1 || !sha(head) || !sha(base) ||
        ![headRef, baseRef, title].every(plain) || typeof draft !== "boolean") {
      throw new Error("Invalid PR snapshot. Include the number, title, draft flag, full base and head SHAs and branch names.");
    }
    return { number, head, base, headRef, baseRef, draft, title, files: scope(files) };
  });
}

function read(fetch, path, paginate = false) {
  const response = fetch("repos/{repo}/" + path, { paginate });
  if (!response.ok) throw new Error("GitHub could not read " + path + ". Check gh access or supply an offline snapshot.");
  return response.data;
}

function metadata(fetch, number) {
  const p = read(fetch, "pulls/" + number);
  if (p?.number !== number || p.state !== "open" || p.head?.repo?.full_name !== DEFAULT_REPO ||
      p.base?.repo?.full_name !== DEFAULT_REPO) throw new Error("Expected an open Hone PR #" + number);
  return { number, head: p.head.sha, base: p.base.sha, baseRef: p.base.ref, headRef: p.head.ref,
    draft: p.draft, title: p.title, count: p.changed_files };
}

function applyEvidence(p, runs) {
  const latest = runs.filter(run => run?.event === "pull_request_target" &&
    run.path === ".github/workflows/production-apply-evidence.yml" && run.repository?.full_name === DEFAULT_REPO &&
    Number.isSafeInteger(run.id) && Number.isSafeInteger(run.run_number) &&
    Array.isArray(run.pull_requests) && run.pull_requests.some(pr => pr?.number === p.number &&
      pr.head?.sha === p.head && pr.head.ref === p.headRef && pr.base?.ref === p.baseRef && pr.base.sha === p.base))
    .sort((a, b) => b.run_number - a.run_number)[0];
  if (!latest) return { state: "unknown" };
  return { run: latest.id, state: latest.status === "completed" ? latest.conclusion ?? "unknown" : "pending" };
}

function evidenceFor(p, fetch, apply) {
  const facts = collectFacts({ pr: p.number, fetcher: fetch });
  if (facts.head !== p.head || facts.pullRequest.baseSha !== p.base ||
      facts.pullRequest.state !== "open" || facts.pullRequest.isDraft !== p.draft) {
    throw new Error("Could not confirm the same revision for #" + p.number);
  }
  const { ci, review, findings, unavailable } = summarize(facts);
  const plan = buildPlan(p.files);
  const required = plan.lanes.filter(l => l.run).map(l => l.lane);
  if (!plan.classification.docs_only) required.push("records pre-flight (ledger + receipt)");
  if (!required.includes("browser e2e (local stack)")) required.push("browser e2e (local stack)");
  const checks = Array.isArray(facts.checkRuns.value) ? facts.checkRuns.value : [];
  const missing = required.filter(name => !checks.some(c => c.headSha === p.head && c.name === name &&
    c.status === "completed" && c.conclusion === "success"));
  if (apply.state === "unknown") missing.push("production apply evidence");
  else if (apply.state === "pending") ci.pending.push("production apply evidence");
  else if (apply.state !== "success") ci.failing.push("production apply evidence");
  const incomplete = missing.length || unavailable.length || checks.some(c => c.headSha !== p.head);
  let status = ci.status;
  if (ci.failing.length) status = "RED";
  else if (ci.pending.length) status = "PENDING";
  else if (incomplete) status = "UNKNOWN";
  return {
    ci: status, apply,
    review: review.status, fresh: findings.fresh, carried: findings.carried,
    unavailable: unavailable.map(u => u.surface), missing, failed: ci.failing, pending: ci.pending,
  };
}

function comparePins(pulls, report) {
  if (!report) return [];
  const pins = report.inputs;
  if (!Array.isArray(pins) || pins.length !== pulls.length ||
      !pulls.every(p => pins.some(i => i.number === p.number && i.base === p.base && i.head === p.head &&
        (i.baseRef === undefined && i.headRef === undefined || i.baseRef === p.baseRef && i.headRef === p.headRef)))) {
    throw new Error("Overlap report is stale or covers a different set of PRs.");
  }
  const pairs = new Set();
  const numbers = new Set(pulls.map(p => p.number));
  const result = report.pairs.map(row => {
    const [a, b] = row.pair;
    const key = Math.min(a, b) + ":" + Math.max(a, b);
    if (a === b || !numbers.has(a) || !numbers.has(b) || pairs.has(key) ||
        !["clean", "conflict"].includes(row.merge) || ![a, b, null, "same head"].includes(row.included)) {
      throw new Error("Invalid overlap comparison.");
    }
    pairs.add(key);
    return { pair: [a, b], merge: row.merge, included: row.included,
      shared: row.identical.length + row.sameResult.length + row.different.length };
  });
  if (pairs.size !== pulls.length * (pulls.length - 1) / 2) throw new Error("Incomplete overlap report.");
  return result;
}

function dispositions(pulls, plan) {
  const byNumber = new Map(pulls.map(p => [p.number, p]));
  const decisions = new Map();
  for (const entry of plan) {
    const { number, head, hold, supersededBy, after = [] } = entry;
    if (!byNumber.has(number) || head !== byNumber.get(number).head || decisions.has(number) ||
        (hold !== undefined && !plain(hold)) || !Array.isArray(after) ||
        Object.keys(entry).some(k => !["number", "head", "hold", "supersededBy", "after"].includes(k))) {
      throw new Error("Invalid, duplicate or stale OPS instruction.");
    }
    for (const other of [...after, ...(supersededBy === undefined ? [] : [supersededBy])]) {
      if (!byNumber.has(other?.number) || other.number === number || byNumber.get(other.number).head !== other.head) {
        throw new Error("Missing or stale linked PR.");
      }
    }
    decisions.set(number, { hold, supersededBy: supersededBy?.number, after: after.map(a => a.number) });
  }
  return decisions;
}

function category(p) {
  if (p.supersededBy) return "SUPERSEDED";
  if (p.hold || p.conflicts.length) return "HOLD";
  if (p.draft) return "DRAFT";
  if (p.evidence.ci === "RED" || p.evidence.fresh > 0) return "ACTION";
  if (p.after.length || p.baseRef !== "main") return "DEPENDENT";
  if (p.evidence.ci === "PENDING") return "RUNNING";
  if (p.evidence.ci !== "GREEN" || p.evidence.unavailable.length || p.evidence.review === "UNKNOWN") return "UNKNOWN";
  if (p.evidence.review !== "COMPLETE_CLEAN" || p.evidence.carried !== 0) return "REVIEW";
  return "OPS_REVIEW";
}

function assemble(pulls, evidence, { agents = [], overlap, plan = [] }) {
  const comparisons = comparePins(pulls, overlap);
  const decisions = dispositions(pulls, plan);
  const rows = pulls.map(p => {
    const choice = decisions.get(p.number);
    const related = comparisons.filter(c => c.pair.includes(p.number));
    const other = c => c.pair.find(n => n !== p.number);
    const parents = pulls.filter(q => q.number !== p.number && q.headRef === p.baseRef).map(q => q.number);
    const row = {
      ...p, evidence: evidence.get(p.number) ?? { ci: "UNKNOWN", review: "UNKNOWN", unavailable: ["offline"] },
      hold: choice?.hold, supersededBy: choice?.supersededBy,
      after: [...new Set([...parents, ...(choice?.after ?? [])])],
      conflicts: related.filter(c => c.merge === "conflict").map(other),
      shared: related.filter(c => c.shared > 0).map(c => ({ with: other(c), paths: c.shared })),
      assignments: agents.filter(a => a.branch === p.headRef || overlaps(a.paths, p.files).length)
        .map(a => ({ agent: a.agent, state: a.state, task: a.task })),
    };
    return { ...row, status: category(row) };
  });
  const ordered = [];
  const remaining = new Set(rows.map(p => p.number));
  while (remaining.size) {
    const group = rows.filter(p => remaining.has(p.number) &&
      ![...p.after, p.supersededBy].some(n => remaining.has(n)));
    if (!group.length) throw new Error("Circular OPS dependencies.");
    for (const p of group) {
      ordered.push(p);
      remaining.delete(p.number);
    }
  }
  return { repo: DEFAULT_REPO, source: evidence.size ? "github" : "offline", generated: new Date().toISOString(),
    overlapChecked: Boolean(overlap), advisory: "For OPS review only. Confirm current checks, outstanding findings, holds and acceptance before release.",
    rows: ordered };
}

export function offlineQueue(snapshot, options = {}) {
  return assemble(validate(snapshot), new Map(), options);
}

export function liveQueue(ids, options = {}, fetch = ghFetcher()) {
  if (!ids.length || ids.length > 50 || new Set(ids).size !== ids.length ||
      ids.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error("Supply 1–50 distinct PR numbers.");
  const evidence = new Map();
  const pins = ids.map(n => metadata(fetch, n));
  const pulls = validate(pins.map(p => {
    const changes = read(fetch, "pulls/" + p.number + "/files?per_page=100", true).flat();
    if (changes.length !== p.count || new Set(changes.map(c => c.filename)).size !== p.count) {
      throw new Error("Incomplete changed-file list for #" + p.number);
    }
    return { ...p, files: changes.flatMap(c => c.previous_filename ? [c.previous_filename, c.filename] : [c.filename]) };
  }));
  const workflow = fetch("repos/{repo}/actions/workflows/production-apply-evidence.yml/runs?event=pull_request_target&per_page=100");
  const runs = workflow.ok && Array.isArray(workflow.data?.workflow_runs) ? workflow.data.workflow_runs : [];
  for (const p of pulls) evidence.set(p.number, evidenceFor(p, fetch, applyEvidence(p, runs)));
  for (const pin of pins) {
    if (JSON.stringify(pin) !== JSON.stringify(metadata(fetch, pin.number))) {
      throw new Error("PR #" + pin.number + " moved. Refresh and retry.");
    }
  }
  return assemble(pulls, evidence, options);
}

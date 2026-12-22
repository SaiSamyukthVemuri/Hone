import { hostedVersionsFrom } from "../deploy-before-apply.mjs";
import { UNKNOWN } from "./evidence.mjs";
import { ciAtHead, reviewCompletionAtHead } from "./review-provenance.mjs";

export const STATES = Object.freeze({
  done: { word: "Done", open: false },
  not_needed: { word: "Not needed", open: false },
  after_merge: { word: "After merge", open: false },
  waiting: { word: "Waiting", open: true },
  missing: { word: "Not recorded", open: true },
  stale: { word: "Out of date", open: true },
  failed: { word: "Not passed", open: true },
  unknown: { word: "Not known", open: true },
});

export const RECORDED = Object.freeze({
  other_reviews: "Other reviews",
  staging: "Staging",
  rollback: "Rollback",
  owner_acceptance: "Owner acceptance",
  authorization: "Production authorization",
});

const RESULTS = { passed: "done", not_passed: "failed", not_needed: "not_needed" };
const APPLY_CHECK = "production apply evidence";
const BROWSER_CHECK = "browser e2e (local stack)";
export const BROWSER_LANES = /^(?:browser shard|payment browser e2e|google browser e2e|mobile completion e2e|storage photos|webkit time inputs)\b/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const WHEN = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z)?$/;
const MIGRATION = /^supabase\/migrations\/(\d{4})_[^/]+\.sql$/;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim() !== "";
const short = (sha) => sha.slice(0, 10);

function problemIn(what, value, fields) {
  if (!isObject(value)) return what + " must be an object";
  const extra = Object.keys(value).find((k) => !(k in fields));
  if (extra) return what + " has an unknown field: " + extra;
  const bad = Object.keys(fields).find((k) => !fields[k](value[k]));
  return bad ? what + "." + bad + " is missing or not valid" : null;
}

const isSha = (v) => typeof v === "string" && FULL_SHA.test(v);
const isWhen = (v) => typeof v === "string" && WHEN.test(v) && !Number.isNaN(Date.parse(v));
const ENTRY = { commit: isSha, result: (v) => Object.hasOwn(RESULTS, v), by: isText, at: isWhen, note: (v) => v === undefined || isText(v) };
const TEXT_AT_COMMIT = { commit: isSha, text: isText };

export function parseEvidence(text, pr) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return { ok: false, problem: "it is not valid JSON" };
  }
  const problem =
    problemIn("the file", file, {
      pr: (v) => v === pr,
      engineer: (v) => v === undefined || isText(v),
      next_decision: () => true,
      blockers: (v) => v === undefined || Array.isArray(v),
      evidence: (v) => v === undefined || isObject(v),
    }) ??
    (file.next_decision === undefined ? null : problemIn("next_decision", file.next_decision, TEXT_AT_COMMIT)) ??
    (file.blockers ?? []).map((b, i) => problemIn("blockers[" + i + "]", b, TEXT_AT_COMMIT)).find(Boolean) ??
    Object.entries(file.evidence ?? {})
      .map(([kind, entry]) => {
        if (!Object.hasOwn(RECORDED, kind)) return "evidence has an unknown field: " + kind;
        if (entry?.result === "not_needed" && !isText(entry.note)) return "evidence." + kind + " says not_needed, so note must say why";
        return problemIn("evidence." + kind, entry, ENTRY);
      })
      .find(Boolean) ??
    null;
  if (problem) return { ok: false, problem };
  return { ok: true, engineer: file.engineer ?? null, nextDecision: file.next_decision ?? null, blockers: file.blockers ?? [], entries: file.evidence ?? {} };
}

export function newestRunPerName(runs) {
  const byName = new Map();
  for (const run of runs) byName.set(run.name, [...(byName.get(run.name) ?? []), run]);
  const replaced = [];
  const kept = [...byName.values()].flatMap((same) => {
    if (same.length === 1 || same.some((r) => !r.startedAt)) return same;
    const newest = same.reduce((a, b) => (Date.parse(b.startedAt) > Date.parse(a.startedAt) ? b : a)).startedAt;
    const last = same.filter((r) => r.startedAt === newest);
    if (same.some((r) => r.startedAt !== newest && !["success", "skipped", "neutral"].includes(r.conclusion))) replaced.push(last[0].name);
    return last;
  });
  return { kept, replaced };
}

export function currentRuns(runs, workflowRuns) {
  if (workflowRuns === UNKNOWN) return { kept: UNKNOWN, replaced: [] };
  const bySuite = new Map(workflowRuns.map((w) => [w.suiteId, w]));
  const newest = new Map();
  for (const w of workflowRuns) {
    const last = newest.get(w.workflow);
    if (!last || w.startedAt > last.startedAt || (w.startedAt === last.startedAt && w.id > last.id)) newest.set(w.workflow, w);
  }
  const jobs = runs.filter((r) => r.app === "github-actions");
  if (jobs.some((r) => !bySuite.has(r.suiteId))) return { kept: UNKNOWN, replaced: [] };
  const isCurrent = (r) => newest.get(bySuite.get(r.suiteId).workflow) === bySuite.get(r.suiteId);
  const current = jobs.filter(isCurrent);
  const failedBefore = new Set(jobs.filter((r) => !isCurrent(r) && ["failure", "timed_out"].includes(r.conclusion)).map((r) => r.name));
  const others = newestRunPerName(runs.filter((r) => r.app !== "github-actions"));
  return {
    kept: [...current, ...others.kept],
    replaced: [...current.filter((r) => r.conclusion === "success" && failedBefore.has(r.name)).map((r) => r.name), ...others.replaced],
  };
}

function pullRequestRow(pull) {
  const at = (state, detail) => ({ id: "pull_request", label: "Pull request", source: "GitHub", state, detail });
  if (pull.merged) return at("done", "Already merged.");
  if (pull.state !== "open") return at("failed", "Closed without a merge.");
  if (pull.draft) return at("waiting", "Still a draft. The heavy checks do not run on a draft.");
  if (pull.mergeable === false) return at("failed", "It conflicts with " + pull.baseRef + ". Checks may not start until that is fixed.");
  if (pull.mergeable !== true) return at("unknown", "GitHub has not said yet whether it merges cleanly. Run this again.");
  return at("done", "Ready for review, no conflicts with " + pull.baseRef + ".");
}

function ciRow(facts, required, replaced) {
  const ci = ciAtHead(facts);
  const at = (state, detail) => ({ id: "ci", label: "Checks", source: "GitHub", state, detail });
  if (ci.status === "RED") return at("failed", "Failed: " + [...new Set(ci.failing)].join(", ") + ".");
  if (ci.status === UNKNOWN) return at("unknown", "Could not tell: " + ci.reason + ".");
  if (required === UNKNOWN) return at("unknown", "Could not read which checks are required.");
  const runs = facts.checkRuns.value;
  const absent = required.filter((name) => !runs.some((r) => r.name === name));
  if (absent.length) return at("waiting", "Not started: " + absent.join(", ") + ".");
  if (ci.status === "PENDING") return at("waiting", "Still running: " + ci.pending.join(", ") + ".");
  const skipped = required.filter((name) => runs.some((r) => r.name === name && r.conclusion === "skipped"));
  return at(
    "done",
    "All " + required.length + " required checks have finished and none failed." +
      (skipped.length ? " Skipped as not needed for this change: " + skipped.join(", ") + "." : "") +
      (replaced.length ? " Failed at first, then passed when run again: " + replaced.join(", ") + "." : ""),
  );
}

function browserRow(facts) {
  const at = (state, detail) => ({ id: "browser", label: "Browser checks", source: "GitHub", state, detail });
  const env = facts.checkRuns;
  if (ciAtHead(facts).status === UNKNOWN) return at("unknown", "Could not tell: " + env.reason + ".");
  const lanes = env.value.filter((r) => BROWSER_LANES.test(r.name));
  const main = env.value.find((r) => r.name === BROWSER_CHECK);
  const runs = env.value.filter((r) => r.name === BROWSER_CHECK || BROWSER_LANES.test(r.name));
  const failed = runs.filter((r) => r.status === "completed" && !["success", "skipped", "neutral"].includes(r.conclusion));
  if (failed.length) return at("failed", "Failed: " + failed.map((r) => r.name).join(", ") + ".");
  const running = runs.filter((r) => r.status !== "completed");
  if (running.length) return at("waiting", "Still running: " + running.map((r) => r.name).join(", ") + ".");
  if (!main) return at("waiting", "Not started: " + BROWSER_CHECK + ".");
  if (main.conclusion !== "success") return at("unknown", BROWSER_CHECK + " was skipped, so it proves nothing.");
  const passed = lanes.filter((r) => r.conclusion === "success").map((r) => r.name);
  if (passed.length) return at("done", "Passed: " + passed.join(", ") + ".");
  if (lanes.some((r) => r.name.startsWith("browser shard"))) return at("not_needed", "No browser test ran. The checks judged none was needed for this change.");
  return at("unknown", BROWSER_CHECK + " passed, but no browser test is listed, so it proves nothing.");
}

function reviewRows(facts) {
  const review = reviewCompletionAtHead(facts);
  const at = (state, detail) => ({ id: "review", label: "Codex review", source: "GitHub", state, detail });
  const count = review.freshFindings === UNKNOWN ? 0 : review.freshFindings.length;
  const outcome = {
    COMPLETE_CLEAN: () => at("done", "Reviewed at this commit with no findings."),
    REQUESTED_UNANSWERED: () => at("waiting", review.running ? "Codex is reviewing this commit now." : "Asked for, no answer for this commit yet."),
    NONE: () =>
      review.staleEvidence.length
        ? at("stale", "The last review was for another commit.")
        : at("missing", "No review yet."),
  }[review.status];
  const row = count
    ? at("failed", count + (count === 1 ? " finding" : " findings") + " at this commit.")
    : (outcome?.() ?? at("unknown", "Could not tell: " + review.reason + "."));
  const carried = review.carriedFindings?.length ?? null;
  const earlier = { id: "earlier_findings", label: "Earlier findings", source: "GitHub" };
  if (carried === null) return [row, { ...earlier, state: "unknown", detail: "Could not read the review comments." }];
  if (carried === 0) return [row, { ...earlier, state: "not_needed", detail: "None from earlier commits." }];
  return [
    row,
    { ...earlier, state: "unknown", detail: carried + (carried === 1 ? " finding" : " findings") + " from earlier commits. This view cannot see whether each thread is settled, so check them on GitHub." },
  ];
}

function appliedAndChanged(entries, onBase, hosted) {
  const applied = (p) => MIGRATION.test(p) && hosted(MIGRATION.exec(p)[1]);
  const numberTaken = (p) => onBase.some((b) => b !== p && MIGRATION.exec(b)?.[1] === MIGRATION.exec(p)[1]);
  const broken = entries.flatMap((f) => {
    const isNew = ["added", "copied", "renamed"].includes(f.status);
    const before = f.status === "renamed" ? f.previous_filename : isNew ? null : f.filename;
    return [before, isNew && applied(f.filename) && numberTaken(f.filename) ? f.filename : null].filter((p) => p && applied(p));
  });
  return [...new Set(broken.map((p) => MIGRATION.exec(p)[1]))].sort();
}

function changeRows({ files, entries, receipt, records }, facts) {
  const receiptRow = (state, detail) => ({ id: "receipt", label: "Release receipt", source: "Pull request files", state, detail });
  const migrationRow = (state, detail) => ({ id: "migrations", label: "Migrations", source: "Receipt and production record", state, detail });
  if (files === UNKNOWN) {
    const why = "Could not read the full list of changed files.";
    return [receiptRow("unknown", why), migrationRow("unknown", why)];
  }
  const paths = files.filter((p) => MIGRATION.test(p)).sort();
  const versions = [...new Set(paths.map((p) => MIGRATION.exec(p)[1]))];
  const list = versions.join(", ");

  let first;
  if (receipt === null) {
    first = files.every((p) => p.startsWith("docs/production/"))
      ? receiptRow("not_needed", "Only production records change.")
      : receiptRow("missing", "This pull request has no receipt.");
  } else if (receipt === UNKNOWN) {
    first = receiptRow("unknown", "The receipt could not be read.");
  } else if (receipt.pr !== facts.pr) {
    first = receiptRow("failed", "The receipt names another pull request.");
  } else if (!Array.isArray(receipt.migrations) || JSON.stringify([...receipt.migrations].sort()) !== JSON.stringify(paths)) {
    first = receiptRow("failed", "The receipt does not list the same migrations as the change.");
  } else {
    first = receiptRow("done", "Matches this pull request.");
  }

  if (!versions.length) return [first, migrationRow("not_needed", "No migration in this change.")];
  if (records === UNKNOWN) return [first, migrationRow("unknown", list + ": the production record could not be read.")];
  const hosted = hostedVersionsFrom(records.head, records.base);
  const broken = appliedAndChanged(entries, records.onBase, hosted);
  if (broken.length) return [first, migrationRow("failed", broken.join(", ") + (broken.length === 1 ? " is" : " are") + " already applied and must not change. Write a new migration.")];
  if (paths.every((p) => hosted(MIGRATION.exec(p)[1]) && records.onBase.includes(p))) return [first, migrationRow("done", list + ": already in production, says the production record.")];
  if (first.state !== "done") return [first, migrationRow("unknown", list + ": the receipt does not say whether to apply first.")];
  if (receipt.deploy_before_apply === "requires_apply_first") {
    const gate = facts.checkRuns.value === UNKNOWN ? [] : facts.checkRuns.value.filter((r) => r.name === APPLY_CHECK && r.headSha === facts.head);
    const applied = gate.length > 0 && gate.every((r) => r.conclusion === "success");
    return [
      first,
      applied
        ? migrationRow("done", list + ": applied. The signed proof passed at this commit.")
        : migrationRow("waiting", list + ": apply before the merge, with the owner's approval."),
    ];
  }
  if (["safe", "deploy_first_compatible"].includes(receipt.deploy_before_apply)) {
    return [first, migrationRow("after_merge", list + ": the app works before it is applied. Applying it needs its own approval.")];
  }
  return [first, migrationRow("unknown", list + ": the receipt does not say whether to apply first.")];
}

function recordedRow(kind, evidence, head, change) {
  const at = (state, detail) => ({ id: kind, label: RECORDED[kind], source: "Recorded by hand", state, detail });
  if (!evidence.ok) return at("unknown", "The evidence file cannot be used: " + evidence.problem + ".");
  const touchesMigration = change.files !== UNKNOWN && change.files.some((p) => MIGRATION.test(p));
  const entry = Object.hasOwn(evidence.entries, kind) ? evidence.entries[kind] : null;
  if (!entry) {
    if (kind === "authorization" && touchesMigration) return at("missing", "It has a migration, so the owner must approve it.");
    return at("missing", "Nothing recorded for this commit.");
  }
  const said = entry.by + ", " + entry.at + (entry.note ? ": " + entry.note : "");
  if (entry.commit !== head) return at("stale", "Recorded for " + short(entry.commit) + ", not this commit. " + said);
  if (kind === "authorization" && entry.result === "not_needed" && change.files === UNKNOWN) {
    return at("unknown", "Recorded as not needed, but the changed files could not be read. " + said);
  }
  if (kind === "authorization" && entry.result === "not_needed" && touchesMigration) {
    return at("failed", "Recorded as not needed, but it has a migration, so the owner must approve it. " + said);
  }
  return at(RESULTS[entry.result], said);
}

export function buildReadiness({ facts, workflowRuns, pull, required, change, evidence }) {
  const head = facts.head;
  const collected = facts.checkRuns.value;
  const { kept, replaced } = collected === UNKNOWN ? { kept: UNKNOWN, replaced: [] } : currentRuns(collected, workflowRuns);
  const reason = collected !== UNKNOWN && kept === UNKNOWN ? "could not match every check to its workflow run" : facts.checkRuns.reason;
  const latest = { ...facts, checkRuns: { ...facts.checkRuns, value: kept, reason } };
  const rows = [
    pullRequestRow(pull),
    ciRow(latest, required, replaced),
    browserRow(latest),
    ...reviewRows(facts),
    ...changeRows(change, latest),
    ...Object.keys(RECORDED).map((kind) => recordedRow(kind, evidence, head, change)),
  ];
  const openRows = rows.filter((r) => STATES[r.state].open);
  const recorded = evidence.ok ? evidence : { engineer: null, nextDecision: null, blockers: [] };
  const mark = (entry) => ({ text: entry.text, stale: entry.commit !== head, commit: entry.commit });
  const blockers = recorded.blockers.map(mark);
  return {
    pr: facts.pr,
    repo: facts.repo,
    title: pull.title,
    head,
    engineer: recorded.engineer,
    rows,
    blockers,
    checksMatched: kept !== UNKNOWN,
    openCount: openRows.length + blockers.length,
    nextDecision: recorded.nextDecision ? mark(recorded.nextDecision) : null,
    firstOpen: blockers[0]?.text ?? (openRows[0] ? openRows[0].label + ": " + openRows[0].detail : null),
  };
}

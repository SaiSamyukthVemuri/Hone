#!/usr/bin/env node

// Security: git and files only; no network, no credential. The workflow reads GitHub separately.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergeChanges } from "./deployed.mjs";

// Constraint: DUE_* stay below the guard's A7 bounds; MAX_* restate them and a test pins both.
export const DUE_COVERED_MERGES = 6;
export const DUE_LAG_SECONDS = 48 * 60 * 60;
export const MAX_COVERED_MERGES = 8;
export const MAX_COVERED_LAG_SECONDS = 72 * 60 * 60;

export const REFRESH_BRANCH = "automation/production-record-refresh";
export const PRODUCTION_BRANCH = "main";
export const CURRENT_STATE = "docs/production/current-state.md";
export const CHANGELOG = "docs/production/release-changelog.md";
export const CAPABILITY_REGISTER = "docs/production/capability-register.md";
export const PENDING_DIR = "docs/production/pending-releases";
const RECORD_ONLY = /^docs\/production\//;
const MERGE_SUBJECT = /^Merge pull request #(\d+) from /;
const RECONCILIATION_BASE = "b9e0003f";
const SQUASH_SUBJECT = /^(?!Revert\b).*\(#(\d+)\)\s*$/;
const GITHUB_COMMITTER = "GitHub <noreply@github.com>";
export const PENDING_STATUS_GRACE_SECONDS = 60 * 60;

export class Blocked extends Error {
  constructor(reason) {
    super(reason);
    this.name = "Blocked";
  }
}

export function makeGit(cwd) {
  return (...args) => {
    try {
      return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).replace(/\n$/, "");
    } catch {
      return null;
    }
  };
}

function headerRow(lines, label) {
  const index = lines.findIndex((l) => l.startsWith(`| **${label}** |`));
  return index === -1 ? null : { index, line: lines[index] };
}

export function readRecord(text) {
  const lines = text.split("\n");
  const head = headerRow(lines, "Current Git branch HEAD at this sync");
  const pin = headerRow(lines, "Last runtime-bearing application HEAD at this sync");
  const date = headerRow(lines, "Reconciliation date");
  if (!head || !pin || !date) throw new Blocked("current-state.md is missing one of its header rows");
  const sha = (row) => row.line.match(/\b([0-9a-f]{40})\b/)?.[1] ?? null;
  const pr = (row) => {
    const m = row.line.match(/`[0-9a-f]{40}`\s*\(#(\d+)\)/) ?? row.line.match(/(?:merge|squash merge) of #(\d+)/);
    return m ? Number(m[1]) : null;
  };
  const refresh = date.line.match(/record refresh #(\d+)/);
  const recorded = sha(head);
  const pinned = sha(pin);
  if (!recorded || !pinned) throw new Blocked("current-state.md does not record a full HEAD and runtime pin SHA");
  if (!refresh) throw new Blocked("the Reconciliation date row names no record refresh number");
  return { recorded, recordedPr: pr(head), pinned, pinnedPr: pr(pin), refreshNo: Number(refresh[1]) };
}

export function titleOf(subject) {
  return subject
    .replace(/\s*\(#\d+\)\s*$/, "")
    .replace(/^[a-z][a-z0-9-]*(\([^)]*\))?!?:\s*/i, "")
    .trim();
}

function lateReceipts(g, tip) {
  const names = (g("ls-tree", "--name-only", `${tip}:${PENDING_DIR}`) ?? "").split("\n").filter((n) => n.endsWith(".json"));
  const out = [];
  for (const n of names) {
    const text = g("show", `${tip}:${PENDING_DIR}/${n}`);
    try {
      const r = JSON.parse(text ?? "");
      if (typeof r.merge === "string") out.push({ ...r, file: `${PENDING_DIR}/${n}` });
    } catch {
    }
  }
  return out;
}

export function listBatch(g, recorded, tip) {
  if (recorded === tip) return [];
  if (g("merge-base", "--is-ancestor", recorded, tip) === null) {
    throw new Blocked(`the recorded HEAD ${recorded.slice(0, 9)} is not an ancestor of ${PRODUCTION_BRANCH} ${tip.slice(0, 9)}`);
  }
  const listed = g("rev-list", "--first-parent", "--reverse", `${recorded}..${tip}`);
  if (listed === null) throw new Blocked("the first-parent history cannot be listed");
  const late = lateReceipts(g, tip);
  const batch = [];
  let previous = recorded;
  for (const sha of listed.split("\n").filter(Boolean)) {
    const parents = (g("rev-list", "--parents", "-n", "1", sha) ?? "").split(" ").slice(1);
    const subject = g("log", "-1", "--format=%s", sha) ?? "";
    const committer = g("log", "-1", "--format=%cn <%ce>", sha);
    const time = Number(g("log", "-1", "--format=%ct", sha));
    const at = sha.slice(0, 9);
    if (parents[0] !== previous) throw new Blocked(`${at} does not follow the recorded first-parent chain`);
    previous = sha;
    const isMerge = parents.length === 2;
    const defaultTitle = isMerge && MERGE_SUBJECT.test(subject);
    const byGitHub = committer === GITHUB_COMMITTER;
    const pr = Number(subject.match(defaultTitle || (isMerge && !byGitHub) ? MERGE_SUBJECT : SQUASH_SUBJECT)?.[1]);
    if (!Number.isInteger(pr) || (!isMerge && (parents.length !== 1 || !byGitHub))) {
      throw new Blocked(`${at} is not a GitHub pull-request merge or squash merge; main's own guard is red on it`);
    }
    const diff = g("diff", "--name-only", "--no-renames", parents[0], sha);
    if (diff === null) throw new Blocked(`${at} has no readable first-parent diff`);
    const files = diff.split("\n").filter(Boolean);
    const recordOnly = files.length > 0 && files.every((f) => RECORD_ONLY.test(f));
    const label = defaultTitle ? (g("log", "-1", "--format=%b", sha) ?? "").split("\n").find((line) => line.trim()) ?? subject : subject;
    const entry = { sha, short: at, pr, subject, title: titleOf(label), time, isMerge, recordOnly, files, covered: false, runtime: false, migrations: [], receipt: null };
    if (recordOnly) {
      batch.push(entry);
      continue;
    }
    const named = late.filter((r) => r.merge === sha);
    let receipt = null;
    let file = null;
    if (named.length > 1) throw new Blocked(`${at} (#${pr}) is named by ${named.length} late receipts`);
    if (named.length === 1) {
      receipt = named[0];
      file = named[0].file;
    } else {
      file = `${PENDING_DIR}/${pr}.json`;
      const text = g("show", `${sha}:${file}`);
      if (text === null || g("cat-file", "-e", `${parents[0]}:${file}`) !== null) {
        throw new Blocked(`${at} (#${pr}) has no receipt added by its own merge; main's own guard is red on it`);
      }
      try {
        receipt = JSON.parse(text);
      } catch {
        throw new Blocked(`${at} (#${pr}): ${file} is not valid JSON`);
      }
    }
    if (receipt === null || typeof receipt !== "object" || Array.isArray(receipt)) throw new Blocked(`${at} (#${pr}): ${file} is not a receipt object`);
    if (receipt.pr !== pr) throw new Blocked(`${at} merges #${pr} but its receipt is for #${receipt.pr}`);
    if (receipt.merge !== undefined && receipt.merge !== sha) throw new Blocked(`${at} (#${pr}): ${file} names a different merge`);
    if (typeof receipt.runtime !== "boolean") throw new Blocked(`${at} (#${pr}): ${file} does not say runtime true or false`);
    if (!Array.isArray(receipt.migrations) || !receipt.migrations.every((m) => typeof m === "string")) {
      throw new Blocked(`${at} (#${pr}): ${file} does not list its migrations`);
    }
    const actual = mergeChanges(files);
    if (receipt.runtime !== actual.runtime) {
      throw new Blocked(`${at} (#${pr})'s receipt says runtime:${receipt.runtime}, but its diff is runtime:${actual.runtime}; main's own guard is red on it`);
    }
    const declared = [...receipt.migrations].sort();
    if (JSON.stringify(declared) !== JSON.stringify(actual.migrations)) {
      throw new Blocked(`${at} (#${pr})'s receipt declares migrations ${JSON.stringify(declared)}, but it changes ${JSON.stringify(actual.migrations)}`);
    }
    batch.push({ ...entry, covered: true, runtime: actual.runtime, migrations: actual.migrations, receipt: file });
  }
  return batch.map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "files")));
}

export function decide(batch, now) {
  const covered = batch.filter((c) => c.covered);
  const tipTime = batch.length ? batch[batch.length - 1].time : now;
  const oldest = covered.length ? Math.min(...covered.map((c) => c.time)) : null;
  const lagSeconds = oldest === null ? 0 : Math.max(now, tipTime) - oldest;
  const base = { covered: covered.length, lagSeconds, hardMerges: MAX_COVERED_MERGES, hardLagSeconds: MAX_COVERED_LAG_SECONDS };
  if (covered.length === 0) return { ...base, due: false, reason: "no receipt-covered merge follows the recorded HEAD" };
  if (covered.length >= DUE_COVERED_MERGES) {
    return { ...base, due: true, reason: `${covered.length} receipt-covered merges follow the recorded HEAD (due at ${DUE_COVERED_MERGES}, hard bound ${MAX_COVERED_MERGES})` };
  }
  if (lagSeconds >= DUE_LAG_SECONDS) {
    return { ...base, due: true, reason: `the oldest receipt-covered merge has waited ${Math.floor(lagSeconds / 3600)}h (due at ${DUE_LAG_SECONDS / 3600}h, hard bound ${MAX_COVERED_LAG_SECONDS / 3600}h)` };
  }
  return { ...base, due: false, reason: `${covered.length} covered merge(s), oldest ${Math.floor(lagSeconds / 3600)}h: not due` };
}

function mergeAncestry(g, tip) {
  if (g("merge-base", "--is-ancestor", RECONCILIATION_BASE, tip) === null) {
    throw new Blocked("the canonical reconciliation base is missing or is not an ancestor");
  }
  const log = g("log", "--first-parent", "--merges", "--format=%s", `${RECONCILIATION_BASE}..${tip}`);
  if (!log) throw new Blocked("the canonical first-parent merge ancestry cannot be read");
  const prs = [...log.matchAll(/Merge pull request #(\d{3,4})\b|\(#(\d{3,4})\)\s*$/gm)]
    .map((match) => Number(match[1] ?? match[2]))
    .filter((pr) => pr >= 632);
  if (!prs.length) throw new Blocked("the canonical changelog has no production pull requests in its range");
  return { count: log.split("\n").length, highestPr: Math.max(...prs) };
}

export function plan(g, { now, ref = `refs/remotes/origin/${PRODUCTION_BRANCH}` } = {}) {
  const tip = g("rev-parse", "--verify", "-q", `${ref}^{commit}`);
  if (!tip) throw new Blocked(`${ref} cannot be resolved`);
  const text = g("show", `${tip}:${CURRENT_STATE}`);
  if (text === null) throw new Blocked(`${CURRENT_STATE} is missing at ${tip.slice(0, 9)}`);
  const record = readRecord(text);
  try {
    const batch = listBatch(g, record.recorded, tip);
    const ancestry = batch.some((entry) => entry.isMerge) ? mergeAncestry(g, tip) : null;
    return { tip, record, batch, ancestry, ...decide(batch, now), blocked: null };
  } catch (e) {
    if (!(e instanceof Blocked)) throw e;
    return { tip, record, batch: [], covered: 0, lagSeconds: 0, due: false, reason: e.message, blocked: e.message };
  }
}

export function chooseAction(g, p, facts) {
  if (p.blocked) return { action: "blocked", reason: p.blocked };
  const pr = facts.pr ?? null;
  if (!pr) return p.due ? { action: "create", reason: p.reason } : { action: "none", reason: p.reason };
  const superseded =
    pr.recorded === p.record.recorded || g("merge-base", "--is-ancestor", pr.recorded, p.record.recorded) !== null;
  if (superseded) {
    return p.due
      ? { action: "update", reason: `the open refresh PR records ${pr.recorded.slice(0, 9)}, which main already records; ${p.reason}` }
      : { action: "close", reason: `main already records ${p.record.recorded.slice(0, 9)}, at or past the open refresh PR` };
  }
  if (!pr.mergeClean) return { action: "update", reason: "the open refresh PR no longer merges cleanly into main" };
  if (g("merge-base", "--is-ancestor", pr.recorded, p.tip) === null) {
    return { action: "update", reason: "the open refresh PR records a commit that is not on main" };
  }
  let after;
  try {
    after = decide(listBatch(g, pr.recorded, p.tip), facts.now ?? Math.floor(Date.now() / 1000));
  } catch (e) {
    if (!(e instanceof Blocked)) throw e;
    return { action: "blocked", reason: e.message };
  }
  if (after.due) return { action: "update", reason: `even after the open refresh PR merges, ${after.reason}` };
  return { action: "none", reason: `the open refresh PR #${pr.number} still covers what is due` };
}

export function openPrFacts(g, p, pr) {
  if (!pr || !pr.head) return null;
  const text = g("show", `${pr.head}:${CURRENT_STATE}`);
  let recorded = null;
  try {
    recorded = text === null ? null : readRecord(text).recorded;
  } catch {
    recorded = null;
  }
  return {
    number: pr.number,
    head: pr.head,
    recorded: recorded ?? p.record.recorded,
    mergeClean: g("merge-tree", "--write-tree", p.tip, pr.head) !== null,
  };
}

const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
export function countWord(n) {
  return n < WORDS.length ? WORDS[n] : String(n);
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const cell = (s) => s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

export function joinList(items) {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const migrationNames = (c) => c.migrations.map((m) => path.basename(m).replace(/\.sql$/, ""));

function describeMerge(c) {
  const mig = c.migrations.length ? `; carries migration ${joinList(migrationNames(c).map((m) => `\`${m}\``))}` : "";
  return `#${c.pr} (${c.title}${mig})`;
}

export function statusText(status) {
  if (!status) return "No GitHub Vercel status was found when the record was refreshed.";
  if (status.state === "success") return "GitHub Vercel status success.";
  return `GitHub Vercel status ${status.state} when the record was refreshed; not confirmed deployed.`;
}

export function waitForStatuses(p, statuses, now) {
  if (p.covered >= MAX_COVERED_MERGES - 1 || p.lagSeconds >= MAX_COVERED_LAG_SECONDS - 6 * 3600) return null;
  const young = p.batch.filter((c) => {
    const s = statuses[c.sha];
    return s && s.state === "pending" && now - Date.parse(s.updated_at) / 1000 < PENDING_STATUS_GRACE_SECONDS;
  });
  return young.length ? `Vercel is still deploying ${young.map((c) => `#${c.pr}`).join(", ")}` : null;
}

const isoDate = (t) => new Date(t * 1000).toISOString().slice(0, 10);

export function renderRecord({ currentState, capabilityRegister, changelog, p, statuses, now }) {
  const batch = p.batch;
  if (!batch.length) throw new Blocked("nothing follows the recorded HEAD");
  const tip = batch[batch.length - 1];
  if (tip.sha !== p.tip) throw new Blocked("the batch does not end at the production tip");
  const covered = batch.filter((c) => c.covered);
  const runtime = covered.filter((c) => c.runtime);
  const recordOnly = batch.filter((c) => c.recordOnly);
  const refreshNo = p.record.refreshNo + 1;
  if (p.ancestry) {
    const countClaim = /^- Verified the full merge ancestry back to `b9e0003f` \(\d+ merges\).*$/m;
    const capabilityClaim = /^\*\*\d+\*\* production merges landed between `b9e0003f`.*$/m;
    const rangeClaim = /first-parent merge commit from `b9e0003f` through `[a-f0-9]{7,40}` \(\*\*#632[–-]#?\d{3,4}\*\*/g;
    if (!countClaim.test(currentState) || !capabilityClaim.test(capabilityRegister ?? "") || !changelog.match(rangeClaim)) {
      throw new Blocked("the current canonical ancestry claims do not have a recognized form");
    }
    const { count, highestPr } = p.ancestry;
    currentState = currentState.replace(countClaim,
      `- Verified the full merge ancestry back to \`b9e0003f\` (${count} merges) through \`${tip.short}\`.`);
    capabilityRegister = capabilityRegister.replace(capabilityClaim,
      `**${count}** production merges landed between \`b9e0003f\` and the recorded production branch head \`${tip.short}\`.`);
    changelog = changelog.replace(rangeClaim,
      `first-parent merge commit from \`b9e0003f\` through \`${tip.short}\` (**#632–#${highestPr}**`)
      .replace("Photos #2262 is the highest-numbered merge commit, followed on main by Sessions #2261.",
        "At refresh #135, Photos #2262 was the highest-numbered merge commit, followed on main by Sessions #2261.");
  }
  const lines = currentState.split("\n");

  const date = headerRow(lines, "Reconciliation date");
  const follows = p.record.recordedPr ? `#${p.record.recordedPr}` : `\`${p.record.recorded.slice(0, 9)}\``;
  const ro = recordOnly.length ? ` and record-only ${joinList(recordOnly.map((c) => `#${c.pr}`))}` : "";
  const changed =
    runtime.length === covered.length
      ? covered.length === 1 ? "It changes the application." : `All ${countWord(covered.length)} change the application.`
      : runtime.length === 0 ? "None changes the application." : `${cap(countWord(runtime.length))} change${runtime.length === 1 ? "s" : ""} the application.`;
  lines[date.index] =
    `| **Reconciliation date** | ${isoDate(now)} automated record refresh #${refreshNo}. ` +
    `${cap(countWord(covered.length))} receipt-covered merge${covered.length === 1 ? "" : "s"}${ro} follow${covered.length === 1 && !ro ? "s" : ""} ${follows}. ${changed} |`;

  const head = headerRow(lines, "Current Git branch HEAD at this sync");
  lines[head.index] = `| **Current Git branch HEAD at this sync** | **\`${tip.sha}\` (#${tip.pr}).** |`;

  if (runtime.length) {
    const newPin = runtime[runtime.length - 1];
    const pin = headerRow(lines, "Last runtime-bearing application HEAD at this sync");
    const later = covered.filter((c) => !c.runtime);
    const laterText = later.length ? ` ${joinList(later.map((c) => `#${c.pr}`))} ${later.length === 1 ? "does" : "do"} not change the application.` : "";
    lines[pin.index] =
      `| **Last runtime-bearing application HEAD at this sync** | **\`${newPin.sha}\` (#${newPin.pr}).** ` +
      `Automated record refresh #${refreshNo} records ${joinList(runtime.map(describeMerge))}.${laterText} ` +
      "Migration apply state is recorded only in the migration ledger. |";

    const old = p.record.pinned;
    const atClaims = lines
      .map((l, i) => ({ l, i, m: [...l.matchAll(/\bAt\s+`([0-9a-f]{7,40})`/g)].map((x) => x[1]).filter((s) => old.startsWith(s)) }))
      .filter((x) => x.m.length);
    if (!atClaims.length) throw new Blocked("current-state.md has no \"At `<pin>`\" bullet to move");
    for (const { l, i } of atClaims) {
      const m = l.match(/^- At `([0-9a-f]{7,40})`/);
      if (!m || !old.startsWith(m[1])) throw new Blocked(`line ${i + 1} names the runtime pin with "At" in a shape this script does not rewrite`);
      lines[i] = l.replace(/^- At `([0-9a-f]{7,40})`/, "- Through `$1` (the previous runtime pin),");
    }
    const first = atClaims[0].i;
    lines.splice(first, 0, `- At \`${newPin.sha.slice(0, 9)}\` the runtime pin adds ${joinList(runtime.map(describeMerge))} (automated record refresh #${refreshNo}).`);
  }

  const ev = headerRow(lines, "Current Vercel Production deployment evidence");
  const s = statuses[tip.sha];
  const state = s ? `as ${s.state}` : "with no Vercel status";
  lines[ev.index] =
    `| **Current Vercel Production deployment evidence** | When automated record refresh #${refreshNo} ran on ${isoDate(now)}, ` +
    `GitHub reported the Vercel commit status of \`${tip.short}\` (#${tip.pr}) ${state}. ` +
    "The release changelog records each merge's status. A commit status does not establish signed-in acceptance. |";

  const has = new Set([...changelog.matchAll(/^\|\s*\*{0,2}#(\d{3,5})\*{0,2}\s*\|/gm)].map((m) => Number(m[1])));
  const rows = batch
    .filter((c) => !has.has(c.pr))
    .map((c) => {
      const receipt = c.covered ? `\`01-ops/${c.pr}-release-receipt.json\`` : "none";
      return `| **#${c.pr}** | ${receipt} | ${c.isMerge ? "Merge commit" : "Squash-merged"} | ${cell(cap(c.title))} | \`${c.short}\`. ${statusText(statuses[c.sha])} |`;
    });
  const nextChangelog = rows.length ? changelog.replace(/\n*$/, "\n") + rows.join("\n") + "\n" : changelog;

  const deletes = covered.map((c) => c.receipt).filter((f) => f && f.startsWith(`${PENDING_DIR}/`));
  return { currentState: lines.join("\n"), capabilityRegister, changelog: nextChangelog, deletes: [...new Set(deletes)].sort(), refreshNo };
}

export function renderMessages(p, r, decision, statuses) {
  const covered = p.batch.filter((c) => c.covered);
  const first = p.batch[0];
  const last = p.batch[p.batch.length - 1];
  // Constraint: same title as the hand-made refresh PRs, so routine merge automation sees one shape.
  const title = `docs(production): batched record refresh #${first.pr} through #${last.pr}`;
  const list = p.batch
    .map((c) => `- #${c.pr} \`${c.short}\` ${c.recordOnly ? "record-only" : c.runtime ? "runtime" : "not runtime"}${c.migrations.length ? `, migrations ${migrationNames(c).join(", ")}` : ""}: ${c.title}. ${statusText(statuses[c.sha])}`)
    .join("\n");
  const notDeployed = p.batch.filter((c) => !statuses[c.sha] || statuses[c.sha].state !== "success");
  const attention = notDeployed.length
    ? `\n**Needs a look:** GitHub did not report Vercel success for ${joinList(notDeployed.map((c) => `#${c.pr}`))}. The rows say so; check the deployments before merging.\n`
    : "";
  const commit = [
    title,
    "",
    `Automated record refresh ${r.refreshNo}: moves the recorded HEAD to ${last.short} (#${last.pr}),`,
    `absorbs ${countWord(covered.length)} pending-release receipt${covered.length === 1 ? "" : "s"} and adds the release changelog rows.`,
    "Generated by scripts/production-record/refresh.mjs; the canonical guard passed in enforce mode on this tree.",
  ].join("\n");
  const body = `## Summary

Automated record refresh ${r.refreshNo}, written by \`scripts/production-record/refresh.mjs\` from git alone. Why now: ${decision.reason}.

It moves the recorded Current Git branch HEAD to \`${last.sha}\` (#${last.pr})${covered.some((c) => c.runtime) ? ", moves the runtime pin to the newest runtime-bearing merge" : ""}, deletes the absorbed receipts (${r.deletes.length}) and adds a changelog row for each merged PR that had none.
${attention}
${list}

## Risk

Baseline risk tier: T0

Semantic escalation: None

Risk reason: Record-only. Every file is under \`docs/production/\`; no code, CI or migration changes.

Trust boundary changed: No

Database or migration: No. Migration apply state is untouched; the ledger stays the authority.

External side effect: No

## High-risk considerations

N/A

## Proof

Focused behavioural tests: the workflow ran \`tests/docs/canonical-production-facts.test.ts\` and \`tests/ci/pr-release-receipt.test.ts\` with \`CANONICAL_FRESHNESS=enforce\` on this exact tree before pushing. PR CI runs them again.

Integration / browser E2E: N/A

Negative control: N/A

## Production

Production access: READ-ONLY (GitHub commit statuses)

Migration: NONE

## Merge

Routine record-only refresh: it merges under the existing routine policy once every required check is green and a Codex review of this exact head is clean. Codex reviews a new PR on its own; after a regeneration the head changes, so comment \`@codex review\` for the new head.

---
This PR is regenerated by the production record refresh workflow. Edit the generator, not this branch: a regeneration replaces the branch.
`;
  return { title, commit, body };
}

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[++i];
    else out._.push(argv[i]);
  }
  return out;
}

const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));

export function main(argv, cwd = process.cwd()) {
  const a = args(argv);
  const g = makeGit(cwd);
  const now = a.now ? Number(a.now) : Math.floor(Date.now() / 1000);
  const write = (file, value) => {
    const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n";
    if (file) writeFileSync(file, text);
    else process.stdout.write(text);
  };
  switch (a._[0]) {
    case "plan": {
      const p = plan(g, { now, ref: a.ref });
      write(a.out, p);
      process.stderr.write(`covered=${p.covered} lag=${Math.floor(p.lagSeconds / 3600)}h due=${p.due}: ${p.reason}\n`);
      return p.blocked ? 3 : 0;
    }
    case "action": {
      const p = readJson(a.plan);
      const facts = a.facts && existsSync(a.facts) ? readJson(a.facts) : {};
      const d = chooseAction(g, p, { ...facts, pr: openPrFacts(g, p, facts.pr), now });
      write(a.out, d);
      return d.action === "blocked" ? 3 : 0;
    }
    case "render": {
      const p = readJson(a.plan);
      const facts = a.facts && existsSync(a.facts) ? readJson(a.facts) : {};
      const statuses = facts.statuses ?? {};
      const wait = waitForStatuses(p, statuses, now);
      const outDir = a["out-dir"] ?? ".";
      mkdirSync(outDir, { recursive: true });
      if (wait) {
        write(path.join(outDir, "render.json"), { rendered: false, reason: wait });
        return 0;
      }
      const r = renderRecord({
        currentState: readFileSync(path.join(cwd, CURRENT_STATE), "utf8"),
        changelog: readFileSync(path.join(cwd, CHANGELOG), "utf8"),
        capabilityRegister: p.ancestry ? readFileSync(path.join(cwd, CAPABILITY_REGISTER), "utf8") : undefined,
        p,
        statuses,
        now,
      });
      writeFileSync(path.join(cwd, CURRENT_STATE), r.currentState);
      writeFileSync(path.join(cwd, CHANGELOG), r.changelog);
      if (p.ancestry) writeFileSync(path.join(cwd, CAPABILITY_REGISTER), r.capabilityRegister);
      for (const f of r.deletes) rmSync(path.join(cwd, f), { force: true });
      const decision = a.decision && existsSync(a.decision) ? readJson(a.decision) : { reason: p.reason };
      const m = renderMessages(p, r, decision, statuses);
      writeFileSync(path.join(outDir, "pr-title.txt"), m.title + "\n");
      writeFileSync(path.join(outDir, "pr-body.md"), m.body);
      writeFileSync(path.join(outDir, "commit-message.txt"), m.commit + "\n");
      write(path.join(outDir, "render.json"), { rendered: true, refreshNo: r.refreshNo, deletes: r.deletes });
      return 0;
    }
    default:
      process.stderr.write("usage: refresh.mjs plan|action|render [options]\n");
      return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e instanceof Blocked ? "blocked: " : ""}${e.message}\n`);
    process.exitCode = e instanceof Blocked ? 3 : 1;
  }
}

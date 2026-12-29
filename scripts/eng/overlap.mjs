import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildPlan } from "../ci-plan.mjs";
import { DEFAULT_REPO, ghFetcher } from "./github-facts.mjs";

function git(cwd, args, env = process.env, allowed = [0]) {
  const result = spawnSync("git", ["--no-lazy-fetch", "--no-replace-objects", ...args], {
    cwd, env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 60_000,
  });
  if (!allowed.includes(result.status)) {
    throw new Error(`git ${args[0]} failed. Check Git version, history and pinned commits. ${result.stderr?.split("\n")[0] ?? ""}`);
  }
  return result;
}

function readPr(number, fetch) {
  const { ok, data } = fetch(`repos/{repo}/pulls/${number}`);
  if (!ok || data?.number !== number || data.state !== "open" ||
      data.base?.repo?.full_name !== DEFAULT_REPO || data.head?.repo?.full_name !== DEFAULT_REPO) {
    throw new Error(`Cannot verify open, same-repository PR #${number}`);
  }
  return { number, base: data.base.sha, head: data.head.sha, baseRef: data.base.ref, headRef: data.head.ref };
}

function filesSinceFork(cwd, { number, base, head }) {
  for (const sha of [base, head]) {
    if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha) ||
        git(cwd, ["cat-file", "-t", sha]).stdout.trim() !== "commit") {
      throw new Error(`Expected full base and head commit IDs for #${number}`);
    }
  }
  const fork = git(cwd, ["merge-base", "--all", base, head]).stdout.trim().split("\n");
  if (fork.length !== 1) throw new Error(`Ambiguous merge base for #${number}`);
  const raw = git(cwd, ["diff-tree", "--no-commit-id", "--no-abbrev", "-r", "--raw",
    "--no-renames", "-z", fork[0], head]).stdout;
  if (raw.includes("\uFFFD")) throw new Error("Cannot compare undecodable paths");
  const tokens = raw.split("\0");
  const files = new Map();
  for (let i = 0; i < tokens.length - 1; i += 2) {
    const [, mode, , oid] = tokens[i].split(" ");
    files.set(tokens[i + 1], { transition: tokens[i], result: mode + " " + oid });
  }
  return files;
}

function compare(cwd, env, a, b) {
  const identical = [], sameResult = [], different = [];
  for (const [file, change] of a.files) {
    const other = b.files.get(file);
    if (!other) continue;
    if (change.transition === other.transition) identical.push(file);
    else if (change.result === other.result) sameResult.push(file);
    else different.push(file);
  }
  const merge = git(cwd, ["merge-tree", "--write-tree", "--name-only", "-z",
    "--no-messages", a.head, b.head], env, [0, 1]);
  const [tree, ...paths] = merge.stdout.split("\0");
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error("Missing merge result");
  const ancestor = (x, y) => git(cwd, ["merge-base", "--is-ancestor", x, y], env, [0, 1]).status === 0;
  const included = a.head === b.head ? "same head"
    : ancestor(a.head, b.head) ? a.number : ancestor(b.head, a.head) ? b.number : null;
  return {
    pair: [a.number, b.number], identical, sameResult, different, included,
    merge: merge.status === 1 ? "conflict" : "clean",
    conflictPaths: paths.filter(Boolean),
  };
}

export function analyze(prs, cwd = process.cwd()) {
  if (!Array.isArray(prs) || prs.length < 2 || prs.length > 50 ||
      prs.some(p => !Number.isSafeInteger(p?.number) || p.number < 1) ||
      new Set(prs.map(p => p.number)).size !== prs.length) {
    throw new Error("Supply 2 to 50 distinct positive PR numbers");
  }
  if (git(cwd, ["rev-parse", "--is-shallow-repository"]).stdout.trim() !== "false") {
    throw new Error("Full history required");
  }
  const inputs = prs.map(({ number, base, head, baseRef, headRef }) => {
    if (baseRef === undefined && headRef === undefined) return { number, base, head };
    if (![baseRef, headRef].every(ref => typeof ref === "string" && ref.length > 0)) {
      throw new Error("Supply both branch names or neither");
    }
    return { number, base, head, baseRef, headRef };
  })
    .sort((a, b) => a.number - b.number);
  const changes = inputs.map(p => ({ ...p, files: filesSinceFork(cwd, p) }));
  const owners = new Map();
  for (const { files, number } of changes) {
    for (const path of files.keys()) {
      if (!owners.has(path)) owners.set(path, []);
      owners.get(path).push(number);
    }
  }

  // Constraint: merge-tree may create blobs even on conflict. Keep them outside the checkout.
  const objects = git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]).stdout.trimEnd();
  const tmp = mkdtempSync(join(tmpdir(), "hone-overlap-"));
  const pairs = [];
  try {
    mkdirSync(join(tmp, "info"));
    writeFileSync(join(tmp, "info", "alternates"), objects + "\n");
    const env = { ...process.env, GIT_OBJECT_DIRECTORY: tmp };
    for (const [i, a] of changes.entries()) {
      for (const b of changes.slice(i + 1)) pairs.push(compare(cwd, env, a, b));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const dependencies = new Map(inputs.map(p => [p.number, new Set()]));
  const stacks = [];
  for (const child of inputs) {
    for (const parent of inputs) {
      if (child.number === parent.number) continue;
      const stacked = child.baseRef && parent.headRef
        ? child.baseRef === parent.headRef : child.base === parent.head;
      if (!stacked) continue;
      dependencies.get(child.number).add(parent.number);
      const delta = git(cwd, ["diff-tree", "--no-commit-id", "--name-only", "-r", "--no-renames",
        "-z", parent.head, child.head]).stdout;
      stacks.push({
        parent: parent.number, child: child.number, baseDiffersFromParent: child.base !== parent.head,
        headDifferences: delta.split("\0").filter(Boolean),
      });
    }
  }
  for (const { pair, included } of pairs) {
    if (typeof included === "number") dependencies.get(pair.find(n => n !== included)).add(included);
  }
  const remaining = new Set(dependencies.keys());
  const reviewGroups = [];
  while (remaining.size) {
    const next = [...remaining].filter(n => ![...dependencies.get(n)].some(parent => remaining.has(parent)));
    if (!next.length) throw new Error("Cyclic dependencies. Review the base and head snapshots.");
    reviewGroups.push(next);
    next.forEach(n => remaining.delete(n));
  }
  const conflicts = pairs.flatMap(pair => pair.conflictPaths);
  const deltas = stacks.flatMap(stack => stack.headDifferences);
  const plan = buildPlan([...new Set([...owners.keys(), ...conflicts, ...deltas])]);
  return {
    inputs, reviewGroups, stacks, uniquePaths: owners.size,
    sharedPaths: [...owners.values()].filter(ids => ids.length > 1).length,
    changes: changes.map(({ number, files }) => ({
      number, paths: files.size, reviewAfter: [...dependencies.get(number)],
      exclusivePaths: [...files.keys()].filter(path => owners.get(path).length === 1),
    })),
    pairs,
    recheck: plan.lanes.filter(l => l.run).map(l => l.lane),
    advisory: "Pairwise Git results only. Recheck the integrated tree and all required lanes before release.",
  };
}

export function live(numbers, fetch = ghFetcher(), cwd = process.cwd()) {
  if (numbers.length < 2 || numbers.length > 50 || !numbers.every(n => /^[1-9]\d*$/.test(n) && Number.isSafeInteger(+n))) {
    throw new Error("Usage: node scripts/eng/overlap.mjs PR PR ... | --snapshot file.json");
  }
  const pins = numbers.map(n => readPr(Number(n), fetch));
  const report = analyze(pins, cwd);
  for (const { number, base, head, baseRef, headRef } of pins) {
    const current = readPr(number, fetch);
    if (current.base !== base || current.head !== head || current.baseRef !== baseRef || current.headRef !== headRef) throw new Error(`PR #${number} moved. Refresh and retry.`);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const report = args.length === 2 && args[0] === "--snapshot"
      ? analyze(JSON.parse(readFileSync(args[1], "utf8"))) : live(args);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

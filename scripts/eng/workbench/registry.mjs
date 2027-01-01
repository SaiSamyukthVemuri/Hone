import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";

const slug = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const staleMs = 4 * 60 * 60 * 1000;

export function scope(paths) {
  if (!Array.isArray(paths) || !paths.length) throw new Error("Supply at least one repository path.");
  for (const path of paths) {
    if (typeof path !== "string" || /[\\\x00-\x1f\x7f*?]|^[A-Za-z]:/.test(path) ||
        path.replace(/\/$/, "").split("/").some(part => ["", ".", "..", ".git"].includes(part))) {
      throw new Error("Use repository-relative files or directories ending in /, without glob patterns.");
    }
  }
  return [...new Set(paths)].sort();
}

function validate(row) {
  if (typeof row?.agent !== "string" || !slug.test(row.agent) ||
      typeof row.task !== "string" || !slug.test(row.task) ||
      typeof row.branch !== "string" || !row.branch || /[\x00-\x1f\x7f]/.test(row.branch) ||
      !/^[0-9a-f]{40}$/.test(row.head) || !Number.isFinite(Date.parse(row.updated))) {
    throw new Error("Invalid assignment. Agent and task must be short identifiers, such as ops-1 and HON-73-timing.");
  }
  return { agent: row.agent, task: row.task, branch: row.branch, head: row.head,
    updated: row.updated, paths: scope(row.paths) };
}

export function localRegistry() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
  const dir = process.env.HONE_ENG_REGISTRY ?? join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "hone-eng");
  if (!isAbsolute(dir)) throw new Error("HONE_ENG_REGISTRY must be an absolute directory outside the checkout.");
  return { dir, branch: git("branch", "--show-current"), head: git("rev-parse", "HEAD") };
}

function assignments(dir) {
  let raw;
  try {
    raw = readFileSync(join(dir, "assignments.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const data = JSON.parse(raw);
  if (data?.version !== 1 || !Array.isArray(data.agents) ||
      new Set(data.agents.map(a => a.agent)).size !== data.agents.length) {
    throw new Error("Unreadable registry. Preserve the original before repairing it.");
  }
  return data.agents.map(validate);
}

export function inventory({ dir }, now = Date.now()) {
  return assignments(dir).map(a => {
    const age = now - Date.parse(a.updated);
    return { ...a, state: age < 0 ? "clock-skew" : age >= staleMs ? "stale" : "active" };
  });
}

export function overlaps(paths, others) {
  return paths.filter(path => others.some(other => path === other ||
    (path.endsWith("/") && other.startsWith(path)) || (other.endsWith("/") && path.startsWith(other))));
}

export function conflicts(plan, agents, pulls = []) {
  const { task } = plan;
  if (typeof task !== "string" || !slug.test(task)) throw new Error("Use a short task identifier.");
  const paths = scope(plan.paths);
  const hits = [];
  for (const a of agents) {
    const sameTask = a.task.toLowerCase() === task.toLowerCase();
    const shared = overlaps(paths, a.paths);
    if (sameTask || shared.length) hits.push({ agent: a.agent, task: a.task, state: a.state, sameTask, shared });
  }
  for (const pull of pulls) {
    if (!Number.isSafeInteger(pull.number) || pull.number < 1) throw new Error("Invalid queue entry.");
    const shared = overlaps(paths, scope(pull.files));
    if (shared.length) hits.push({ pr: pull.number, shared });
  }
  return hits;
}

export function update(context, action, input, { now = Date.now(), shared = false, pulls = [] } = {}) {
  const { dir, branch, head } = context;
  if (!branch) throw new Error("Register and update work on a named branch.");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "writing");
  const tmp = join(dir, randomUUID() + ".tmp");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("Registry busy. Retry after the current writer finishes.");
    throw error;
  }
  try {
    const rows = inventory(context, now);
    const current = rows.find(row => row.agent === input.agent);
    const other = rows.filter(row => row !== current);
    const updated = new Date(now).toISOString();
    let hits = [];
    if (action === "claim") {
      if (current) throw new Error("Agent ID in use. Finish its current assignment or choose another ID.");
      const row = validate({ ...input, branch, head, updated });
      hits = conflicts(row, other, pulls);
      if (hits.length && !shared) return { changed: false, conflicts: hits };
      other.push(row);
    } else {
      if (!current || current.branch !== branch) throw new Error("No matching agent on this branch.");
      if (action === "pulse") other.push({ ...current, head, updated });
      else if (action !== "finish") throw new Error("Unknown registry operation.");
    }
    const data = { version: 1, agents: other.map(validate) };
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(tmp, join(dir, "assignments.json"));
    return { changed: true, agent: input.agent, action, conflicts: hits };
  } finally {
    try { rmSync(tmp, { force: true }); } finally { rmdirSync(lock); }
  }
}

#!/usr/bin/env node
// Security: operator-side only, never in CI; posts the status only when production lists every version.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CONTEXT = "hone/production-apply";
const MIGRATION = /^supabase\/migrations\/([0-9]{4})_[^/]*\.sql$/;

export function refuseInCi(env) {
  if (env.CI || env.GITHUB_ACTIONS) return "refusing to run in CI: this script uses the operator's credentials and production access";
  return null;
}

export function parseArgs(argv) {
  const out = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--pr" || a === "--sha" || a === "--project-ref") out[a.slice(2).replace("-r", "R")] = argv[++i];
    else throw new Error(`unknown argument ${a}`);
  }
  if (!/^[1-9][0-9]*$/.test(out.pr ?? "")) throw new Error("--pr must be a PR number");
  if (!/^[0-9a-f]{40}$/.test(out.sha ?? "")) throw new Error("--sha must be the full 40-character head SHA");
  if (!/^[a-z0-9]{8,40}$/.test(out.projectRef ?? "")) throw new Error("--project-ref must name the expected linked project");
  return out;
}

export function versionsFromReceipt(text) {
  const receipt = JSON.parse(text);
  const migrations = Array.isArray(receipt?.migrations) ? receipt.migrations.map(String) : [];
  const versions = migrations.map((m) => MIGRATION.exec(m)?.[1] ?? null);
  if (!versions.length || versions.includes(null)) throw new Error("the receipt at that head names no migration versions");
  return [...new Set(versions)].sort();
}

export function rowsFromQueryOutput(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end < start) throw new Error("could not parse supabase db query output");
  const parsed = JSON.parse(text.slice(start, end + 1));
  if (!parsed || !Array.isArray(parsed.rows)) throw new Error("unexpected supabase db query shape");
  return parsed.rows;
}

export function missingVersions(versions, rows) {
  const applied = new Set(rows.map((r) => String(r?.version ?? "")));
  return versions.filter((v) => !applied.has(v));
}

export function statusDescription(versions, readAt) {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/.test(readAt)) throw new Error("readAt must be an ISO time to the second");
  const d = `applied: ${versions.join(",")} read: ${readAt}`;
  if (d.length > 140) throw new Error("too many versions for one status description");
  return d;
}

export function versionQuery(versions) {
  if (!versions.every((v) => /^[0-9]{4}$/.test(v))) throw new Error("malformed version");
  return `select version from supabase_migrations.schema_migrations where version in (${versions.map((v) => `'${v}'`).join(", ")});`;
}

export const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function runnerIn(root) {
  return (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 16 << 20 });
}

export function main(argv, env, { root = REPO_ROOT, run = runnerIn(root), now = () => new Date(), log = console.log } = {}) {
  const ci = refuseInCi(env);
  if (ci) throw new Error(ci);
  const args = parseArgs(argv);
  const head = () => JSON.parse(run("gh", ["pr", "view", args.pr, "--json", "headRefOid,state"]));
  const pr = head();
  if (pr.state !== "OPEN") throw new Error(`#${args.pr} is ${pr.state}, not OPEN`);
  if (pr.headRefOid !== args.sha) throw new Error(`#${args.pr} head is ${pr.headRefOid}, not ${args.sha}`);
  const repo = JSON.parse(run("gh", ["repo", "view", "--json", "nameWithOwner"])).nameWithOwner;
  const blob = JSON.parse(run("gh", ["api", `repos/${repo}/contents/docs/production/pending-releases/${args.pr}.json?ref=${args.sha}`]));
  const versions = versionsFromReceipt(Buffer.from(String(blob.content), "base64").toString("utf8"));
  const linked = readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim();
  if (linked !== args.projectRef) throw new Error("the linked project is not the expected one; refusing");
  const readAt = now().toISOString().replace(/\.[0-9]{3}Z$/, "Z");
  const rows = rowsFromQueryOutput(run("supabase", ["db", "query", "--linked", "--workdir", root, versionQuery(versions)]));
  const missing = missingVersions(versions, rows);
  if (missing.length) throw new Error(`production does not list ${missing.join(", ")} in schema_migrations; refusing to post`);
  const description = statusDescription(versions, readAt);
  if (head().headRefOid !== args.sha) throw new Error(`#${args.pr} head moved while checking; refusing`);
  if (args.dryRun) {
    log(`dry run: would post ${CONTEXT} success on ${args.sha}: ${description}`);
    return;
  }
  run("gh", ["api", "--method", "POST", `repos/${repo}/statuses/${args.sha}`, "-f", "state=success", "-f", `context=${CONTEXT}`, "-f", `description=${description}`]);
  log(`posted ${CONTEXT} success on ${args.sha}: ${description}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (e) {
    console.error(`post-production-apply-status: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}

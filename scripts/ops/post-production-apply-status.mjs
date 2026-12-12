#!/usr/bin/env node
// Security: operator-side only, never in CI; never holds the signing key.
import { execFileSync } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const CONTEXT = "hone/production-apply";
const MIGRATION = /^supabase\/migrations\/([0-9]{4})_[^/]*\.sql$/;

export function refuseInCi(env) {
  if (env.CI || env.GITHUB_ACTIONS) return "refusing to run in CI: this script uses the operator's credentials and production access";
  return null;
}

const FLAGS = { "--pr": "pr", "--sha": "sha", "--project-ref": "projectRef", "--payload": "payload", "--signature": "signature" };
const PAYLOAD = /^([0-9a-f]{40})\|([0-9]{4}(?:,[0-9]{4})*)\|([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)$/;

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = FLAGS[argv[i]];
    if (!key) throw new Error(`unknown argument ${argv[i]}`);
    out[key] = argv[++i];
  }
  if (!/^[1-9][0-9]*$/.test(out.pr ?? "")) throw new Error("--pr must be a PR number");
  if (!/^[0-9a-f]{40}$/.test(out.sha ?? "")) throw new Error("--sha must be the full 40-character head SHA");
  if ((out.payload === undefined) !== (out.signature === undefined)) throw new Error("--payload and --signature go together");
  if (out.payload === undefined) {
    if (!/^[a-z0-9]{8,40}$/.test(out.projectRef ?? "")) throw new Error("--project-ref must name the expected linked project");
    out.mode = "prepare";
  } else {
    if (out.projectRef !== undefined) throw new Error("posting reads no production; drop --project-ref");
    if (!PAYLOAD.test(out.payload)) throw new Error("--payload must be <head sha>|<versions>|<ISO time>");
    if (!/^[A-Za-z0-9_-]{86}$/.test(out.signature)) throw new Error("--signature must be the 86-character base64url signature");
    out.mode = "post";
  }
  return out;
}

export function payloadFor(sha, versions, readAt) {
  const payload = `${sha}|${versions.join(",")}|${readAt}`;
  if (!PAYLOAD.test(payload)) throw new Error("cannot build a payload from those values");
  return payload;
}

export function pinnedPublicKey(workflowText) {
  const found = [...workflowText.matchAll(/^\s*const PUBLIC_KEY = "([^"]*)";$/gm)];
  if (found.length !== 1 || !found[0][1]) throw new Error("the base branch pins no production-apply public key; nothing can verify a signature yet");
  return found[0][1];
}

export function signatureVerifies(payload, signature, publicKeyBase64) {
  try {
    return verify(null, Buffer.from(payload), createPublicKey({ key: Buffer.from(publicKeyBase64, "base64"), format: "der", type: "spki" }), Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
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

export const WORKFLOW = ".github/workflows/production-apply-evidence.yml";

export function main(argv, env, { root = REPO_ROOT, run = runnerIn(root), now = () => new Date(), log = console.log } = {}) {
  const ci = refuseInCi(env);
  if (ci) throw new Error(ci);
  const args = parseArgs(argv);
  const head = () => JSON.parse(run("gh", ["pr", "view", args.pr, "--json", "headRefOid,baseRefName,state"]));
  const pr = head();
  if (pr.state !== "OPEN") throw new Error(`#${args.pr} is ${pr.state}, not OPEN`);
  if (pr.headRefOid !== args.sha) throw new Error(`#${args.pr} head is ${pr.headRefOid}, not ${args.sha}`);
  const repo = JSON.parse(run("gh", ["repo", "view", "--json", "nameWithOwner"])).nameWithOwner;
  const fileAt = (file, ref) => Buffer.from(String(JSON.parse(run("gh", ["api", `repos/${repo}/contents/${file}?ref=${ref}`])).content), "base64").toString("utf8");
  const versions = versionsFromReceipt(fileAt(`docs/production/pending-releases/${args.pr}.json`, args.sha));
  if (args.mode === "prepare") {
    const linked = readFileSync(path.join(root, "supabase/.temp/project-ref"), "utf8").trim();
    if (linked !== args.projectRef) throw new Error("the linked project is not the expected one; refusing");
    const readAt = now().toISOString().replace(/\.[0-9]{3}Z$/, "Z");
    const rows = rowsFromQueryOutput(run("supabase", ["db", "query", "--linked", "--workdir", root, versionQuery(versions)]));
    const missing = missingVersions(versions, rows);
    if (missing.length) throw new Error(`production does not list ${missing.join(", ")} in schema_migrations; nothing to sign`);
    statusDescription(versions, readAt);
    if (head().headRefOid !== args.sha) throw new Error(`#${args.pr} head moved while checking; refusing`);
    log(`production lists ${versions.join(",")}. Sign this payload on the Mac, then post it with --payload and --signature:\n${payloadFor(args.sha, versions, readAt)}`);
    return;
  }
  const [, sha, listed, readAt] = PAYLOAD.exec(args.payload);
  if (sha !== args.sha) throw new Error(`the payload is for ${sha}, not ${args.sha}`);
  if (listed !== versions.join(",")) throw new Error(`the payload lists ${listed}, but the receipt at ${args.sha} needs exactly ${versions.join(",")}`);
  const key = pinnedPublicKey(fileAt(WORKFLOW, pr.baseRefName));
  if (!signatureVerifies(args.payload, args.signature, key)) throw new Error("the signature does not verify against the public key on the base branch; refusing to post");
  const description = statusDescription(versions, readAt);
  const targetUrl = `https://github.com/${repo}/commit/${args.sha}#sig=${args.signature}`;
  if (head().headRefOid !== args.sha) throw new Error(`#${args.pr} head moved while checking; refusing`);
  run("gh", ["api", "--method", "POST", `repos/${repo}/statuses/${args.sha}`, "-f", "state=success", "-f", `context=${CONTEXT}`, "-f", `description=${description}`, "-f", `target_url=${targetUrl}`]);
  const back = JSON.parse(run("gh", ["api", `repos/${repo}/commits/${args.sha}/statuses?per_page=100`])).find((s) => s && s.context === CONTEXT);
  if (!back || back.description !== description || back.target_url !== targetUrl) throw new Error(`posted, but GitHub returned ${CONTEXT} differently; check the status before starting the gate`);
  log(`posted ${CONTEXT} success on ${args.sha}: ${description}. Edit the PR description to start a fresh "production apply evidence" run (a re-run reuses the old base and its old gate).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (e) {
    console.error(`post-production-apply-status: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}

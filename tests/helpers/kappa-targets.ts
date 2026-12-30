// Kappa has no scheduled jobs. Validate its deployed contract first, then
// run the positive schedule assertions on Git objects from the actual targets.
// No environment switch selects a profile. Missing history fails verification.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../..");
export const KAPPA_BASE = "b5cb360542d6670f1d9b4803faabaa28db2d3e35";
export const PRODUCTION = "c3808624d24bc2e1dd49edf90128b79d628395bc";
const TEXTING_PROPOSAL = "29ca52ec36eea767f1f1fa2dd23a4b396b65a482";

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 8 << 20 }).trimEnd();
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function assertKappaConfig(source: string) {
  assert.deepEqual(JSON.parse(source), {
    buildCommand: "node scripts/verify-kappa-owner-acceptance.mjs && npm run build",
    crons: [],
  });
  assert.equal(digest(source), "fe7e6eb3891f2b18e84479f66b1499949730d14132723a86f168c1ff9270f5f5");
}

export function verifyKappaTarget() {
  assertKappaConfig(readFileSync(path.join(root, "vercel.json"), "utf8"));
  assert.equal(git("rev-parse", "refs/remotes/origin/main^{commit}"), PRODUCTION);
  const checkout = git("rev-parse", "HEAD");
  // Read only ancestry from the validate job's frozen, full checkout.
  // Never substitute a different commit, remote tip or working tree.
  const snapshot = process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_JOB === "validate";
  const history = snapshot
    ? (...args: string[]) => git("--no-replace-objects", "--git-dir=" + path.join(process.env.RUNNER_TEMP!, "chart-review.git"), ...args)
    : git;
  if (snapshot) {
    assert.equal(checkout, process.env.GITHUB_SHA);
    assert.equal(history("rev-parse", "HEAD"), checkout);
    assert.equal(history("rev-parse", "refs/remotes/origin/main^{commit}"), PRODUCTION);
  }
  // Criss-cross integrations have four best common ancestors. Git may
  // select a different one of them when no --all flag is given.
  assert.equal(history("rev-parse", "--is-shallow-repository"), "false");
  assert.deepEqual(history("merge-base", "--all", KAPPA_BASE, PRODUCTION).split("\n").sort(), [
    "04299d51e5991040f2d686955d259bebe7170b06",
    "203e82c12b5f3b78e544713e46038196d99d73bd",
    "594587c219f33171fd23bb8521e563b61ab3d7ee",
    "ee0d3ae0dda16703de029179f5b6a65534d25686",
  ]);
  let head = checkout;
  if (process.env.GITHUB_EVENT_NAME === "pull_request") {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH!, "utf8")).pull_request;
    assert.equal(event.base.ref, "ops/kappa-integrated-2248");
    assert.equal(event.head.ref, "ops/kappa-verify-chart-1229");
    assert.equal(event.base.sha, KAPPA_BASE);
    assert.ok(event.head.repo.full_name && event.head.repo.full_name === event.base.repo.full_name);
    assert.match(event.head.sha, /^[0-9a-f]{40}$/);
    head = event.head.sha;
    assert.equal(git("rev-parse", head + "^{tree}"), git("rev-parse", checkout + "^{tree}"));
  }
  history("merge-base", "--is-ancestor", KAPPA_BASE, head);
  assert.equal(history("rev-list", "--merges", KAPPA_BASE + ".." + head), "");
  for (const [file, hash] of [
    ["scripts/verify-kappa-owner-acceptance.mjs", "b8c836f767d4795dcd302725e452cd35bd99f41dc8ec8dd2c028b4ed9d1e8b87"],
    ["scripts/check-production-env-gates.mjs", "0e3a28fefbd1324f8c08bb6a6c405621bab8d7854137f4065309aeecbd61ec85"],
  ]) assert.equal(digest(readFileSync(path.join(root, file), "utf8")), hash);
  const fixed = [
    "vercel.json", "scripts/verify-kappa-owner-acceptance.mjs", "scripts/check-production-env-gates.mjs",
    "supabase", "kappa-only", "package.json", "package-lock.json",
  ];
  // Check committed content and working files. No migrations or build-guard changes.
  assert.equal(git("diff", "--name-only", KAPPA_BASE, head, "--", ...fixed), "");
  assert.equal(git("diff", "--name-only", KAPPA_BASE, "--", ...fixed), "");
  assert.equal(git("ls-files", "--others", "--exclude-standard", "--", ...fixed), "");
}

type Config = { crons: { path: string; schedule: string }[] };

function scheduleAt(ref: string, pin: string): Config {
  const contents = execFileSync("git", ["show", ref + ":vercel.json"], { cwd: root, encoding: "utf8" });
  assert.equal(digest(contents), pin);
  const config = JSON.parse(contents);
  assert.deepEqual(Object.keys(config), ["crons"]);
  assert.ok(Array.isArray(config.crons) && config.crons.length > 0);
  return config;
}

let checked: { production: Config; proposal: Config } | undefined;

export function deploymentSchedules(kappa: string) {
  assertKappaConfig(kappa);
  if (!checked) {
    verifyKappaTarget();
    const production = scheduleAt(PRODUCTION, "36f9b110d7613fb0b813f8fcf4233c970e6c208cb761d1341138e0ecfe0302e1");
    const proposal = scheduleAt(TEXTING_PROPOSAL, "439ef21a71fc4e2defa6acbcd3acfb066cd374081efa2208e34cac056177a58a");
    const messaging = (entry: Config["crons"][number]) => /^\/api\/cron\/(?:sms-|texting-)/.test(entry.path);
    assert.deepEqual(production.crons.filter(messaging), []);
    assert.deepEqual(proposal.crons.filter((c) => !messaging(c)), production.crons);
    checked = { production, proposal };
  }
  return checked;
}

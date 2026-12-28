import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const configs = new Map([
  ["browser", "playwright.config.ts"],
  ["payment", "playwright.payment.config.ts"],
  ["mobile", "playwright.mobile.config.ts"],
]);

export async function serverFor(lane) {
  if (!configs.has(lane)) throw Error("Unknown E2E lane");
  const loader = createJiti(import.meta.url);
  const config = (await loader.import(path.resolve(configs.get(lane)))).default;
  const profile = lane === "mobile" ? "payment" : lane;
  const command = profile === "browser" ? "e2e:server" : "e2e:payment-server";
  const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
  if (config.webServer.command !== "npm run " + command || scripts[command] !== "next build && next start" ||
      scripts.start !== "next start" || config.webServer.reuseExistingServer !== false) throw Error("E2E commands changed");
  return { profile, server: config.webServer.env };
}

export function binding({ profile, server }, context) {
  if (!["browser", "payment"].includes(profile) || context.attempt !== "1" ||
      !/^[0-9a-f]{40}$/.test(context.sha ?? "") || !/^\d+$/.test(context.run ?? "")) throw Error("Invalid workflow identity");
  if (server.NEXT_PUBLIC_APP_ORIGIN !== "http://localhost:3111" || server.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:54321" ||
      server.STRIPE_ALLOW_LIVE_MODE !== "false" || server.HONE_E2E_FAKE_RESEND !== "1" ||
      server.HONE_E2E_FAKE_STRIPE !== (profile === "payment" ? "1" : undefined) ||
      !server.NODE_OPTIONS?.includes("sentry-egress-guard.cjs") || !server.NODE_OPTIONS.includes("twilio-egress-fake.cjs")) {
    throw Error("Expected local guarded E2E environment");
  }
  const runtime = profile === "payment" ? ["HONE_E2E_RUN_ID"] :
    ["HONE_E2E_PORTAL_RECOVERY_MAILBOX", "HONE_E2E_PORTAL_SIGNUP_MAILBOX"];
  const env = Object.keys(server).sort().filter(k => !runtime.includes(k)).map(k => [k, server[k]]);
  return createHash("sha256").update(JSON.stringify([profile, context, env])).digest("hex");
}

export function pack(archive, cwd) {
  const root = path.join(cwd, ".next");
  if (!lstatSync(root).isDirectory()) throw Error("Missing Next output");
  const entries = readdirSync(root).filter(name => name !== "cache");
  function verify(file) {
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      for (const name of readdirSync(file)) verify(path.join(file, name));
    } else if (!stat.isFile()) throw Error("Unexpected file type in build");
  }
  entries.forEach(name => verify(path.join(root, name)));
  if (!readFileSync(path.join(root, "BUILD_ID"), "utf8").trim()) throw Error("Missing build ID");
  execFileSync("tar", ["-czf", archive, "--hard-dereference", "--", ...entries], { cwd: root });
}

export async function digest(archive, key) {
  const hash = createHash("sha256").update(key);
  for await (const data of createReadStream(archive)) hash.update(data);
  return hash.digest("hex");
}

export async function restore(archive, key, expected, cwd) {
  if (!expected || await digest(archive, key) !== expected) throw Error("Build or environment mismatch");
  const target = path.join(cwd, ".next");
  if (existsSync(target)) throw Error("Refusing to overlay Next output");
  const staging = path.join(cwd, ".next-verified");
  mkdirSync(staging);
  execFileSync("tar", ["-xzf", archive, "--no-same-owner", "--no-same-permissions"], { cwd: staging });
  if (!readFileSync(path.join(staging, "BUILD_ID"), "utf8").trim()) throw Error("Missing build ID");
  renameSync(staging, target);
}

async function main([action, lane]) {
  const { GITHUB_ACTIONS, GITHUB_SHA: sha, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, RUNNER_TEMP, GITHUB_OUTPUT } = process.env;
  if (GITHUB_ACTIONS !== "true" || !RUNNER_TEMP || !GITHUB_OUTPUT || process.env.HONE_E2E_PAID_SIGNUP_STRIPE_TEST === "1" ||
      readdirSync(".").some(name => /^\.env($|\.)/.test(name) && !name.endsWith(".example"))) throw Error("Only clean CI checkouts supported");
  const cwd = process.cwd();
  if (execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== sha) throw Error("Wrong checkout");
  const config = await serverFor(lane);
  const lock = createHash("sha256").update(readFileSync("package-lock.json")).digest("hex");
  const key = binding(config, { sha, run, attempt, cwd, lock, node: process.version, os: process.platform, arch: process.arch });
  const archive = path.join(RUNNER_TEMP, "app-" + config.profile + ".tgz");
  if (action === "produce") {
    if (lane !== config.profile || existsSync(".next")) throw Error("Expected a clean producer");
    const { PATH, HOME, LANG } = process.env;
    execFileSync(process.execPath, ["node_modules/next/dist/bin/next", "build"], {
      stdio: "inherit", env: { PATH, HOME, LANG, CI: "true", GITHUB_ACTIONS, NEXT_TELEMETRY_DISABLED: "1", ...config.server },
    });
    pack(archive, cwd);
    appendFileSync(GITHUB_OUTPUT, "digest=" + await digest(archive, key) + "\n");
  } else if (action === "restore") {
    await restore(archive, key, process.env.EXPECTED_DIGEST, cwd);
    appendFileSync(GITHUB_OUTPUT, "reuse=1\n");
  } else throw Error("Expected produce or restore");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));

#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { resolve } from "node:path";
import { availableParallelism } from "node:os";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { gitOutput } from "./lib/git-output.mjs";
import { resolveProductionBranch } from "./lib/production-branch.mjs";

function diff(args, committed = false) {
  if (args.length && (args.length !== 2 || args[0] !== "--base" || args[1].startsWith("-"))) {
    throw new Error("Usage: npm run verify:feedback -- [--base REF]");
  }
  const ref = args[1] ?? "origin/" + resolveProductionBranch({
    override: process.env.HONE_BASE_BRANCH,
    remoteBranchExists: name => gitOutput(["branch", "-r", "--list", "origin/" + name]).trim() !== "",
  });
  const base = gitOutput(["merge-base", "HEAD", ref]).trim();
  const tracked = gitOutput(["diff", "--name-only", "--no-renames", "-z", base, ...(committed ? ["HEAD"] : []), "--"]);
  if (committed) return tracked.split("\0").filter(Boolean);
  const added = gitOutput(["ls-files", "--others", "--exclude-standard", "-z"]);
  return [...new Set((tracked + added).split("\0").filter(Boolean))];
}

async function checkTypes(files) {
  const { default: ts } = await import("typescript");
  const config = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const { fileNames, options, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd(), {}, resolve("tsconfig.json"));
  const program = ts.createProgram([...files, ...fileNames.filter(f => f.endsWith(".d.ts"))], options);
  const diagnostics = [...errors, ...program.getOptionsDiagnostics()];
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error("Could not load " + file);
    diagnostics.push(...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source));
  }
  if (diagnostics.length) {
    console.error(ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: name => name,
      getCurrentDirectory: process.cwd,
      getNewLine: () => "\n",
    }));
    return false;
  }
  return true;
}

function run(args) {
  const child = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (child.error) throw child.error;
  return child.status ?? 1;
}

const FOCUS_LIMIT = 40;

function planFeedback(files) {
  const worker = new Worker(new URL("./feedback-plan.mjs", import.meta.url), { workerData: { files, limit: FOCUS_LIMIT } });
  return once(worker, "message").then(([plan]) => plan);
}

async function diagnostics(typed, scripts) {
  let valid = !typed.length || await checkTypes(typed);
  let parsed = 0;
  for (const file of scripts) {
    if (!valid) break;
    parsed++;
    valid = run(["--check", resolve(file)]) === 0;
  }
  if (typed.length || parsed) {
    console.log(`Preliminary diagnostics ${valid ? "passed" : "failed"} at ${(performance.now() / 1000).toFixed(2)}s (${typed.length} TS, ${parsed} JS). No unit tests run yet.`);
  }
  return valid;
}

async function main() {
  console.log("Preliminary local feedback only. Full CI still required.");
  const ci = process.argv[2] === "--ci-diagnostics";
  const files = diff(process.argv.slice(ci ? 3 : 2), ci);
  const current = files.filter(file => lstatSync(file, { throwIfNoEntry: false })?.isFile());
  const typed = current.filter(file => /\.tsx?$/.test(file));
  const scripts = current.filter(file => /\.[cm]?js$/.test(file));
  console.log(files.length + " changed paths, " + typed.length + " TypeScript files, " + scripts.length + " JS files.");
  if (ci) {
    if (!typed.length && !scripts.length) {
      console.log("No changed TS or JS sources to diagnose. Full CI still required.");
      return 0;
    }
    return await diagnostics(typed, scripts) ? 0 : 1;
  }
  if (!files.length) {
    console.log("No focused checks available for this diff.");
    return 2;
  }
  const [plan, valid] = await Promise.all([planFeedback(files), diagnostics(typed, scripts)]);
  if (!valid) return 1;
  const { tests, unmapped } = plan;
  const changed = new Set(files);
  const directCount = tests.filter(file => changed.has(file)).length;
  const focused = tests.slice(0, Math.max(FOCUS_LIMIT, directCount));
  console.log(`Running ${focused.length} of ${tests.length} statically linked unit test files. ${tests.length - focused.length} deferred to full CI.`);
  const shared = /^(?:tests\/(?:setup|db|stubs|helpers)\/|e2e[^/]*\/|tsconfig\.)|\.config\.|\.d\.ts$/;
  const supported = new Set([...typed, ...scripts].filter(file => !shared.test(file)));
  const uncertain = new Set([...unmapped, ...files.filter(file => !supported.has(file))]);
  const incomplete = uncertain.size > 0 || focused.length !== tests.length;
  if (incomplete) {
    console.log("Incomplete impact analysis. Full verification required.");
    for (const file of uncertain) console.log("  Unverified: " + file);
  }
  if (focused.length) {
    const workers = Math.min(focused.length, availableParallelism(), 4);
    const status = run(["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=" + workers, ...focused]);
    return status || (incomplete ? 2 : 0);
  }
  if (typed.length || scripts.length) {
    console.log("Static diagnostics only. No linked unit tests found.");
    return 2;
  }
  console.log("No focused checks available for this diff.");
  return 2;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  console.log("Feedback elapsed " + (performance.now() / 1000).toFixed(2) + "s");
}

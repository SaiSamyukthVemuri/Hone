#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { resolve } from "node:path";
import { relatedUnitTests } from "./import-graph.mjs";
import { gitOutput } from "./lib/git-output.mjs";
import { resolveProductionBranch } from "./lib/production-branch.mjs";

function diff(args) {
  if (args.length && (args.length !== 2 || args[0] !== "--base" || args[1].startsWith("-"))) {
    throw new Error("Usage: npm run verify:feedback -- [--base REF]");
  }
  const ref = args[1] ?? "origin/" + resolveProductionBranch({
    override: process.env.HONE_BASE_BRANCH,
    remoteBranchExists: name => gitOutput(["branch", "-r", "--list", "origin/" + name]).trim() !== "",
  });
  const base = gitOutput(["merge-base", "HEAD", ref]).trim();
  const tracked = gitOutput(["diff", "--name-only", "--no-renames", "-z", base, "--"]);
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

async function main() {
  console.log("Preliminary local feedback only. Full CI still required.");
  const files = diff(process.argv.slice(2));
  const current = files.filter(file => lstatSync(file, { throwIfNoEntry: false })?.isFile());
  const typed = current.filter(file => /\.tsx?$/.test(file));
  const scripts = current.filter(file => /\.[cm]?js$/.test(file));
  console.log(files.length + " changed paths, " + typed.length + " TypeScript files, " + scripts.length + " JS files.");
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
  if (!valid) return 1;
  const tests = relatedUnitTests(process.cwd(), files);
  const changed = new Set(files);
  const directCount = tests.filter(file => changed.has(file)).length;
  const focused = tests.slice(0, Math.max(40, directCount));
  console.log(`Running ${focused.length} of ${tests.length} statically linked unit test files. ${tests.length - focused.length} deferred to full CI.`);
  if (focused.length) return run(["node_modules/vitest/vitest.mjs", "run", "--maxWorkers=2", ...focused]);
  if (typed.length || scripts.length) {
    console.log("Static diagnostics only. No linked unit tests found.");
    return 0;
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

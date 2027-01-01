#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { DEFAULT_REPO } from "./github-facts.mjs";
import { conflicts, inventory, localRegistry, update } from "./workbench/registry.mjs";
import { liveQueue, offlineQueue } from "./workbench/queue.mjs";

const help = [
  "Run node scripts/eng/workbench.mjs from the Hone repository root.",
  "  agents",
  "  check TASK PATH... [--queue report.json]",
  "  claim AGENT TASK PATH... [--queue report.json] [--shared]",
  "  pulse AGENT | finish AGENT",
  "  architecture | patterns | doctor | audit   [FILE.tsx ...]",
  "  trace chrome.json [confirmations.jsonl]",
  "  queue PR... | queue --snapshot pulls.json",
  "        [--overlap comparison.json] [--plan plan.json] [--html]",
  "Use --json for machine output. All results are advisory.",
].join("\n");

function read(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function savedQueue(file) {
  const data = read(file);
  if (data.repo !== DEFAULT_REPO || !Array.isArray(data.rows) || !data.rows.length ||
      !Number.isFinite(Date.parse(data.generated))) throw new Error("Expected a saved Hone queue report.");
  return data;
}

async function run(argv) {
  const { positionals: [command, ...args], values } = parseArgs({ args: argv, allowPositionals: true, options: {
    json: { type: "boolean" }, html: { type: "boolean" }, shared: { type: "boolean" },
    queue: { type: "string" }, snapshot: { type: "string" }, plan: { type: "string" },
    overlap: { type: "string" }, help: { type: "boolean" },
  } });
  if (values.help || !command) return { text: help };
  for (const [key, value] of Object.entries(values)) {
    const valid = key === "json" || (key === "shared" && command === "claim") ||
      (key === "queue" && ["check", "claim"].includes(command)) ||
      (["snapshot", "plan", "overlap", "html"].includes(key) && command === "queue");
    if (!valid || value === "") throw new Error("Invalid --" + key + " for " + command);
  }
  if (values.json && values.html) throw new Error("Select one output format.");
  const scanners = {
    architecture: () => import("./workbench/architecture.mjs"),
    patterns: () => import("./workbench/patterns.mjs"),
    doctor: () => import("./workbench/doctor.mjs"),
  };
  if (Object.hasOwn(scanners, command) || command === "audit") {
    const reports = [];
    for (const key of command === "audit" ? Object.keys(scanners) : [command]) {
      const mod = await scanners[key]();
      reports.push(await mod[key](args));
    }
    return { data: reports, text: reports.flatMap(r => [
      r.tool + " · " + r.scanned + " files · " + r.findings.length + " advisories",
      ...r.findings.map(f => "  " + f.path + (f.line ? ":" + f.line : "") + "  " + f.rule + "  " + f.message),
    ]).join("\n") };
  }
  if (command === "trace" && (args.length === 1 || args.length === 2)) {
    const { performance } = await import("./workbench/performance.mjs");
    return { data: await performance(...args) };
  }
  const context = localRegistry();
  const agents = inventory(context);
  if (command === "agents" && !args.length) {
    return { data: agents, text: agents.map(a => [
      a.agent, a.state, a.task, a.branch, a.head.slice(0, 10), a.updated, a.paths.join(", "),
    ].join("  ")).join("\n") || "No agents registered in this registry." };
  }
  if (command === "check" || command === "claim") {
    const report = values.queue && savedQueue(values.queue);
    const pulls = report?.rows ?? [];
    const result = command === "check"
      ? { conflicts: conflicts({ task: args[0], paths: args.slice(1) }, agents, pulls) }
      : update(context, command, { agent: args[0], task: args[1], paths: args.slice(2) },
        { shared: values.shared, pulls });
    return { data: { ...result, queueGenerated: report?.generated, prsCompared: pulls.length },
      code: result.conflicts.length && !result.changed ? 1 : 0 };
  }
  if (["pulse", "finish"].includes(command) && args.length === 1) {
    return { data: update(context, command, { agent: args[0] }) };
  }
  if (command === "queue") {
    if (values.snapshot && args.length || args.some(n => !/^[1-9]\d*$/.test(n))) throw new Error(help);
    const options = { agents, plan: values.plan && read(values.plan), overlap: values.overlap && read(values.overlap) };
    const data = values.snapshot ? offlineQueue(read(values.snapshot), options) : liveQueue(args.map(Number), options);
    if (values.html) return { text: (await import("./workbench/board.mjs")).board(data) };
    return { data, text: [
      data.advisory, data.source + " · " + data.generated + (data.overlapChecked ? " · overlap checked" : " · overlap unchecked"),
      ...data.rows.map(p => [
        "#" + p.number, p.status, p.head.slice(0, 10), p.title, "CI " + p.evidence.ci, "review " + p.evidence.review,
        p.after.length ? "after " + p.after.join(",") : "", p.hold, p.supersededBy && "replaced by #" + p.supersededBy,
        p.conflicts.length ? "conflicts with " + p.conflicts.join(",") : "",
      ].filter(Boolean).join("  ")),
    ].join("\n") };
  }
  throw new Error(help);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { data, text, code } = await run(process.argv.slice(2));
    const json = process.argv.includes("--json") && data !== undefined;
    console.log(json || !text ? JSON.stringify(data, null, 2) : text);
    process.exitCode = code ?? 0;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}

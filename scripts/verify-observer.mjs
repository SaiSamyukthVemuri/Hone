#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

const CODE = /\.(tsx?|mjs|sql|css|sh)$/;
const CHECKS = {
  types: /tsc-check|\btsc\b|run typecheck|verify:changed/,
  tests: /vitest|run test:db|npm test\b/,
  browser: /playwright|test:e2e|look[\w-]*\.sh/,
  prepush: /verify:prepush/,
};
const isCodeEdit = (name, text) =>
  ((name === "Edit" || name === "Write") && CODE.test(/"file_path":\s*"([^"]*)"/.exec(text)?.[1] ?? "")) ||
  (name === "REPL" && [...text.matchAll(/\b(?:edit|write)\(([^,]*),/g)].some(([, target]) => CODE.test(target.replace(/['"`\\\s]+$/, ""))));

export function observe(lines) {
  const ever = new Set();
  let after = new Set();
  let skillRead = false;
  let codeEdits = 0;
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const content = row?.type === "assistant" && Array.isArray(row.message?.content) ? row.message.content : [];
    for (const part of content) {
      if (part?.type !== "tool_use") continue;
      const text = JSON.stringify(part.input ?? {});
      if (text.includes("skills/verify/SKILL.md") || (part.name === "Skill" && part.input?.skill === "verify")) skillRead = true;
      if (isCodeEdit(part.name, text)) { codeEdits++; after = new Set(); }
      for (const [kind, pattern] of Object.entries(CHECKS)) if (pattern.test(text)) { ever.add(kind); after.add(kind); }
    }
  }
  return { skillRead, codeEdits, checksEver: [...ever], checksAfterLastEdit: [...after] };
}

function main() {
  const files = process.argv.slice(2);
  if (files.length) {
    for (const f of files) console.log(JSON.stringify({ transcript: basename(f), ...observe(readFileSync(f, "utf8").split("\n")) }));
    return;
  }
  const log = process.env.HONE_VERIFY_LOG;
  if (!log) return;
  const hook = JSON.parse(readFileSync(0, "utf8"));
  const file = hook.agent_transcript_path ?? hook.transcript_path;
  if (!file || !existsSync(file)) return;
  const result = observe(readFileSync(file, "utf8").split("\n"));
  if (result.codeEdits) appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), event: hook.hook_event_name, transcript: basename(file), ...result }) + "\n");
}

if (process.argv[1]?.endsWith("verify-observer.mjs")) {
  try { main(); } catch { process.exitCode = 0; }
}

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";

const source = new URL("browser-plan.json", import.meta.url);
const inputs = "fd9a3fec4798cf904fdb5815e98d40f30994f336346045750766e7224bc137f3";
const pin = "df6cec85e95babe5b70a64ebc7370d6064d67b8242eed6c396ebd91a4feeac0f";
const hash = value => createHash("sha256").update(value).digest("hex");

export function allocation(tree, width, snapshot) {
  if (tree !== inputs || width !== JSON.parse(snapshot).shards.length) return "native";
  assert.equal(hash(snapshot), pin, "Unreviewed allocation");
  return pin;
}

export function inputHash() {
  return hash(execFileSync("git", ["ls-tree", "-rz", "HEAD", "--", "e2e", "playwright.config.ts", "package.json", "package-lock.json"]));
}

function discover(args) {
  return stripVTControlCharacters(execFileSync(process.execPath, [
    "node_modules/@playwright/test/cli.js", "test", "--list", "--reporter=list", "--grep-invert", "@exclusive", ...args,
  ], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
}

async function main([command, total, number, file]) {
  const snapshot = readFileSync(source, "utf8");
  const decision = allocation(inputHash(), Number(total), snapshot);
  if (command === "choose") {
    console.log("plan=" + decision);
    return;
  }
  assert(command === "prepare" && decision !== "native" && decision === process.env.BROWSER_ALLOCATION, "Inconsistent schedule");
  const { readShard, assertSelection } = await import("./browser-shard-plan.mjs");
  const full = discover([]);
  const files = readShard(full, snapshot, decision, Number(number));
  writeFileSync(file, files, { flag: "wx" });
  const count = assertSelection(full, files, discover(["--test-list", file]));
  console.log("Verified " + count + " ordinary Chromium cases for shard " + number + "/" + total + " with plan " + decision);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));

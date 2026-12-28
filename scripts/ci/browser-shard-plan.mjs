import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
const archivedWidths = [3, 6];

const digest = (value) => createHash("sha256").update(value).digest("hex");

function inventory(list) {
  const files = new Set();
  const tests = new Set();
  for (const line of list.trim().split(/\r?\n/)) {
    if (!line.trim().startsWith("[")) continue;
    const match = /^\s*\[chromium\] › ([\w.-]+\.spec\.ts):\d+:\d+ › (.+)$/.exec(line);
    assert(match, "Expected an ordinary Chromium test list");
    const [, file, title] = match;
    const id = JSON.stringify([file, "[chromium] " + title]);
    assert(!tests.has(id), "Duplicate test in discovery");
    tests.add(id);
    files.add(file);
  }
  const total = /Total: (\d+) tests? in (\d+) files?$/.exec(list.trim());
  assert(total && +total[1] === tests.size && +total[2] === files.size, "Incomplete discovery");
  assert(files.size >= archivedWidths[0], "Not enough specs for an extended run");
  return { files, tests, inventoryHash: digest(JSON.stringify([...tests].sort())) };
}

function measurements(reports, expected, width) {
  assert(archivedWidths.includes(width) && reports.length === width, "Supply one ordinary JUnit report per shard");
  assert(expected.files.size >= width, "Not enough specs for the archived width");
  const times = new Map();
  const unseen = new Set(expected.tests);
  const originalMs = [];
  for (const xml of reports) {
    assert(!/<!DOCTYPE/i.test(xml), "Unexpected XML document type");
    const dom = new JSDOM(xml, { contentType: "text/xml" });
    try {
      const root = dom.window.document.documentElement;
      assert.equal(root.nodeName, "testsuites");
      assert(!root.querySelector("error, failure"), "Failed tests in timing source");
      assert(root.children.length > 0, "Empty report");
      const before = unseen.size;
      let shardMs = 0;
      for (const suite of root.children) {
        const file = suite.getAttribute("name");
        assert(suite.nodeName === "testsuite" && suite.getAttribute("hostname") === "chromium");
        assert(expected.files.has(file) && !times.has(file), "Unexpected or repeated spec");
        const seconds = suite.getAttribute("time");
        assert(/^\d+(\.\d+)?$/.test(seconds), "Invalid duration");
        const ms = Math.round(Number(seconds) * 1000);
        assert(Number.isSafeInteger(ms), "Invalid duration");
        for (const test of suite.children) {
          assert(test.nodeName === "testcase" && test.getAttribute("classname") === file);
          assert(unseen.delete(JSON.stringify([file, test.getAttribute("name")])), "Unexpected or repeated test");
        }
        assert.equal(suite.getAttribute("tests"), String(suite.children.length));
        times.set(file, ms);
        shardMs += ms;
      }
      assert.equal(root.getAttribute("tests"), String(before - unseen.size));
      assert(Number.isSafeInteger(shardMs), "Invalid shard duration");
      originalMs.push(shardMs);
      for (const node of [root, ...root.children]) {
        assert(node.getAttribute("failures") === "0" && node.getAttribute("errors") === "0", "Failed report");
      }
    } finally {
      dom.window.close();
    }
  }
  assert.equal(unseen.size, 0, "Timing source omitted tests");
  return { times, originalMs };
}

function verify(shards, expected) {
  assert(archivedWidths.includes(shards.length), "Wrong shard count");
  const unseen = new Set(expected.files);
  for (const files of shards) {
    assert(Array.isArray(files) && files.length > 0, "Empty shard");
    for (const file of files) assert(unseen.delete(file), "Unexpected or repeated spec");
  }
  assert.equal(unseen.size, 0, "Plan omitted specs");
}

export function createPlan(list, reports) {
  const expected = inventory(list);
  const { times } = measurements(reports, expected, reports.length);
  const shards = Array.from({ length: reports.length }, () => []);
  const workMs = shards.map(() => 0);
  const files = [...expected.files].sort().sort((a, b) => times.get(b) - times.get(a));
  for (const [i, file] of files.entries()) {
    const index = i < shards.length ? i : workMs.indexOf(Math.min(...workMs));
    shards[index].push(file);
    workMs[index] += times.get(file);
  }
  verify(shards, expected);
  const sourceHashes = reports.map(digest).sort();
  return JSON.stringify({ inventoryHash: expected.inventoryHash, sourceHashes, workMs, shards }) + "\n";
}

function checkedPlan(expected, snapshot, sha) {
  assert.equal(digest(snapshot), sha, "Plan digest mismatch");
  const { inventoryHash, sourceHashes, shards } = JSON.parse(snapshot);
  assert.equal(inventoryHash, expected.inventoryHash, "Test inventory changed");
  verify(shards, expected);
  assert(Array.isArray(sourceHashes) && sourceHashes.length === shards.length && sourceHashes.every(h => /^[0-9a-f]{64}$/.test(h)), "Invalid training evidence");
  return { shards, sourceHashes };
}

export function replay(list, snapshot, sha, reports) {
  const expected = inventory(list);
  const { shards, sourceHashes } = checkedPlan(expected, snapshot, sha);
  assert(reports.every((report) => !sourceHashes.includes(digest(report))), "Reuse of training report");
  const { times, originalMs } = measurements(reports, expected, shards.length);
  const proposedMs = shards.map((files) => files.reduce((sum, file) => sum + times.get(file), 0));
  return { originalMs, proposedMs, heaviestDeltaMs: Math.max(...proposedMs) - Math.max(...originalMs) };
}

export function assertSelection(full, files, selected) {
  const wanted = new Set(files.trim().split("\n"));
  const expected = [...inventory(full).tests].filter(key => wanted.has(JSON.parse(key)[0]));
  const actual = inventory(selected);
  assert.deepEqual(actual.files, wanted, "Playwright selected different files");
  assert.deepEqual(actual.tests, new Set(expected), "Playwright selected different tests");
  return actual.tests.size;
}

export function readShard(list, snapshot, sha, number) {
  const { shards } = checkedPlan(inventory(list), snapshot, sha);
  assert(Number.isInteger(number) && number >= 1 && number <= shards.length, "Invalid shard");
  return shards[number - 1].join("\n") + "\n";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, source, ...args] = process.argv.slice(2);
  const read = (path) => readFileSync(path, "utf8");
  if (command === "plan") process.stdout.write(createPlan(read(source), args.map(read)));
  else if (command === "shard" && args.length === 3) {
    process.stdout.write(readShard(read(source), read(args[0]), args[1], Number(args[2])));
  } else if (command === "replay") {
    console.log(JSON.stringify(replay(read(source), read(args[0]), args[1], args.slice(2).map(read))));
  } else throw new Error("Expected plan LIST XML..., shard LIST PLAN SHA256 NUMBER, or replay LIST PLAN SHA256 XML...");
}

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { JSDOM } from "jsdom";

function milliseconds(text) {
  assert(/^\d+(\.\d+)?$/.test(text), "Invalid duration");
  const ms = Number(text) * 1000;
  assert(Number.isSafeInteger(Math.round(ms)), "Invalid duration");
  return ms;
}

function parseReport(job, name, xml) {
  assert(!/<!DOCTYPE/i.test(xml), "Unexpected XML document type");
  const dom = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const root = dom.window.document.documentElement;
    assert(root.nodeName === "testsuites", "Expected JUnit testsuites");
    const vitest = name.startsWith("vitest-");
    const native = name.startsWith("playwright-native-3g-");
    const rows = [];
    for (const suite of root.children) {
      const path = suite.getAttribute("name");
      assert(suite.nodeName === "testsuite" && path && !path.includes("..") && /^(?:[\w.-]+\/)*[\w.-]+\.(test|spec)\.tsx?$/.test(path), "Unexpected suite");
      const project = vitest ? "vitest" : suite.getAttribute("hostname") || "chromium";
      assert(/^(?:chromium|vitest|mobile-[\w-]+|webkit-[\w-]+)$/.test(project), "Unexpected project");
      const dir = job.startsWith("playwright-payment") || project === "webkit-cln-006-payment" ? "e2e-payment"
        : job === "playwright-mobile" ? "e2e-mobile" : job === "playwright-google" ? "e2e-google" : "e2e";
      const file = vitest ? path : dir + "/" + path;
      const cases = suite.getElementsByTagName("testcase");
      assert(suite.getAttribute("tests") === String(cases.length), "Incomplete suite");
      let position = 0;
      for (const test of cases) {
        const name = test.getAttribute("name");
        assert(name && test.getAttribute("classname") === path, "Unexpected test identity");
        const prefix = "[" + project + "] ";
        const title = !vitest && name.startsWith(prefix) ? name.slice(prefix.length) : name;
        const id = createHash("sha256").update(JSON.stringify([file, title])).digest("hex").slice(0, 16);
        const skipped = test.getElementsByTagName("skipped").length > 0;
        const failed = test.getElementsByTagName("failure").length > 0 || test.getElementsByTagName("error").length > 0;
        const ms = skipped ? 0 : milliseconds(test.getAttribute("time"));
        rows.push({ job, project, file, id, position: ++position, skipped, failed, ms });
      }
    }
    assert(rows.length && root.getAttribute("tests") === String(rows.length), "Incomplete report");
    const pass = vitest ? "vitest" : native ? "native-3g" : "playwright";
    const start = Date.parse(root.firstElementChild.getAttribute("timestamp"));
    return { job, pass, start, reportMs: Math.round(milliseconds(root.getAttribute("time"))), rows };
  } finally {
    dom.window.close();
  }
}

function counts(rows) {
  return {
    executed: rows.reduce((n, row) => n + row.executed, 0),
    skipped: rows.reduce((n, row) => n + row.skipped, 0),
    failed: rows.reduce((n, row) => n + row.failed, 0),
  };
}

function summarize(rows, limit) {
  const executed = rows.filter(row => !row.skipped);
  const testMs = rows => Math.round(rows.reduce((total, row) => total + row.ms, 0));
  const byTime = (a, b) => b.testMs - a.testMs;
  const files = [...Map.groupBy(executed, row => row.file)].map(([file, tests]) =>
    ({ file, executed: tests.length, testMs: testMs(tests) }));
  const cases = executed.map(({ file, project, id, position, ms }) => ({ file, project, id, position, testMs: Math.round(ms) }));
  return {
    executed: executed.length, skipped: rows.length - executed.length, failed: executed.filter(row => row.failed).length,
    testMs: testMs(executed), slowFiles: files.sort(byTime).slice(0, limit), slowCases: cases.sort(byTime).slice(0, limit),
  };
}

function overlaps(rows) {
  const result = { skippedOnly: 0, executedOnceWithSkips: {}, repeatedWithinReport: 0,
    crossProject: 0, nativeAndOrdinary: 0, sameProject: [] };
  for (const group of Map.groupBy(rows, row => row.id).values()) {
    if (group.length < 2) continue;
    const executed = group.filter(row => !row.skipped);
    if (!executed.length) result.skippedOnly++;
    if (executed.length === 1) {
      const { job, pass } = executed[0];
      const key = pass === "native-3g" ? pass : job;
      result.executedOnceWithSkips[key] = (result.executedOnceWithSkips[key] ?? 0) + 1;
    }
    const projects = Map.groupBy(executed, row => row.project);
    if (projects.size > 1) result.crossProject++;
    for (const cases of projects.values()) {
      const modes = Map.groupBy(cases, row => row.pass === "native-3g");
      if (modes.size > 1) result.nativeAndOrdinary++;
      for (const tests of modes.values()) {
        const reports = new Set(tests.map(row => row.report));
        if (reports.size < tests.length) result.repeatedWithinReport++;
        if (reports.size > 1) {
          const { file, project, id } = tests[0];
          const occurrences = tests.map(({ job, pass, position, ms }) => ({ job, pass, position, testMs: Math.round(ms) }));
          result.sameProject.push({ file, project, id, occurrences });
        }
      }
    }
  }
  return result;
}

export async function profileJunit(artifacts, { all = false } = {}) {
  const reports = [];
  for (const [job, buffer] of artifacts) {
    assert(/^(?:vitest-(?:db|unit-\d+)|playwright-(?:payment(?:-\d+)?|shard-\d+|google|mobile|storage-photos|webkit))$/.test(job), "Unexpected artifact");
    const zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
    const entries = zip.file(/\.xml$/);
    assert(entries.length, "No XML in artifact");
    const batch = [];
    for (const entry of entries) {
      assert(/^(?:playwright-(?:native-3g-shard-)?\d+|vitest-(?:unit|db))\.xml$/.test(entry.unsafeOriginalName), "Unexpected report path");
      batch.push(parseReport(job, entry.name, await entry.async("string")));
    }
    if (job === "playwright-shard-1") {
      const base = batch.filter(r => r.pass === "playwright").sort((a, b) => a.start - b.start);
      if (base.length === 2 && base[0].start < base[1].start) base[1].pass = "exclusive";
    }
    reports.push(...batch);
  }
  assert(reports.length, "No JUnit artifacts");
  const profile = reports.map(({ job, pass, reportMs, rows }, report) => {
    for (const row of rows) Object.assign(row, { pass, report });
    return { job, pass, reportMs, ...summarize(rows, all ? rows.length : 5) };
  });
  return { totals: counts(profile), reports: profile, overlaps: overlaps(reports.flatMap(r => r.rows)) };
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const dir = process.argv[2];
    const all = process.argv[3] === "--all";
    assert(dir && process.argv.length === (all ? 4 : 3));
    const names = readdirSync(dir).filter(name => /^junit-.*\.zip$/.test(name)).sort();
    const artifacts = names.map(name => [name.slice(6, -4), readFileSync(join(dir, name))]);
    console.log(JSON.stringify(await profileJunit(artifacts, { all }), null, 2));
  } catch {
    // Security: XML parser errors may contain private text from the input.
    console.error("Expected a directory of intact Hone junit-*.zip artifacts from one run.");
    process.exitCode = 1;
  }
}

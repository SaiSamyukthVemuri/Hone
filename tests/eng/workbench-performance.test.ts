import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
// @ts-expect-error - local .mjs utility has no type declarations
import { doctor, doctorFindings } from "../../scripts/eng/workbench/doctor.mjs";
// @ts-expect-error - local .mjs utility has no type declarations
import { performance as inspectTrace } from "../../scripts/eng/workbench/performance.mjs";

const root = mkdtempSync(join(tmpdir(), "hone-trace-"));
function file(value: unknown, name = "trace.json") {
  const path = join(root, name);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  writeFileSync(path, name.endsWith(".gz") ? gzipSync(text) : text);
  return path;
}
afterAll(() => rmSync(root, { recursive: true, force: true }));

function event(interactionId: number, overrides: object = {}) {
  return {
    name: "EventTiming", ph: "b", pid: 1,
    args: { data: {
      interactionId, type: "click", frame: "private-frame-name", nodeId: 123,
      duration: 100, timeStamp: 1000, processingStart: 1003, processingEnd: 1095, ...overrides,
    } },
  };
}

describe("DevTools EventTiming", () => {
  it("groups events by renderer, frame and interaction, attributing the slowest paint only once", () => {
    const traceEvents = [
      event(1, { type: "pointerup", processingEnd: 1004 }),
      event(1, { processingStart: 1005 }),
      event(1, { type: "pointerdown", timeStamp: 940, duration: 30, processingStart: 941, processingEnd: 942 }),
      event(1, { frame: "another-frame", duration: 99.999 }),
      { ...event(1, { duration: 97 }), pid: 2 },
      event(0, { duration: 700 }),
      { name: "EventTiming", ph: "e" },
      { name: "ResourceSendRequest", args: { url: "private-url" } },
    ];
    const result = inspectTrace(file({ traceEvents }, "trace.gz"));
    expect(result).toMatchObject({ interactions: 3, p95Ms: 100, misses: 1, budgetMs: 100, server: null });
    expect(result.slowest[0]).toEqual({
      type: "click", durationMs: 100, atMs: 1000, inputDelayMs: 3, processingMs: 92, presentationMs: 5,
    });
    expect(JSON.stringify(result)).not.toMatch(/private|nodeId|frame/);
  });

  it("uses nearest-rank p95 and counts every miss separately", () => {
    const events = Array.from({ length: 20 }, (_, i) => event(i + 1, { duration: i ? 96 : 100 }));
    expect(inspectTrace(file(events))).toMatchObject({ p95Ms: 96, misses: 1, interactions: 20 });
  });

  it("rejects empty, unsupported, malformed and impossible timing data", () => {
    for (const bad of [{}, [], [event(0)], [event(3, { duration: -3 })],
      [event(3, { processingStart: 998 })], [event(3, { processingEnd: 1111 })],
      [event(3, { duration: "100" })], [event(3, { interactionId: "id" })]]) {
      expect(() => inspectTrace(file(bad))).toThrow();
    }
    expect(() => inspectTrace(file([event(4), event(5, { duration: -3 })]))).toThrow();
    expect(() => inspectTrace(file("private-input"))).toThrow("Invalid timing JSON.");
  });

  it("keeps server confirmations separate and never counts an unconfirmed save as a success", () => {
    const trace = file([event(1, { duration: 97 })]);
    const spans = ["ok", "threw", "unconfirmed"].map((outcome, i) =>
      ({ span: "session-start.confirmation", duration_ms: 150 + i, outcome }));
    const row = { event: "perf_route_timing", spans, span_count: spans.length, dropped_spans: 0 };
    const result = inspectTrace(trace, file(row, "server.jsonl"));
    expect(result).toMatchObject({ p95Ms: 97, misses: 0, server: [{
      span: "session-start.confirmation", confirmed: 1, threw: 1, unconfirmed: 1, p95Ms: 150, misses: 1,
    }] });
    for (const invalid of [{ ...row, dropped_spans: 1 }, { ...row, span_count: 12 },
      { ...row, spans: [{ ...spans[0], outcome: "unknown" }], span_count: 1 }]) {
      expect(() => inspectTrace(trace, file(invalid, "server.jsonl"))).toThrow();
    }
  });
});

describe("React Doctor advisory results", () => {
  const path = "components/entry-row.tsx";
  const paths = new Set([path]);
  const diagnostic = {
    code: "react-doctor(no-effect-chain)", message: "Extra render", filename: path, labels: [{ span: { line: 6 } }],
  };
  const report = { diagnostics: [diagnostic], number_of_files: 1, number_of_rules: 12 };

  it("returns locations and rule messages", () => {
    expect(doctorFindings(report, paths)).toEqual([{ path, line: 6, rule: "no-effect-chain", message: "Extra render" }]);
  });

  it("rejects incomplete coverage, bad results and out-of-scope paths", () => {
    expect(() => doctor(["../invalid.ts"])).toThrow();
    for (const bad of [{ number_of_rules: 11 }, { number_of_files: 0 }, { diagnostics: null },
      { diagnostics: [{ ...diagnostic, filename: "another.ts" }] },
      { diagnostics: [{ ...diagnostic, code: "unknown-rule" }] }]) {
      expect(() => doctorFindings({ ...report, ...bad }, paths)).toThrow();
    }
  });
});

const folder = resolve("scripts/eng/workbench");
it.runIf(existsSync(join(folder, "node_modules/.bin/oxlint")))("finds only the eager state initializer with the installed React Doctor plugin", () => {
  mkdirSync(join(root, "components"), { recursive: true });
  const component = (value: string) => [
    'import { useState } from "react";',
    'function measure() { return Date.now() }',
    'export function Demo() { const [ms] = useState(' + value + '); return <span>{ms}</span> }',
  ].join("\n");
  writeFileSync(join(root, "components/Eager.tsx"), component("measure()"));
  writeFileSync(join(root, "components/Lazy.tsx"), component("() => measure()"));
  const url = pathToFileURL(join(folder, "doctor.mjs")).href;
  const script = [
    "import { doctor } from " + JSON.stringify(url) + ";",
    'console.log(JSON.stringify(doctor(["components/Eager.tsx", "components/Lazy.tsx"])))',
  ].join("\n");
  const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script],
    { cwd: root, encoding: "utf8", timeout: 30_000 }));
  expect(result).toMatchObject({
    scanned: 2, findings: [{ path: "components/Eager.tsx", rule: "rerender-lazy-state-init", line: 3 }],
  });
}, 35_000);

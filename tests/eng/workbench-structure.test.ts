import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error - Node CLI module without type declarations
import { reportArchitecture } from "../../scripts/eng/workbench/architecture.mjs";
// @ts-expect-error - Node CLI module without type declarations
import { reportPatterns } from "../../scripts/eng/workbench/patterns.mjs";
// @ts-expect-error - Node CLI module without type declarations
import { sourceFiles } from "../../scripts/eng/workbench/rules/source.mjs";

const folder = resolve("scripts/eng/workbench");
const source = "lib/charting/visit-summary.ts";
const target = "lib/billing/cad-amount.ts";
const rule = { name: "clinical-to-payments" };
const graph = {
  modules: [{ source, dependencies: [] }, { source: target, dependencies: [] }],
  summary: { violations: [{ from: source, to: target, rule }] },
};

describe("Hone source checks", () => {
  it("deduplicates paths and refuses non-source, missing and escaping paths", () => {
    expect(sourceFiles([source, source])).toEqual([source]);
    for (const file of ["/tmp/x.ts", "app/../lib/ops.ts", "tests/t.ts", "lib/fake-absent.ts", "lib/README.md"]) {
      expect(() => sourceFiles([file])).toThrow();
    }
  });

  it("reports only requested importers even when their dependencies are also scanned", () => {
    expect(reportArchitecture([source], graph).findings).toEqual([
      { path: source, rule: rule.name, message: expect.stringContaining(target) },
    ]);
    expect(reportArchitecture([target], graph).findings).toEqual([]);
  });

  it("rejects missing coverage and broken aliases", () => {
    expect(() => reportArchitecture(["app/lost.ts"], graph)).toThrow(/missed/);
    const dependencies = [{ module: "@/lib/missing", couldNotResolve: true }];
    expect(() => reportArchitecture([source], { ...graph, modules: [{ source, dependencies }] })).toThrow(/Unresolved/);
    expect(() => reportPatterns([source], { data: [], stderr: "scannedFileCount=0,effectiveRuleCount=6" })).toThrow(/Incomplete/);
    expect(() => reportPatterns([source], { data: [], stderr: "scannedFileCount=1,effectiveRuleCount=0" })).toThrow(/Incomplete/);
  });

  it("retains one-based locations without printing excerpts", () => {
    const stderr = "scannedFileCount=1,effectiveRuleCount=6";
    const item = { file: source, ruleId: "formatter-per-row-TypeScript", range: { start: { line: 2 } }, text: "sample raw content" };
    const { findings } = reportPatterns([source], { data: [item], stderr });
    expect(findings).toEqual([{ path: source, rule: "formatter-per-row", line: 3, message: expect.any(String) }]);
    expect(() => reportPatterns([target], { data: [item], stderr })).toThrow(/Unexpected/);
  });
});

const installed = ["depcruise", "ast-grep"].every(tool => existsSync(join(folder, "node_modules/.bin", tool)));

it.runIf(installed)("recognizes real import boundaries and code patterns in a synthetic checkout", () => {
  const cwd = mkdtempSync(join(tmpdir(), "hone-structure-"));
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  try {
    write("tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@/*": ["./*"] } } }));
    write("app/view.ts", "export const routeValue = 1");
    write("lib/booking/rules.ts", 'import { routeValue } from "@/app/view"; import { chart } from "../charting/view"; export const policy = chart + routeValue;');
    write("lib/charting/view.ts", 'import { fee } from "@/lib/billing/charge"; export const chart = fee;');
    write("lib/billing/charge.ts", 'import { note } from "../clinical-notes/note"; export const fee = note;');
    write("lib/clinical-notes/note.ts", "export const note = 1");
    write("lib/charting/types.ts", 'import type { Fee } from "@/lib/billing/charge"; export type Amount = Fee;');
    write("lib/calendar/days.ts", "const today = new Date().toISOString().slice(0, 10)");
    write("components/list.tsx", 'const prices = rows.map(n => new Intl.NumberFormat("en").format(n));\nconst cents = Math.round(parseFloat(text) * 100);');
    write("components/clean.tsx", [
      "const day = todayInTz(zone);",
      "const money = parseCadAmountToCents(text, limit);",
      "const formatter = new Intl.NumberFormat('en');",
      "const rows = items.map(n => formatter.format(n));",
      "// Math.round(parseFloat(text) * 100)",
    ].join("\n"));
    const moduleUrl = (name: string) => JSON.stringify(pathToFileURL(join(folder, name + ".mjs")).href);
    const script = [
      "import { architecture } from " + moduleUrl("architecture") + ";",
      "import { patterns } from " + moduleUrl("patterns") + ";",
      "console.log(JSON.stringify([architecture([]), patterns([])]))",
    ].join("\n");
    const [boundaries, patterns] = JSON.parse(execFileSync(
      process.execPath, ["--input-type=module", "-e", script], { cwd, encoding: "utf8", timeout: 30_000 },
    ));
    const names = (result: { findings: { rule: string }[] }) => result.findings.map(entry => entry.rule).sort();
    expect(boundaries.scanned).toEqual(9);
    expect(names(boundaries)).toEqual(["booking-to-clinical", "clinical-to-payments", "domain-to-route", "payments-to-clinical"]);
    expect(patterns.scanned).toEqual(9);
    expect(names(patterns)).toEqual(["formatter-per-row", "studio-today", "typed-amount-cents"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 35_000);

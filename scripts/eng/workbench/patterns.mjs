import { sourceFiles } from "./rules/source.mjs";
import { runTool } from "./rules/run-tool.mjs";

const rules = [
  {
    id: "studio-today",
    files: ["**/appointments/**", "**/calendar/**", "**/dashboard/**", "**/booking/**", "**/availability/**", "**/sessions/**"],
    message: "UTC midnight can change the studio day early or late. Check todayInTz from lib/booking/tz.",
    rule: { pattern: "new Date().toISOString().slice(0, 10)" },
  },
  {
    id: "typed-amount-cents",
    message: "Check full-input decimal validation and integer rounding. CAD checkout has parseCadAmountToCents.",
    rule: {
      any: [
        { pattern: "Math.round(Number.parseFloat($TEXT) * 100)" },
        { pattern: "Math.round(parseFloat($TEXT) * 100)" },
      ],
    },
  },
  {
    id: "formatter-per-row",
    message: "Reuse the formatter outside map when locale, timezone and options are constant across rows.",
    rule: {
      all: [
        { any: [{ pattern: "new Intl.DateTimeFormat($$$A)" }, { pattern: "new Intl.NumberFormat($$$A)" }] },
        { inside: { pattern: "$ROWS.map($$$ARGS)", stopBy: "end" } },
      ],
    },
  },
];

const checks = rules.flatMap(rule => ["TypeScript", "Tsx"].map(language =>
  ({ ...rule, id: rule.id + "-" + language, language, severity: "warning" })
));
const byId = new Map(checks.map(check => [check.id, check]));
const inline = checks.map(check => JSON.stringify(check)).join("\n---\n");

export function patterns(paths) {
  const files = sourceFiles(paths);
  const output = runTool("ast-grep", [
    "scan", "--threads", "2", "--inspect", "summary", "--json=compact", "--inline-rules", inline, ...files,
  ]);
  return reportPatterns(files, output);
}

export function reportPatterns(files, { data, stderr }) {
  const scanned = Number(/scannedFileCount=(\d+)/.exec(stderr)?.[1]);
  const effective = Number(/effectiveRuleCount=(\d+)/.exec(stderr)?.[1]);
  if (scanned !== files.length || effective !== checks.length) {
    throw new Error("Incomplete ast-grep file or rule coverage");
  }
  const selected = new Set(files);
  const findings = data.map(match => {
    const check = byId.get(match.ruleId);
    const line = match.range?.start?.line;
    if (!check || !selected.has(match.file) || !Number.isSafeInteger(line) || line < 0) {
      throw new Error("Unexpected ast-grep result");
    }
    const rule = check.id.slice(0, -(check.language.length + 1));
    return { path: match.file, line: line + 1, rule, message: check.message };
  }).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  return { tool: "ast-grep", scanned, findings };
}

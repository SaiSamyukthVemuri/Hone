import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestError, TestResult, TestStep } from "@playwright/test/reporter";

import { describeStep, describeValue, oneLine, secretValues, STRUCTURED } from "./failure-redaction";

export const SUMMARY_FILE = "failure-summary.md";
const MAX_DETAILED = 10;

// The switches that decide which tests or features a run has. Without them the command would skip the test and look like a pass.
const RUN_SWITCHES = [
  "HONE_E2E_WEBKIT",
  "HONE_E2E_FAKE_RESEND",
  "HONE_E2E_FAKE_RESEND_MODE",
  "HONE_SYNTHETIC_MACHINE_PROFILE",
  "HONE_CLIENT_PORTRAIT_ENABLED",
  "HONE_DASHBOARD_DISMISSALS_ENABLED",
  "HONE_DASHBOARD_UNPAID_ENABLED",
  "HONE_REIMBURSEMENT_RECEIPT_ENABLED",
  "HONE_PLATFORM_FEE",
  "HONE_BOOKS_STRIPE_FEES",
  "HONE_PERF_TIMING",
  "HONE_CONSENT_REQUEST_EMAIL_ENABLED",
  "HONE_SELF_SERVE_CHECKOUT_ENABLED",
  "HONE_E2E_PAID_SIGNUP_STRIPE_TEST",
  "CAL_LAYOUT_E2E",
  "CAL_OWN_FIRST_E2E",
  "MULTI_PRACTITIONER_JOURNEY_E2E",
  "HON48_TIMING_E2E",
  "HON8_REAL_PATH",
  "HON8_IPAD",
  "HON8_ALL_MODES",
];
const SWITCH_VALUE = /^(?:1|true|success|reject|throw|failonce|hold)$/;

// Checks that print no Expected line, because the name of the check already says it.
const EXPECTED_BY_NAME: Record<string, string> = {
  toBeTruthy: "a truthy value",
  toBeFalsy: "a falsy value",
  toBeNull: "null",
  toBeDefined: "a defined value",
  toBeUndefined: "undefined",
  toBeNaN: "NaN",
  toThrow: "a thrown error",
  toBeOK: "a successful response",
};
const CHECK = /^expect(?:\.\w+)*\(.*?\)(?:\.(?:resolves|rejects))?(\.not)?\.(\w+)\(/;
const TIMEOUT = /\btimeout of \d+ms exceeded/;
const NOT_REPORTED = "not reported";

const code = (text: string) => "\x60" + text.replaceAll("\x60", "'") + "\x60";
const shellWord = (word: string) => (/^[\w@%+=:,./-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'");
const plain = (error: TestError) => stripVTControlCharacters(error.message ?? error.value ?? "").split(/\n\s*(?:Call log|Response text):/i)[0];
const firstLine = (text: string) => (text.split("\n").find((l) => l.trim()) ?? "").trim().replace(/^Error: /, "");

function git(root: string, ...args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function pullRequestHead(eventPath: string | undefined): string {
  try {
    const sha: unknown = eventPath ? JSON.parse(readFileSync(eventPath, "utf8")).pull_request?.head?.sha : "";
    return typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha) ? sha : "";
  } catch {
    return "";
  }
}

export function describeCommit(root: string, eventPath = process.env.GITHUB_EVENT_PATH): string {
  const sha = git(root, "rev-parse", "HEAD");
  if (!sha) return "unknown (git could not be read)";
  const head = pullRequestHead(eventPath);
  const merged = head && head !== sha ? " (test merge of pull request commit " + code(head) + ")" : "";
  const dirty = git(root, "status", "--porcelain", "--untracked-files=no") ? " with uncommitted changes" : "";
  return code(sha) + merged + dirty;
}

function errorSteps(steps: TestStep[]): TestStep[] {
  return steps.flatMap((step) => [...(step.error ? [step] : []), ...errorSteps(step.steps)]);
}

type Failure = { error?: TestError; step?: TestStep; others: number };

/**
 * The one error the entry is about, with its own step, so a step is never shown with another error's result.
 * A step that failed inside a caught error also carries an error, so the step must match the error the test reported.
 */
export function mainFailure(result: Pick<TestResult, "errors" | "steps">): Failure {
  const all = errorSteps(result.steps);
  const beforeCleanUp = errorSteps(result.steps.filter((step) => step.title !== "After Hooks" && step.title !== "Worker Cleanup"));
  const stepOf = (error: TestError, steps: TestStep[]) => steps.filter((step) => step.error && plain(step.error) === plain(error)).at(-1);
  const [first, ...rest] = result.errors;
  if (!first) return { others: 0 };
  const step = stepOf(first, beforeCleanUp) ?? stepOf(first, all);
  if (!step && TIMEOUT.test(plain(first))) {
    const interrupted = rest.find((error) => stepOf(error, beforeCleanUp) || TIMEOUT.test(plain(error)));
    if (interrupted) {
      const named = TIMEOUT.test(plain(interrupted)) ? 1 : 0;
      return { error: interrupted, step: stepOf(interrupted, beforeCleanUp) ?? stepOf(interrupted, all), others: rest.length - named };
    }
  }
  return { error: first, step, others: rest.length };
}

function stepTrail(step: TestStep, secrets: string[]): string {
  const trail = [describeStep(step.title, secrets)];
  for (let up = step.parent; up; up = up.parent) {
    if (up.category === "test.step" || up.category === "hook") trail.unshift(describeStep(up.title, secrets));
  }
  return trail.join(" > ");
}

const LABEL = /^\s*(Expected|Received)([^:]*):(.*)$/;

function valueOf(line: string, secrets: string[]): string {
  const [, , label, value] = LABEL.exec(line) ?? [];
  const cut = /^\s*"/.test(value) && !/"\s*$/.test(value) ? " (first line only)" : "";
  return (label?.trim() ? label.trim() + " " : "") + describeValue(value ?? "", secrets) + cut;
}

/** The author's sentence says what should be true. It is only ever the check, never the actual result. */
export function explain(error: TestError | undefined, step: string, secrets: string[]): { check?: string; expected: string; actual: string } {
  const lines = (error ? plain(error) : "").replace(/^Error: /, "").split("\n");
  const start = lines.findIndex((l) => CHECK.test(l));
  const body = lines.slice(start + 1);
  const labelled = (name: string) => body.filter((l) => LABEL.exec(l)?.[1] === name);
  const labelOf = (line: string) => LABEL.exec(line)?.[2].trim();
  const received = labelled("Received").find((l) => labelOf(l) !== "difference");
  const expected = labelled("Expected").find((l) => received && labelOf(l) === labelOf(received)) ?? labelled("Expected")[0];
  const missing = /^- Expected\s+- (\d+)/m.exec(body.join("\n"))?.[1];
  const unexpected = /^\+ Received\s+\+ (\d+)/m.exec(body.join("\n"))?.[1];

  if (start < 0 && !expected && !missing) {
    return {
      expected: step ? "this step to finish: " + step : "the test to finish",
      actual: describeValue(firstLine(lines.join("\n")), secrets) || "no error message was reported",
    };
  }

  const [, not, name] = CHECK.exec(lines[start] ?? "") ?? [];
  const sentence = firstLine(lines.slice(0, start < 0 ? 1 : start).join("\n"));
  const reason = body.find((l) => /^(?:Error|Error message|Matcher error): |^Received (?:function|promise) /.test(l))?.replace(/^(?:Error message|Matcher error|Error):\s*/, "");
  return {
    check: sentence ? describeValue(sentence, secrets) : undefined,
    expected: expected
      ? valueOf(expected, secrets)
      : missing
        ? STRUCTURED + " (lines missing: " + missing + ")"
        : (not ? "not " : "") + (EXPECTED_BY_NAME[name] ?? name + " to pass"),
    actual: received
      ? valueOf(received, secrets)
      : unexpected
        ? STRUCTURED + " (lines not expected: " + unexpected + ")"
        : reason
          ? describeValue(reason, secrets)
          : not && expected
            ? "a match for the value it must not be"
            : NOT_REPORTED,
  };
}

function describeRunError(error: TestError, secrets: string[]): string {
  const why = explain(error, "", secrets);
  return why.check ? why.check + ": expected " + why.expected + ", got " + why.actual : describeValue(firstLine(plain(error)), secrets);
}

function pngSize(file: string): string {
  const head = Buffer.alloc(24);
  try {
    const fd = openSync(file, "r");
    try {
      readSync(fd, head, 0, 24, 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
  return head.toString("latin1", 1, 4) === "PNG" ? head.readUInt32BE(16) + " x " + head.readUInt32BE(20) + " px" : "";
}

export function describeDevice(test: Pick<TestCase, "parent">): string {
  const project = test.parent.project();
  const use = project?.use;
  const browser = use?.browserName ?? use?.defaultBrowserType ?? "chromium";
  return [
    browser,
    project?.name ? "project " + code(project.name) : "",
    use?.viewport ? "project screen " + use.viewport.width + " x " + use.viewport.height : "",
    use?.hasTouch ? "touch" : "",
  ].filter(Boolean).join(", ");
}

export function rerunCommand(test: Pick<TestCase, "location" | "parent">, root: string, configFile: string | undefined, env: Record<string, string | undefined> = process.env): string {
  const config = configFile ? path.relative(root, configFile) : "";
  const project = test.parent.project()?.name;
  return [
    ...RUN_SWITCHES.filter((name) =>
      SWITCH_VALUE.test(env[name] ?? "") ||
      ((name === "HONE_PLATFORM_FEE" || name === "HONE_BOOKS_STRIPE_FEES") && env[name] === "on"),
    ).map((name) => name + "=" + env[name]),
    "npx playwright test",
    ...(config && config !== "playwright.config.ts" ? ["--config " + shellWord(config)] : []),
    shellWord(path.relative(root, test.location.file) + ":" + test.location.line),
    ...(project ? ["--project=" + shellWord(project)] : []),
  ].join(" ");
}

export default class FailureSummaryReporter implements Reporter {
  private config?: FullConfig;
  private suite?: Suite;
  private runErrors: TestError[] = [];

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.config = config;
    this.suite = suite;
  }

  onError(error: TestError): void {
    this.runErrors.push(error);
  }

  onEnd(result: Pick<FullResult, "status">): void {
    const config = this.config;
    const outputDir = config?.projects[0]?.outputDir;
    const tests = this.suite?.allTests() ?? [];
    const failed = tests.filter((t) => t.outcome() === "unexpected");
    const flaky = tests.filter((t) => t.outcome() === "flaky");
    if (!config || !outputDir || !(failed.length || flaky.length || this.runErrors.length || result.status === "timedout")) return;

    const root = config.configFile ? path.dirname(config.configFile) : process.cwd();
    const secrets = secretValues(process.env, config.webServer?.env);
    const shown = [...failed, ...flaky];
    const lines = [
      "# Browser test failures",
      "",
      "- Result: " + failed.length + " failed, " + flaky.length + " passed only on a second try" + (result.status === "timedout" ? ". The whole run ran out of time" : ""),
      "- Commit: " + describeCommit(root),
      "- To run a test again, start your own local test database first (docs/engineering/local-db-testing.md).",
      ...this.runErrors.slice(0, MAX_DETAILED).map((e) => "- Error outside a test: " + code(describeRunError(e, secrets))),
      ...shown.slice(0, MAX_DETAILED).flatMap((t, i) => this.entry(t, i + 1, root, config.configFile, secrets)),
    ];
    if (shown.length > MAX_DETAILED) {
      lines.push("", "## " + (shown.length - MAX_DETAILED) + " more", "", ...shown.slice(MAX_DETAILED).map((t) => "- " + code(rerunCommand(t, root, config.configFile))));
    }
    const file = path.join(outputDir, SUMMARY_FILE);
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(file, lines.join("\n") + "\n");
    console.log("\nFailure summary: " + path.relative(process.cwd(), file));
  }

  private entry(test: TestCase, number: number, root: string, configFile: string | undefined, secrets: string[]): string[] {
    const result = test.results.filter((r) => r.status !== test.expectedStatus).at(-1) ?? test.results.at(-1);
    const { error, step, others } = mainFailure(result ?? { errors: [], steps: [] });
    const trail = step ? stepTrail(step, secrets) : "";
    const why = explain(error, trail, secrets);
    const at = step?.location ?? error?.location;
    const pictures = (result?.attachments ?? []).filter((a) => a.path && a.contentType.startsWith("image/"));
    const from = (file: string) => {
      const relative = path.relative(root, file);
      return relative.startsWith("..") ? path.basename(file) : relative;
    };
    return [
      "",
      "## " + number + ". " + code(oneLine(test.titlePath().slice(3).join(" > "), secrets)),
      "",
      ...(test.outcome() === "flaky" ? ["- Passed on a second try, so it did not fail the run. This is the attempt that failed."] : []),
      "- Browser and device: " + describeDevice(test),
      "- Failed step: " + (trail ? code(trail) : NOT_REPORTED) + (at ? " at " + code(from(at.file) + ":" + at.line) : ""),
      ...(why.check ? ["- Check: " + code(why.check)] : []),
      "- Expected: " + code(why.expected),
      "- Actual: " + code(why.actual),
      ...(others ? ["- Other errors in this test: " + others + ", not shown here"] : []),
      "- Screenshot: " + (pictures.map((a) => [code(from(a.path!)), pngSize(a.path!)].filter(Boolean).join(", ")).join("; ") || "none was kept"),
      "- Run it again: " + code(rerunCommand(test, root, configFile)),
    ];
  }
}

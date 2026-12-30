import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect as browserExpect, type PlaywrightTestConfig } from "@playwright/test";
import type { FullConfig, Suite, TestCase, TestError, TestStep } from "@playwright/test/reporter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { describeStep, describeValue, oneLine, redactText, secretValues, STRUCTURED } from "@/e2e/reporters/failure-redaction";
import FailureSummaryReporter, { describeCommit, explain, mainFailure, SUMMARY_FILE } from "@/e2e/reporters/failure-summary";
import { withFailureSummary } from "@/e2e/reporters/with-failure-summary";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

const ROOT = process.cwd();

// Every value here is made up. Built from parts so a secret scanner never mistakes the test for a leak.
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJmYWtlLXVzZXIifQ", "c2lnbmF0dXJlLWZha2UtMTIz"].join(".");
const STRIPE = ["sk", "test", "51FakeFakeFake"].join("_");
const LINK_TOKEN = "q7Zk2Vw9Xr4Tn8Lp3Bc6Yd1H";
const COOKIE = "sb-local-auth-token=chunk0-abc123; hone_studio=fake";
const UUID = "0b1e5c2a-7f43-4c1d-9a86-2f0d3e4b5a69";

function errorFrom(run: () => void): TestError {
  try {
    run();
  } catch (e) {
    return { message: "Error: " + (e as Error).message };
  }
  throw new Error("the check was meant to fail");
}

function step(title: string, over: Partial<TestStep> = {}): TestStep {
  return { title, category: "pw:api", steps: [], ...over } as unknown as TestStep;
}

type Fake = {
  title?: string;
  file?: string;
  line?: number;
  outcome?: ReturnType<TestCase["outcome"]>;
  results?: { status: string; errors: TestError[]; steps?: TestStep[]; attachments?: { name: string; contentType: string; path?: string; body?: Buffer }[] }[];
  project?: Record<string, unknown>;
};

const PHONE = { name: "mobile-iphone", use: { defaultBrowserType: "chromium", viewport: { width: 390, height: 664 }, hasTouch: true } };

function fakeTest(f: Fake): TestCase {
  const project = f.project ?? PHONE;
  return {
    title: f.title ?? "books a visit",
    titlePath: () => ["", String(project.name), "sample.spec.ts", f.title ?? "books a visit"],
    location: { file: path.join(ROOT, f.file ?? "e2e/sample.spec.ts"), line: f.line ?? 12, column: 1 },
    parent: { project: () => project },
    expectedStatus: "passed",
    outcome: () => f.outcome ?? "unexpected",
    results: (f.results ?? []).map((r) => ({ steps: [], attachments: [], ...r })),
  } as unknown as TestCase;
}

describe("redaction", () => {
  it.each([
    ["a sign-in token", "got " + JWT, JWT.split(".")[1]],
    ["a bearer header", "Authorization: Bearer abc.def-ghi", "abc.def-ghi"],
    ["a cookie header", "  - cookie: " + COOKIE, "chunk0-abc123"],
    ["a set-cookie header", "set-cookie: hone=s%3Afake; HttpOnly", "s%3Afake"],
    ["an API key header", "x-api-key: shortkey9", "shortkey9"],
    ["a password", "password=hunter2-fake", "hunter2-fake"],
    ["a quoted JSON secret", '"access_token": "shorty1"', "shorty1"],
    ["a card processor key", "used " + STRIPE, STRIPE],
    ["a private link", "/manage/abc123", "abc123"],
    ["a link query", "http://localhost:3111/book?code=998877", "998877"],
    ["a link fragment", "http://localhost:3111/#access_token=zz9", "zz9"],
    ["a database login", "postgresql://postgres:fakepw@127.0.0.1:54322/postgres", "fakepw"],
    ["a long random value", "value " + LINK_TOKEN, LINK_TOKEN],
    ["an email address", "sent to sample.client@harness.local", "sample.client"],
    ["an email with a random part", "to success+portal-" + UUID + "@harness.local", "success+portal"],
    ["a phone number", "call +1 (555) 555-0100", "555-0100"],
    ["a record id", "client " + UUID, UUID],
  ])("hides %s", (_name, text, secret) => {
    expect(text).toContain(secret);
    expect(oneLine(text)).not.toContain(secret);
  });

  it("hides the value of any secret setting, whatever it looks like", () => {
    const secrets = secretValues({ CRON_SECRET: "plain words here", HOME: "/home/sample-user", STRIPE_ALLOW_LIVE_MODE: "false" }, { APPOINTMENT_SIGNING_SECRET: "dummy-signing" });
    expect(secrets).toEqual(["plain words here", "dummy-signing"]);
    expect(redactText("got plain words here and dummy-signing", secrets)).toBe("got [Redacted] and [Redacted]");
  });

  it("redacts before it shortens, so a cut never leaves half a secret", () => {
    const text = "x ".repeat(115) + LINK_TOKEN;
    expect(oneLine(text)).not.toContain(LINK_TOKEN.slice(0, 6));
  });

  it("keeps the words, dates, times and amounts a person needs", () => {
    for (const text of [
      'getByRole(\'button\', { name: \'Save visit\' })',
      '"2026-12-22"',
      "2026-12-22T10:30:00Z",
      '"Tuesday, December 22 at 10:30 AM"',
      '"$120.00"',
      'getByTestId("dashboard-visit-card-actions-2")',
      "expect(locator).toBeVisible() failed",
    ]) expect(oneLine(text)).toBe(text);
  });

  it.each([
    ["an object", 'Object {'],
    ["a JSON body", '{"client":"Sample Person"}'],
    ["a JSON body as text", '"{\\"client\\":\\"Sample Person\\"}"'],
    ["a form body", '"first=Sample&last=Person"'],
    ["a page", '"<!DOCTYPE html><p>Sample Person</p>"'],
    ["a list", 'Array ['],
  ])("names %s without printing it", (_name, raw) => {
    expect(describeValue(raw)).toBe(STRUCTURED);
  });

  it("cuts a body out of the middle of a message", () => {
    expect(describeValue('save failed: {"note":"Sample note"}')).toBe("save failed: [" + STRUCTURED + "]");
    expect(describeValue("save failed: { note: 'Sample note' }")).toBe("save failed: [" + STRUCTURED + "]");
  });

  it("hides typed text and keeps the field it was typed into", () => {
    expect(describeStep('Fill "Sample "quoted" words" getByLabel(\'Notes\')')).toBe("Fill [typed text hidden] getByLabel('Notes')");
    expect(describeStep('Type "Sample words"')).toBe("Type [typed text hidden]");
    expect(describeStep("Click getByRole('button', { name: 'Save' })")).toBe("Click getByRole('button', { name: 'Save' })");
  });
});

describe("expected and actual, from the real messages Playwright writes", () => {
  it("reads a plain comparison", () => {
    expect(explain(errorFrom(() => browserExpect("Booked").toBe("Cancelled")), "", [])).toEqual({ check: undefined, expected: '"Cancelled"', actual: '"Booked"' });
  });

  it("keeps the author's own sentence", () => {
    expect(explain(errorFrom(() => browserExpect(2, "one visit only").toBe(1)), "", [])).toEqual({ check: "one visit only", expected: "1", actual: "2" });
  });

  it("never prints a compared object, only how much of it differs", () => {
    const error = errorFrom(() => browserExpect({ note: "Sample note", ok: true }).toEqual({ note: "Other note", ok: true }));
    expect(error.message).toContain("Sample note");
    const said = explain(error, "", []);
    expect(said.expected).toBe(STRUCTURED + " (lines missing: 1)");
    expect(said.actual).toBe(STRUCTURED + " (lines not expected: 1)");
  });

  it("says why when an element was never found", () => {
    const message = "Error: expect(locator).toBeVisible() failed\n\nLocator: getByText('Saved')\nExpected: visible\nTimeout: 15000ms\nError: element(s) not found\n\nCall log:\n  - waiting for getByText('Saved')";
    expect(explain({ message }, "", [])).toMatchObject({ expected: "visible", actual: "element(s) not found" });
  });

  it("names the step it was waiting for when the time ran out", () => {
    const error = { message: "Error: locator.click: Test timeout of 120000ms exceeded.\nCall log:\n  - waiting for getByText('Next')" };
    expect(explain(error, "Click getByText('Next')", [])).toEqual({ expected: "this step to finish: Click getByText('Next')", actual: "locator.click: Test timeout of 120000ms exceeded." });
  });

  it("drops the call log, which can carry request headers and cookies", () => {
    const message = "Error: apiRequestContext.post: socket hang up\nCall log:\n  - POST http://localhost:3111/api\n  - cookie: " + COOKIE + "\nExpected: chunk0\nReceived: chunk0";
    const said = JSON.stringify(explain({ message }, "", []));
    expect(said).toContain("socket hang up");
    expect(said).not.toMatch(/cookie|chunk0/);
  });
});

describe("the failed step", () => {
  it("is the step that failed the test, not an earlier one the test handled", () => {
    const handled = step("Click getByText('Optional')", { error: { message: "Error: handled" } });
    const inner = step("Click getByText('Save')", { error: { message: "Error: broke" } });
    const outer = step("save the visit", { category: "test.step", steps: [inner], error: { message: "Error: broke" } });
    expect(mainFailure({ errors: [{ message: "Error: broke" }], steps: [handled, outer, step("After Hooks", { category: "hook", error: { message: "Error: later" } })] }).step).toBe(inner);
  });

  it("is left out rather than guessed when nothing matches", () => {
    const handled = step("Click", { error: { message: "Error: handled" } });
    expect(mainFailure({ errors: [{ message: "Error: other" }], steps: [handled] }).step).toBeUndefined();
  });
});

describe("the commit", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTmpDir("failure-summary-");
  });

  it("is the commit under test, and says when files have changed since", () => {
    const run = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8" }).trim();
    run("init", "-q");
    writeFileSync(path.join(dir, "a"), "1");
    run("add", "a");
    run("commit", "-qm", "one");
    const sha = run("rev-parse", "HEAD");
    expect(describeCommit(dir, "")).toBe("\x60" + sha + "\x60");
    writeFileSync(path.join(dir, "a"), "2");
    expect(describeCommit(dir, "")).toContain("with uncommitted changes");
    const event = path.join(dir, "event.json");
    writeFileSync(event, JSON.stringify({ pull_request: { head: { sha: "a".repeat(40) } } }));
    expect(describeCommit(dir, event)).toContain("test merge of pull request commit \x60" + "a".repeat(40) + "\x60");
    vi.stubEnv("GITHUB_EVENT_PATH", event);
    try {
      expect(describeCommit(dir)).toBe(describeCommit(dir, event));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is unknown, not blank, outside a repository", () => {
    expect(describeCommit(path.join(dir, "missing"), undefined)).toMatch(/^unknown/);
  });
});

describe("the summary file", () => {
  let dir: string;
  beforeEach(() => {
    dir = makeTmpDir("failure-summary-");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function write(tests: TestCase[], opts: { errors?: TestError[]; status?: "failed" | "passed" | "timedout"; configFile?: string; env?: Record<string, string> } = {}): string | null {
    const reporter = new FailureSummaryReporter();
    const config = { projects: [{ outputDir: dir }], configFile: path.join(ROOT, opts.configFile ?? "playwright.config.ts"), webServer: { env: opts.env ?? {} } };
    reporter.onBegin(config as unknown as FullConfig, { allTests: () => tests } as unknown as Suite);
    for (const e of opts.errors ?? []) reporter.onError(e);
    expect(reporter.onEnd({ status: opts.status ?? "failed" }), "the reporter must never change the result").toBeUndefined();
    const file = path.join(dir, SUMMARY_FILE);
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  }

  function png(width: number, height: number): string {
    const file = path.join(dir, "sample-chromium", "test-failed-1.png");
    mkdirSync(path.dirname(file), { recursive: true });
    const head = Buffer.alloc(24);
    head.write("\x89PNG", 0, "latin1");
    head.writeUInt32BE(width, 16);
    head.writeUInt32BE(height, 20);
    writeFileSync(file, head);
    return file;
  }

  it("answers every question about one failure", () => {
    const error = errorFrom(() => browserExpect("Booked").toBe("Cancelled"));
    const failing = step('Expect "toBe"', { category: "expect", error, location: { file: path.join(ROOT, "e2e/sample.spec.ts"), line: 40, column: 3 } });
    const parent = step("cancel the visit", { category: "test.step", steps: [failing], error });
    failing.parent = parent;
    const out = write([fakeTest({ results: [{ status: "failed", errors: [error], steps: [parent], attachments: [{ name: "screenshot", contentType: "image/png", path: png(780, 1328) }] }] })], { configFile: "playwright.mobile.config.ts" })!;
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
    expect(out).toContain("- Result: 1 failed, 0 passed only on a second try");
    expect(out).toContain("- Commit: \x60" + sha + "\x60");
    expect(out).toContain("## 1. \x60books a visit\x60");
    expect(out).toContain("- Browser and device: chromium, project \x60mobile-iphone\x60, project screen 390 x 664, touch");
    expect(out).toContain('- Failed step: \x60cancel the visit > Expect "toBe"\x60 at \x60e2e/sample.spec.ts:40\x60');
    expect(out).toContain('- Expected: \x60"Cancelled"\x60');
    expect(out).toContain('- Actual: \x60"Booked"\x60');
    expect(out).toContain("- Screenshot: \x60test-failed-1.png\x60, 780 x 1328 px");
    expect(out).toContain("- Run it again: \x60npx playwright test --config playwright.mobile.config.ts e2e/sample.spec.ts:12 --project=mobile-iphone\x60");
    expect(out.split("\n").length).toBeLessThan(20);
  });

  it("holds no token, cookie, request body, typed text, private path or trace", () => {
    const error: TestError = {
      message: "Error: apiRequestContext.post: refused for " + JWT + "\nCall log:\n  - cookie: " + COOKIE,
      stack: "at secretStack (/home/sample-user/hone/x.ts:1:1)",
      snippet: "secretSnippet",
    };
    const errors = [error, { message: 'Error: seed failed: {"note":"Sample note"} ' + STRIPE }];
    const out = write(
      [fakeTest({
        title: "opens /manage/" + LINK_TOKEN,
        results: [{
          status: "failed",
          errors,
          steps: [step('Fill "Sample typed words" getByLabel(\'Notes\')', { error })],
          attachments: [
            { name: "request-body", contentType: "application/json", body: Buffer.from("secretBody") },
            { name: "storage", contentType: "application/json", path: "/home/sample-user/storageState.json" },
            { name: "trace", contentType: "application/zip", path: "/home/sample-user/trace.zip" },
            { name: "screenshot", contentType: "image/png", path: "/home/sample-user/shot.png" },
          ],
        }],
      })],
      { errors: [{ message: "Error: global setup used dummy-value-one" }], env: { CRON_SECRET: "dummy-value-one" } },
    )!;
    for (const secret of [...JWT.split("."), "chunk0", "hone_studio", "Sample note", STRIPE, "Sample typed", LINK_TOKEN, "secretStack", "secretSnippet", "secretBody", "storageState", "trace.zip", "sample-user", "dummy-value-one"]) {
      expect(out, secret).not.toContain(secret);
    }
    expect(out).toContain("Fill [typed text hidden] getByLabel('Notes')");
    expect(out).toContain("\x60shot.png\x60");
  });

  it("names the switches the run needs, and nothing else from the environment", () => {
    vi.stubEnv("HONE_E2E_WEBKIT", "1");
    vi.stubEnv("HONE_E2E_FAKE_RESEND_MODE", "something private");
    const out = write([fakeTest({ project: { name: "webkit-hon-62", use: { browserName: "webkit" } }, results: [{ status: "failed", errors: [{ message: "Error: no" }] }] })])!;
    expect(out).toContain("\x60HONE_E2E_WEBKIT=1 npx playwright test e2e/sample.spec.ts:12 --project=webkit-hon-62\x60");
    expect(out).toContain("- Browser and device: webkit, project");
    expect(out).not.toContain("something private");
    expect(out).toContain("- Screenshot: none was kept");
  });

  it("reports the two fee test switches when on, with no free-form values", () => {
    vi.stubEnv("HONE_PLATFORM_FEE", "on");
    vi.stubEnv("HONE_BOOKS_STRIPE_FEES", "on");
    vi.stubEnv("HONE_E2E_FAKE_RESEND_MODE", "on");
    const out = write([fakeTest({ results: [{ status: "failed", errors: [{ message: "Error: no" }] }] })])!;
    expect(out).toContain("HONE_PLATFORM_FEE=on HONE_BOOKS_STRIPE_FEES=on ");
    expect(out).not.toContain("HONE_E2E_FAKE_RESEND_MODE=on");
  });

  it("marks a test that passed on a second try and shows the attempt that failed", () => {
    const out = write([fakeTest({ outcome: "flaky", results: [{ status: "failed", errors: [errorFrom(() => browserExpect(1).toBe(2))] }, { status: "passed", errors: [] }] })], { status: "passed" })!;
    expect(out).toContain("0 failed, 1 passed only on a second try");
    expect(out).toContain("did not fail the run");
    expect(out).toContain("- Actual: \x601\x60");
  });

  const said = (out: string, label: string) => new RegExp("^- " + label + ": (.*)$", "m").exec(out)?.[1].replaceAll("\x60", "");
  const failing = (...errors: TestError[]) => write([fakeTest({ results: [{ status: "failed", errors }] })])!;

  // Each sentence says what should be true, so printing it as the actual result would state the opposite of what happened.
  it.each([
    ["toBeTruthy", () => browserExpect(null, "the appointment was saved").toBeTruthy(), "the appointment was saved", "a truthy value", "null"],
    ["toBeNull", () => browserExpect("still here", "the note is gone").toBeNull(), "the note is gone", "null", '"still here"'],
    ["not.toBeNull", () => browserExpect(null, "the visit exists").not.toBeNull(), "the visit exists", "not null", "null"],
    ["toBeDefined", () => browserExpect(undefined, "a visit was found").toBeDefined(), "a visit was found", "a defined value", "undefined"],
    ["not.toBe", () => browserExpect(5, "the count changed").not.toBe(5), "the count changed", "not 5", "a match for the value it must not be"],
    ["not.toEqual", () => browserExpect({ a: "Sample note" }, "the note changed").not.toEqual({ a: "Sample note" }), "the note changed", "not [" + STRUCTURED + "]", "a match for the value it must not be"],
    ["not.toContain", () => browserExpect("abc cat", "the name is hidden").not.toContain("cat"), "the name is hidden", 'substring not "cat"', 'string "abc cat"'],
    ["not.toThrow", () => browserExpect(() => { throw new Error("boom"); }, "saving works").not.toThrow(), "saving works", "not a thrown error", '"boom"'],
    ["toThrow", () => browserExpect(() => {}, "the save is refused").toThrow(), "the save is refused", "a thrown error", "Received function did not throw"],
    ["toHaveProperty", () => browserExpect({ a: 1 }, "the total is right").toHaveProperty("a", 2), "the total is right", "value 2", "value 1"],
    ["a sentence with a label in it", () => browserExpect(null, "Received: a saved visit").toBeTruthy(), "Received: a saved visit", "a truthy value", "null"],
    ["a sentence that starts with expect", () => browserExpect(2, "expected one visit").toBe(1), "expected one visit", "1", "2"],
  ])("never gives the author's sentence as the actual result: %s", (_name, run, check, expected, actual) => {
    const out = failing(errorFrom(run));
    expect([said(out, "Check"), said(out, "Expected"), said(out, "Actual")]).toEqual([check, expected, actual]);
  });

  it("gives the received value when the check has no sentence", () => {
    const out = failing(errorFrom(() => browserExpect(0).toBeTruthy()));
    expect([said(out, "Check"), said(out, "Expected"), said(out, "Actual")]).toEqual([undefined, "a truthy value", "0"]);
  });

  it("says the result is missing, not the sentence, when Playwright reports none", () => {
    const out = failing({ message: "Error: the save was accepted\n\nexpect(response).toBeOK() failed\n\nResponse text:\nError: private reply" });
    expect(said(out, "Check")).toBe("the save was accepted");
    expect(said(out, "Actual")).toBe("not reported");
    expect(out).not.toContain("private reply");
  });

  it("keeps the first line of an error a helper threw with its own expected and received lines", () => {
    const out = failing({ message: "Error: the ledger does not match\nExpected: 1\nReceived: 2" });
    expect([said(out, "Check"), said(out, "Expected"), said(out, "Actual")]).toEqual(["the ledger does not match", "1", "2"]);
  });

  it("does not give the sentence of a failed setup check as the error", () => {
    const out = write([], { errors: [errorFrom(() => browserExpect(null, "the database is ready").toBeTruthy())] })!;
    expect(said(out, "Error outside a test")).toBe("the database is ready: expected a truthy value, got null");
  });

  it.each([
    [() => browserExpect(43.99999809265137).toBeGreaterThanOrEqual(44), ">= 44", "43.99999809265137"],
    [() => browserExpect(390.40625).toBeLessThanOrEqual(390), "<= 390", "390.40625"],
    [() => browserExpect(390).not.toBeGreaterThan(44), "not > 44", "390"],
    [() => browserExpect(1782123456789).toBe(1782123456000), "1782123456000", "1782123456789"],
  ])("shows a measurement as it is: %s", (run, expected, actual) => {
    const out = failing(errorFrom(run));
    expect([said(out, "Expected"), said(out, "Actual")]).toEqual([expected, actual]);
  });

  it("still hides a phone number in quotes and a secret made of digits", () => {
    expect(said(failing(errorFrom(() => browserExpect("5555550100").toBe("x"))), "Actual")).toBe('"[Redacted]"');
    const out = write([fakeTest({ results: [{ status: "failed", errors: [errorFrom(() => browserExpect(9876543210).toBe(1))] }] })], { env: { SAMPLE_TOKEN: "9876543210" } })!;
    expect(out).not.toContain("9876543210");
  });

  describe("with more than one error in a test", () => {
    const click = { message: "Error: locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for getByText('Save visit')" };
    const late = { message: "Error: the browser contacted another site directly\n\nexpect(received).toEqual(expected) // deep equality\n\nExpected: 0\nReceived: 3" };
    const timeout = { message: "Test timeout of 120000ms exceeded." };
    const after = () => step("After Hooks", { category: "hook", steps: [step('Expect "toEqual"', { category: "expect", error: late })] });
    const entry = (errors: TestError[], steps: TestStep[]) => write([fakeTest({ results: [{ status: "failed", errors, steps }] })])!;

    it("takes the step and the result from the same error, and counts the others", () => {
      const out = entry([click, late], [step("Click getByText('Save visit')", { error: click }), after()]);
      expect(said(out, "Failed step")).toBe("Click getByText('Save visit')");
      expect(said(out, "Check")).toBeUndefined();
      expect(said(out, "Actual")).toBe("locator.click: Timeout 15000ms exceeded.");
      expect(said(out, "Other errors in this test")).toBe("1, not shown here");
    });

    it("passes over the general timeout for the step it interrupted", () => {
      const interrupted = { message: "Error: locator.click: Test timeout of 120000ms exceeded.\nCall log:\n  - waiting" };
      const out = entry([timeout, interrupted], [step("Click getByText('Next')", { error: interrupted })]);
      expect(said(out, "Failed step")).toBe("Click getByText('Next')");
      expect(said(out, "Actual")).toBe("locator.click: Test timeout of 120000ms exceeded.");
      expect(said(out, "Other errors in this test")).toBeUndefined();
    });

    it("keeps the timeout when the only other error came from the clean-up after it", () => {
      const out = entry([timeout, late], [after()]);
      expect(said(out, "Failed step")).toBe("not reported");
      expect(said(out, "Actual")).toBe("Test timeout of 120000ms exceeded.");
      expect(said(out, "Other errors in this test")).toBe("1, not shown here");
    });

    it("still names a clean-up check when that is all that failed", () => {
      const out = entry([late], [after()]);
      expect(said(out, "Failed step")).toContain('Expect "toEqual"');
      expect([said(out, "Expected"), said(out, "Actual")]).toEqual(["0", "3"]);
    });
  });

  it("names every switch that decides which browser tests run", () => {
    // Recording, reusing a build and the live-payment refusal change how a run works, not which tests it has.
    const NOT_TEST_SELECTION = ["HONE_E2E_RECORD", "HONE_E2E_REUSE_BUILD", "STRIPE_ALLOW_LIVE_MODE"];
    const files = execFileSync("git", ["ls-files", "e2e/**/*.ts", "e2e/*.ts", "e2e-payment", "e2e-google", "playwright*.config.ts"], { cwd: ROOT, encoding: "utf8" })
      .split("\n").filter((f) => f.endsWith(".ts") && !f.startsWith("e2e/reporters/"));
    const read = new Set(files.flatMap((f) => [...readFileSync(path.join(ROOT, f), "utf8").matchAll(/(?<=\.skip\(\s*!?\s*)process\.env\.(\w+)|process\.env\.(\w+)\s*[!=]==\s*"(?:1|true)"/g)].map((m) => m[1] ?? m[2])));
    expect(read.size).toBeGreaterThan(10);
    const switches = [...read].filter((name) => !NOT_TEST_SELECTION.includes(name));
    for (const name of switches) vi.stubEnv(name, "1");
    const out = failing({ message: "Error: no" });
    expect(switches.filter((name) => !said(out, "Run it again")!.includes(name + "=1 "))).toEqual([]);
  });

  it("reports a run that broke before any test, and one that ran out of time", () => {
    expect(write([], { errors: [{ message: "Error: the local database is not ready" }] })).toContain("- Error outside a test: \x60the local database is not ready\x60");
    expect(write([], { status: "timedout" })).toContain("The whole run ran out of time");
  });

  it("stays short: ten in detail, then only the command for each of the rest", () => {
    const tests = Array.from({ length: 12 }, (_, i) => fakeTest({ line: i + 1, results: [{ status: "failed", errors: [{ message: "Error: no" }] }] }));
    const out = write(tests)!;
    expect(out.match(/^- Failed step:/gm)).toHaveLength(10);
    expect(out).toContain("## 2 more");
    expect(out).toContain("sample.spec.ts:12 ");
  });

  it("writes nothing when everything passed or was skipped", () => {
    expect(write([fakeTest({ outcome: "expected" }), fakeTest({ outcome: "skipped" })], { status: "passed" })).toBeNull();
  });
});

describe("the Playwright settings", () => {
  it("adds the summary beside the reports already named and changes nothing else", () => {
    const summary = [path.join(ROOT, "e2e/reporters/failure-summary.ts")];
    const base: PlaywrightTestConfig = { retries: 1, workers: 1, reporter: [["list"], ["junit", { outputFile: "x.xml" }]] };
    expect(withFailureSummary(base)).toEqual({ ...base, reporter: [["list"], ["junit", { outputFile: "x.xml" }], summary] });
    expect(withFailureSummary({ reporter: "list" }).reporter).toEqual([["list"], summary]);
  });

  it("is used by every browser test configuration", () => {
    for (const f of ["playwright.config.ts", "playwright.payment.config.ts", "playwright.mobile.config.ts", "playwright.google.config.ts"]) {
      expect(readFileSync(path.join(ROOT, f), "utf8"), f).toMatch(/^export default withFailureSummary\(defineConfig\(\{$/m);
    }
    for (const f of ["playwright.books.config.ts", "playwright.charting.config.ts", "playwright.charting-payment.config.ts"]) {
      expect(readFileSync(path.join(ROOT, f), "utf8"), f).toMatch(/\.\.\.base,/);
    }
  });
});

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BASELINE_REL, compareBaseline, parseTscOutput, serializeBaseline, totals } from "../../scripts/tsc-unchecked-baseline.mjs";

const ROOT = path.resolve(__dirname, "../..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
const hasRecord = (sha: string) => git("ls-tree", "--name-only", sha, "--", BASELINE_REL).trim() !== "";
const recordAt = (sha: string) => JSON.parse(git("show", `${sha}:${BASELINE_REL}`));

const RECORDED = {
  "app/a.tsx": { TS18048: 1, TS2532: 2 },
  "lib/b.ts": { TS2345: 1 },
};

describe("tsc-unchecked-baseline comparison", () => {
  it("passes when every file+code count equals the record", () => {
    expect(compareBaseline(RECORDED, structuredClone(RECORDED))).toEqual({ grew: [], shrank: [], ok: true });
  });

  it("fails when a recorded file+code count rises", () => {
    const current = { ...RECORDED, "app/a.tsx": { TS18048: 1, TS2532: 3 } };
    const result = compareBaseline(RECORDED, current);
    expect(result.ok).toBe(false);
    expect(result.grew).toEqual([{ file: "app/a.tsx", code: "TS2532", recorded: 2, now: 3 }]);
  });

  it("fails on a new error code in an already-recorded file", () => {
    const current = { ...RECORDED, "lib/b.ts": { TS2345: 1, TS2322: 1 } };
    const result = compareBaseline(RECORDED, current);
    expect(result.ok).toBe(false);
    expect(result.grew).toEqual([{ file: "lib/b.ts", code: "TS2322", recorded: 0, now: 1 }]);
  });

  it("fails on a file the record does not list", () => {
    const current = { ...RECORDED, "lib/new.ts": { TS2532: 1 } };
    const result = compareBaseline(RECORDED, current);
    expect(result.ok).toBe(false);
    expect(result.grew).toEqual([{ file: "lib/new.ts", code: "TS2532", recorded: 0, now: 1 }]);
  });

  it("passes and reports each key that shrank or disappeared", () => {
    const current = { "app/a.tsx": { TS2532: 1 } };
    const result = compareBaseline(RECORDED, current);
    expect(result.ok).toBe(true);
    expect(result.grew).toEqual([]);
    expect(result.shrank).toEqual([
      { file: "app/a.tsx", code: "TS18048", recorded: 1, now: 0 },
      { file: "app/a.tsx", code: "TS2532", recorded: 2, now: 1 },
      { file: "lib/b.ts", code: "TS2345", recorded: 1, now: 0 },
    ]);
  });

  it("a shrink elsewhere does not offset a rise", () => {
    const current = { "app/a.tsx": { TS2532: 3 } };
    const result = compareBaseline(RECORDED, current);
    expect(result.ok).toBe(false);
    expect(result.grew.map((g) => `${g.file} ${g.code}`)).toEqual(["app/a.tsx TS2532"]);
  });
});

describe("tsc-unchecked-baseline parsing", () => {
  const OUTPUT = [
    "lib/z.ts(3,4): error TS2532: Object is possibly 'undefined'.",
    "app/(app)/calendar/[id]/page.tsx(10,2): error TS2322: Type 'X | undefined' is not assignable to type 'X'.",
    "  Type 'undefined' is not assignable to type 'X'.",
    "lib/z.ts(9,1): error TS2532: Object is possibly 'undefined'.",
    "lib/z.ts(12,1): error TS18048: 'row' is possibly 'undefined'.",
    ".next/types/app/page.ts(1,1): error TS2532: Object is possibly 'undefined'.",
    "",
  ].join("\n");

  it("counts errors by file and code, sorted, and skips continuation lines and .next output", () => {
    const { record, unparsed } = parseTscOutput(OUTPUT);
    expect(unparsed).toEqual([]);
    expect(record).toEqual({
      "app/(app)/calendar/[id]/page.tsx": { TS2322: 1 },
      "lib/z.ts": { TS18048: 1, TS2532: 2 },
    });
    expect(Object.keys(record)).toEqual(["app/(app)/calendar/[id]/page.tsx", "lib/z.ts"]);
    expect(Object.keys(record["lib/z.ts"])).toEqual(["TS18048", "TS2532"]);
    expect(totals(record)).toEqual({ errors: 4, files: 2, keys: 3 });
  });

  it("surfaces an error tsc could not attribute to a file", () => {
    const { unparsed } = parseTscOutput("error TS5083: Cannot read file 'tsconfig.json'.\n");
    expect(unparsed).toEqual(["error TS5083: Cannot read file 'tsconfig.json'."]);
  });
});

describe("wiring", () => {
  it("checks the project tsconfig with only noUncheckedIndexedAccess added", () => {
    const config = JSON.parse(readFileSync(path.join(ROOT, "tsconfig.unchecked.json"), "utf8"));
    expect(config.extends).toBe("./tsconfig.json");
    expect(config.compilerOptions).toEqual({ noUncheckedIndexedAccess: true });
  });

  it("runs in the PR validate lane", () => {
    const ci = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toMatch(/\n\s+run: npm run typecheck:unchecked\n/);
  });
});

describe("the committed record", () => {
  const text = readFileSync(path.join(ROOT, BASELINE_REL), "utf8");
  const record = JSON.parse(text) as Record<string, Record<string, number>>;

  it("is in the stable form --write produces", () => {
    const resorted = Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((file) => [file, Object.fromEntries(Object.keys(record[file]).sort().map((code) => [code, record[file][code]]))]),
    );
    expect(text).toBe(serializeBaseline(resorted));
  });

  it("holds only positive integer counts under TS error codes", () => {
    for (const [file, byCode] of Object.entries(record)) {
      expect(file).not.toMatch(/^\.next\//);
      for (const [code, n] of Object.entries(byCode)) {
        expect(code).toMatch(/^TS\d+$/);
        expect(Number.isInteger(n) && n > 0, `${file} ${code}`).toBe(true);
      }
    }
  });

  it("the PR's record does not grow past its target branch's record (pull_request runs only)", () => {
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (process.env.GITHUB_EVENT_NAME !== "pull_request" || !eventPath || !existsSync(eventPath)) return;
    const pr = (JSON.parse(readFileSync(eventPath, "utf8")) as { pull_request: { base: { sha: string }; head: { sha: string } } })
      .pull_request;
    if (!hasRecord(pr.base.sha) || !hasRecord(pr.head.sha)) return;
    const { grew } = compareBaseline(recordAt(pr.base.sha), recordAt(pr.head.sha));
    expect(grew, "the noUncheckedIndexedAccess record only shrinks: handle the undefined case instead of recording it").toEqual([]);
  });
});

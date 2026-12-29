import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { makeTmpDir } from "../helpers/tmp-dir";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
// @ts-expect-error - Operator scripts run directly in Node.
import { analyze, live } from "../../scripts/eng/overlap.mjs";

let dir: string;
let base: string;

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function commit(file: string, content: string) {
  writeFileSync(join(dir, file), content);
  git("add", "--", file);
  git("commit", "-qm", content);
  return git("rev-parse", "HEAD");
}

beforeEach(() => {
  dir = makeTmpDir("test-ops-overlap-");
  git("init", "-q", "-b", "main", "--object-format=sha1");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  base = commit("chart.ts", "initial");
});

it("detects a conflict and exact repetitions without changing checkout, index, refs or objects", () => {
  const path = "a new\tfile.ts";
  commit(path, "same");
  const first = commit("chart.ts", "first");
  git("switch", "-q", "-c", "second", base);
  commit(path, "same");
  const second = commit("chart.ts", "second");
  writeFileSync(join(dir, "chart.ts"), "work in progress");
  const state = () => [git("status", "--porcelain"), git("show-ref"), git("count-objects"), git("diff")];
  const before = state();
  const report = analyze([{ number: 2, base, head: second }, { number: 1, base, head: first }], dir);
  expect(report).toMatchObject({
    uniquePaths: 2, sharedPaths: 2, reviewGroups: [[1, 2]],
    pairs: [{
      pair: [1, 2], identical: [path], different: ["chart.ts"], merge: "conflict",
      conflictPaths: ["chart.ts"], included: null,
    }],
  });
  expect(report.recheck).toContain("typecheck / lint / build / test / safety gates");
  expect(state()).toEqual(before);
}, 20_000);

it("orders stacked branches ahead of dependents and separates equal final files from equal edits", () => {
  const parent = commit("chart.ts", "middle");
  const child = commit("chart.ts", "final");
  git("switch", "-q", "-c", "sibling", base);
  const sibling = commit("chart.ts", "final");
  const report = analyze([
    { number: 9, base, head: parent }, { number: 7, base: parent, head: child },
    { number: 8, base, head: sibling },
  ], dir);
  expect(report.reviewGroups).toEqual([[8, 9], [7]]);
  expect(report.pairs[0]).toMatchObject({ pair: [7, 8], identical: [], sameResult: ["chart.ts"], merge: "clean" });
  expect(report.pairs[1]).toMatchObject({ pair: [7, 9], included: 9 });
});

it("keeps coincident tips explicit and refuses invalid or incomplete history", () => {
  const head = commit("note.md", "new");
  const pin = { number: 1, base, head };
  const second = { ...pin, number: 2 };
  expect(analyze([pin, second], dir).pairs[0].included).toBe("same head");
  expect(() => analyze([pin, pin], dir)).toThrow(/distinct/);
  expect(() => analyze([pin, { ...second, head: "main" }], dir)).toThrow(/full/);
  expect(() => analyze([pin, { ...second, head: "a".repeat(40) }], dir)).toThrow(/pinned/);
  expect(() => analyze([
    { ...pin, baseRef: "b", headRef: "a" }, { ...second, baseRef: "a", headRef: "b" },
  ], dir)).toThrow(/Cyclic/);
});

it("rejects stale GitHub observations and unavailable pull requests", () => {
  const first = commit("one", "first");
  const second = commit("two", "second");
  const repo = { full_name: "SaiSamyukthVemuri/Hone" };
  let moved = false;
  const get = (path: string) => {
    const number = Number(path.split("/").pop());
    const sha = number === 1 && !moved ? first : second;
    moved = true;
    return { ok: true, data: { number, state: "open", base: { sha: base, repo }, head: { sha, repo } } };
  };
  expect(() => live(["1", "2"], get, dir)).toThrow(/moved/);
  expect(() => live(["1", "2"], () => ({ ok: false }), dir)).toThrow(/Cannot verify/);
  expect(() => live(["1", "--help"], get, dir)).toThrow(/Usage/);
});

it("separates a rebased parent's tip from the original base and checks the real head delta", () => {
  const child = commit("specific.ts", "child");
  git("switch", "-q", "-c", "parent", base);
  const parent = commit("unrelated.ts", "parent");
  const pins = [
    { number: 3, base, head: parent, baseRef: "main", headRef: "parent" },
    { number: 4, base, head: child, baseRef: "parent", headRef: "child" },
  ];
  const report = analyze(pins, dir);
  expect(report.reviewGroups).toEqual([[3], [4]]);
  expect(report.stacks).toEqual([{
    parent: 3, child: 4, baseDiffersFromParent: true, headDifferences: ["specific.ts", "unrelated.ts"],
  }]);
  const snapshot = join(dir, "pins.json");
  writeFileSync(snapshot, JSON.stringify(pins));
  const output = execFileSync(process.execPath, [join(process.cwd(), "scripts/eng/overlap.mjs"), "--snapshot", snapshot],
    { cwd: dir, encoding: "utf8" });
  expect(JSON.parse(output)).toEqual(report);
}, 20_000);

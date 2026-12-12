import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

// js-yaml is reached through createRequire for the reason tests/ci/ci-config.test.ts gives.
const yaml = createRequire(path.resolve("package.json"))("js-yaml") as { load(src: string): unknown };

type Workflow = {
  on: { pull_request: { types: string[] } };
  jobs: { "merge-check": { if: string } };
};
const wf = yaml.load(readFileSync(".github/workflows/merge-check.yml", "utf8")) as Workflow;
const types = wf.on.pull_request.types;
const condition = wf.jobs["merge-check"].if.replace(/\s+/g, " ").trim();

describe("merge check: a labelled PR gets a result for its current head", () => {
  it("runs when a labelled draft is marked ready for review", () => {
    // A draft is skipped, so the ready transition is the first chance to run.
    expect(types).toContain("ready_for_review");
    expect(condition).toContain("!github.event.pull_request.draft");
    expect(condition).toContain(
      "(github.event.action != 'labeled' && contains(github.event.pull_request.labels.*.name, 'merge-ready'))",
    );
  });

  it("runs on the label, on a new commit, and on reopen", () => {
    expect(types).toEqual(expect.arrayContaining(["labeled", "synchronize", "reopened"]));
    expect(condition).toContain("(github.event.action == 'labeled' && github.event.label.name == 'merge-ready')");
  });
});

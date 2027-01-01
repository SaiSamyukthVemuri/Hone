import { describe, expect, it } from "vitest";
import { gitOutput } from "../../scripts/lib/git-output.mjs";

describe("guarded prepush Git output", () => {
  it("preserves complete NUL-separated paths", () => {
    expect(gitOutput(["ls-files", "-z", "--", "CLAUDE.md", "package.json"])).toBe("CLAUDE.md\u0000package.json\u0000");
  });
  it("rejects a failed command even with empty stdout", () => {
    expect(() => gitOutput(["rev-parse", "--verify", "--quiet", "refs/heads/nonexistent-test-ref-hone"])).toThrow();
  });
});

import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
// Security: supabase/.temp must never be tracked in Git.
const ROOT = path.resolve(__dirname, "../..");
function trackedUnder(pathspec: string): string[] {
  const out = execFileSync("git", ["ls-files", "-z", "--", pathspec], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}
describe("supabase/.temp must never be tracked in Git", () => {
  it("has zero tracked files anywhere beneath supabase/.temp/", () => {
    const tracked = trackedUnder("supabase/.temp");
    expect(
      tracked,
      `supabase/.temp is Git-tracked (project-ref leak / staging↔prod foot-gun); remove with \`git rm --cached\`: ${tracked.join(", ")}`,
    ).toEqual([]);
  });
  it("the linked-project reference files specifically are not tracked", () => {
    for (const f of [
      "supabase/.temp/project-ref",
      "supabase/.temp/linked-project.json",
      "supabase/.temp/pooler-url",
    ]) {
      expect(trackedUnder(f), `${f} must not be tracked`).toEqual([]);
    }
  });
});

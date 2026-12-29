import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
// @ts-expect-error - .mjs utilities ship without type declarations
import { browserShardTotal } from "../../scripts/browser-groups.mjs";
import { checkSplit, ROOT } from "@/tests/helpers/browser-shard-coverage";

/** The spec set the workflow would select for the diff that breached the cap. */
function targetedSpecs(): string[] {
  const out = execFileSync(
    "node",
    [
      "-e",
      `import("./scripts/browser-groups.mjs").then((m) => {
         const r = m.selectBrowserGroups(["lib/booking/waitlist-invitation.ts","components/waitlist/invite-composer.tsx"]);
         process.stdout.write(m.specsForGroups(r.groups).map((s) => "e2e/" + s).join("\\n"));
       });`,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  return out.split("\n").filter(Boolean);
}

describe("the split covers the same specs, once and only once", () => {
  it(
    "targeted: union of the shards plus the @exclusive pass equals the unsharded run, with no overlap",
    { timeout: 180_000 },
    () => {
      const specs = targetedSpecs();
      expect(specs.length, "the worst-case targeted selection").toBeGreaterThan(30);
      // Non-vacuity for the exclusive pass: this selection carries DAT-002.
      expect(specs).toContain("e2e/dat-002-read-failure-refusal.spec.ts");
      checkSplit(specs, browserShardTotal({ extended: false, specCount: specs.length }));
    },
  );
});

import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";

// Sam's rule: client records are never linked on a matching email or card alone.
describe("portal sign-in never links client records on a matching email", () => {
  it("no application path calls the first-visit link command", () => {
    let hits = "";
    try {
      hits = execFileSync("git", ["grep", "-l", "-e", "link_first_visit_to_verified_client", "-e", "linkFirstVisitBookings", "--", "app", "lib", "components"], { encoding: "utf8" });
    } catch (error) {
      // git grep exits 1 when nothing matches.
      if ((error as { status?: number }).status !== 1) throw error;
    }
    expect(hits.split("\n").filter(Boolean)).toEqual([]);
  });
});

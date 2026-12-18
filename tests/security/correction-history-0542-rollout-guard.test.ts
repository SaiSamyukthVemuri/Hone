import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The 0542 DB suite switches the platform front_desk rollout to seed a receptionist. That is a platform setting, so the suite
// must refuse a rehearsal or non-pristine stack before its first write, and must remove every studio it listed.
const src = readFileSync("tests/db/correction-history-0542.db.test.ts", "utf8");
const FLIP = /platform_rollouts\s+set\s+mode\s*=\s*'pilot'[^`;]*key\s*=\s*'front_desk'/;

describe("0542 DB suite: front_desk rollout flip is guarded and cleaned up", () => {
  it("calls the pristine-stack guard before it flips the rollout", () => {
    const flip = src.search(FLIP);
    const guard = src.indexOf("await assertMayMutateFrontDeskRollout()");
    expect(flip).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(flip);
  });

  it("removes every studio it listed, in finally", () => {
    const fin = src.indexOf("} finally {", src.search(FLIP));
    expect(fin).toBeGreaterThan(-1);
    expect(src.slice(fin)).toMatch(/delete from public\.platform_rollout_studios where rollout_key='front_desk'/);
  });

  it("cleans up only after the guard passed, and only the enrolment this test made", () => {
    const guard = src.indexOf("await assertMayMutateFrontDeskRollout()");
    const marker = src.search(/\b(enrolled|gated) = true;/);
    expect(marker, "the cleanup flag is set only after the guard returns").toBeGreaterThan(guard);
    const fin = src.slice(src.indexOf("} finally {", src.search(FLIP)));
    expect(fin).toMatch(/delete from public\.platform_rollout_studios where rollout_key='front_desk' and studio_id = \$1/);
  });
});

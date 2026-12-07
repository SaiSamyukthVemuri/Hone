import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ciBuildSkipsSourcemaps } from "@/lib/observability/ci-build-sourcemaps";

describe("CI-BUILD-8GB: only a GitHub Actions build skips source maps", () => {
  it.each([
    ["a GitHub Actions build", { GITHUB_ACTIONS: "true" }, true],
    ["a Vercel build", { VERCEL: "1" }, false],
    ["a Vercel build that also carries GITHUB_ACTIONS", { GITHUB_ACTIONS: "true", VERCEL: "1" }, false],
    ["a local build", {}, false],
    ["a GITHUB_ACTIONS value other than true", { GITHUB_ACTIONS: "1" }, false],
  ])("%s", (_name, env, expected) => {
    expect(ciBuildSkipsSourcemaps(env)).toBe(expected);
  });

  it("next.config.ts feeds it to Sentry's sourcemaps.disable, beside the upload-and-delete posture", () => {
    const config = readFileSync(join(process.cwd(), "next.config.ts"), "utf8");
    expect(config).toMatch(/sourcemaps:\s*\{\s*deleteSourcemapsAfterUpload:\s*true,[\s\S]*?disable:\s*ciBuildSkipsSourcemaps\(process\.env\),\s*\}/);
  });
});

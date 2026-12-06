import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ACTIONS_PATH = path.resolve(
  __dirname,
  "../../../../app/portal/login/actions.ts",
);
const SOURCE = readFileSync(ACTIONS_PATH, "utf8");

describe("portal magic-link insert uses the TTL constant", () => {
  it("expiresAt is computed from MAGIC_LINK_TTL_MS, not a literal", () => {
    expect(SOURCE).toMatch(
      /const expiresAt = new Date\(Date\.now\(\) \+ MAGIC_LINK_TTL_MS\)/,
    );
  });
});

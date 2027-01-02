import { describe, it } from "vitest";
// @ts-expect-error - .mjs utilities ship without type declarations
import { EXTENDED_SHARDS } from "../../scripts/browser-groups.mjs";
import { checkSplit } from "@/tests/helpers/browser-shard-coverage";

describe("the split covers the same specs, once and only once", () => {
  it(
    "extended: the whole suite over EXTENDED_SHARDS plus the @exclusive pass covers every test exactly once",
    { timeout: 240_000 },
    () => {
      checkSplit([], EXTENDED_SHARDS);
    },
  );
});

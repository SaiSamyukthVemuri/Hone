import { describe, expect, it } from "vitest";
import { join } from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import { containsBypassValue, trackedFilesWithBypassValue } from "../../scripts/lib/bypass-token-scan.mjs";

// Built at runtime so this file never holds a matching literal itself.
const PARAM = ["x-vercel", "protection-bypass"].join("-");
const FAKE = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";

describe("containsBypassValue", () => {
  it("flags a full value in a webhook URL query", () => {
    expect(containsBypassValue(`https://staging.example/api/stripe/webhook?${PARAM}=${FAKE}`)).toBe(true);
  });
  it("flags a full value in a header line", () => {
    expect(containsBypassValue(`-H "${PARAM}: ${FAKE}"`)).toBe(true);
  });
  it("flags a full value assigned to either bypass env name", () => {
    expect(containsBypassValue(`VERCEL_${"BYPASS_TOKEN"}=${FAKE}`)).toBe(true);
    expect(containsBypassValue(`VERCEL_${"AUTOMATION_BYPASS_SECRET"}: "${FAKE}"`)).toBe(true);
  });
  it("passes masked values, env references and bare mentions", () => {
    expect(containsBypassValue(`?${PARAM}=****Fm1B`)).toBe(false);
    expect(containsBypassValue(`?${PARAM}=\${VERCEL_AUTOMATION_BYPASS_SECRET}`)).toBe(false);
    expect(containsBypassValue(`headers: { "${PARAM}": process.env.VERCEL_AUTOMATION_BYPASS_SECRET }`)).toBe(false);
  });
});

describe("tracked tree", () => {
  it("holds no full Vercel protection-bypass value", () => {
    expect(trackedFilesWithBypassValue(join(__dirname, "..", ".."))).toEqual([]);
  });
});

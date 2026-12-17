import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import { containsBypassValue, trackedFilesWithBypassValue } from "../../scripts/lib/bypass-token-scan.mjs";
import names from "../../scripts/lib/bypass-token-names.json";

// Built at runtime so this file never holds a matching literal itself.
const PARAM = ["x-vercel", "protection-bypass"].join("-");
const FAKE = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4z";
const env = (suffix: string) => `VERCEL_${suffix}`;

describe("containsBypassValue", () => {
  it("flags a full value in a webhook URL query", () => {
    expect(containsBypassValue(`https://staging.example/api/stripe/webhook?${PARAM}=${FAKE}`)).toBe(true);
  });
  it("flags a full value in a header line", () => {
    expect(containsBypassValue(`-H "${PARAM}: ${FAKE}"`)).toBe(true);
  });
  it("flags a full value assigned to any bypass env name", () => {
    expect(containsBypassValue(`${env("BYPASS_TOKEN")}=${FAKE}`)).toBe(true);
    expect(containsBypassValue(`${env("AUTOMATION_BYPASS_SECRET")}: "${FAKE}"`)).toBe(true);
    expect(containsBypassValue(`${env("PROTECTION_BYPASS")}=${FAKE}`)).toBe(true);
  });
  it("flags a URL-encoded assignment", () => {
    expect(containsBypassValue(`?redirect=%2Fapi%3F${PARAM}%3D${FAKE}`)).toBe(true);
    expect(containsBypassValue(`${PARAM}%3d${FAKE}`)).toBe(true);
    expect(containsBypassValue(`${PARAM}+%3D+${FAKE}`)).toBe(true);
  });
  it("flags HTML-entity equals signs", () => {
    expect(containsBypassValue(`${PARAM}&#61;${FAKE}`)).toBe(true);
    expect(containsBypassValue(`${env("BYPASS_TOKEN")}&#x3D;${FAKE}`)).toBe(true);
  });
  it("flags single-quoted keys", () => {
    expect(containsBypassValue(`{ '${PARAM}': '${FAKE}' }`)).toBe(true);
    expect(containsBypassValue(`{ '${env("BYPASS_TOKEN")}': '${FAKE}' }`)).toBe(true);
  });
  it("flags JSON-quoted and JSON-escaped text", () => {
    expect(containsBypassValue(`{"${env("AUTOMATION_BYPASS_SECRET")}": "${FAKE}"}`)).toBe(true);
    expect(containsBypassValue(`"body": "{\\"${PARAM}\\":\\"${FAKE}\\"}"`)).toBe(true);
  });
  it("flags spaces around the equals sign", () => {
    expect(containsBypassValue(`${PARAM} = ${FAKE}`)).toBe(true);
    expect(containsBypassValue(`${env("BYPASS_TOKEN")} = ${FAKE}`)).toBe(true);
  });
  it("flags a value on the next line", () => {
    expect(containsBypassValue(`${PARAM}:\n  ${FAKE}\n`)).toBe(true);
    expect(containsBypassValue(`${env("AUTOMATION_BYPASS_SECRET")}:\r\n    "${FAKE}"`)).toBe(true);
  });
  it("passes masked values, env references and bare mentions", () => {
    expect(containsBypassValue(`?${PARAM}=****Fm1B`)).toBe(false);
    expect(containsBypassValue(`?${PARAM}=\${VERCEL_AUTOMATION_BYPASS_SECRET}`)).toBe(false);
    expect(containsBypassValue(`headers: { "${PARAM}": process.env.VERCEL_AUTOMATION_BYPASS_SECRET }`)).toBe(false);
    expect(containsBypassValue(`${env("PROTECTION_BYPASS")}: \${{ secrets.${env("PROTECTION_BYPASS")} }}`)).toBe(false);
    expect(containsBypassValue(`Set ${PARAM} and ${env("PROTECTION_BYPASS")} in the dashboard.`)).toBe(false);
    expect(containsBypassValue(`${env("AUTOMATION_BYPASS_SECRET")} is not set`)).toBe(false);
  });
  it("passes readable fixtures of 16 or more characters", () => {
    expect(containsBypassValue(`?${PARAM}=test-bypass-token-fixture-value`)).toBe(false);
    expect(containsBypassValue(`${env("BYPASS_TOKEN")}=local_fixture_secret_for_ci`)).toBe(false);
    expect(containsBypassValue(`${PARAM}: placeholderbypasssecretvalue`)).toBe(false);
    expect(containsBypassValue(`${PARAM}:\n  ${env("AUTOMATION_BYPASS_SECRET")}: x`)).toBe(false);
    expect(containsBypassValue(`"${PARAM}": readAutomationBypassSecretFromEnvironment()`)).toBe(false);
  });
});

describe("bypass token names", () => {
  it("lists the header parameter and every bypass env name", () => {
    expect(names.params).toEqual([PARAM]);
    expect(names.envNames).toEqual(["BYPASS_TOKEN", "AUTOMATION_BYPASS_SECRET", "PROTECTION_BYPASS"].map(env));
  });
});

describe("trackedFilesWithBypassValue", () => {
  it("skips media by extension and still reads text that holds a NUL", () => {
    const dir = mkdtempSync(join(tmpdir(), "bypass-scan-"));
    try {
      const leak = `${PARAM}=${FAKE}`;
      writeFileSync(join(dir, "leak.txt"), leak);
      writeFileSync(join(dir, "clip.mp4"), leak);
      writeFileSync(join(dir, "blob.dat"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(leak)]));
      execFileSync("git", ["init", "-q"], { cwd: dir });
      execFileSync("git", ["add", "."], { cwd: dir });
      expect(trackedFilesWithBypassValue(dir)).toEqual(["blob.dat", "leak.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("tracked tree", () => {
  it("holds no full Vercel protection-bypass value", () => {
    expect(trackedFilesWithBypassValue(join(__dirname, "..", ".."))).toEqual([]);
  });
});

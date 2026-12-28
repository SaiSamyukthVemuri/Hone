import JSZip from "jszip";
import { describe, expect, it } from "vitest";
// @ts-expect-error - .mjs utilities ship without type declarations
import { profileJunit } from "../../scripts/ci/junit-profile.mjs";

const skipped = "<skipped/>";
function xml(project: string, title: string, child = "", seconds = 2, timestamp = "2026-01-01T00:00:00Z") {
  const file = project === "vitest" ? "tests/foo.test.ts" : "foo.spec.ts";
  return `<testsuites tests="1" time="6"><testsuite name="${file}" tests="1" hostname="${project}" timestamp="${timestamp}">
    <testcase name="${title}" classname="${file}" time="${seconds}">${child}</testcase>
  </testsuite></testsuites>`;
}

async function artifact(job: string, files: Record<string, string>) {
  const archive = new JSZip();
  for (const [file, data] of Object.entries(files)) archive.file(file, data);
  return [job, await archive.generateAsync({ type: "nodebuffer" })];
}

describe("offline JUnit profile", () => {
  it("counts only executed cross-report repeats and never prints raw titles, logs or failures", async () => {
    const profile = await profileJunit([
      await artifact("playwright-shard-1", { "playwright-1.xml": xml("chromium", "[chromium] PRIVATE", "<failure>PRIVATE</failure>", 7.5) }),
      await artifact("playwright-storage-photos", { "playwright-2.xml": xml("chromium", "PRIVATE", "<system-out>PRIVATE</system-out>") }),
      await artifact("playwright-webkit", { "playwright-3.xml": xml("webkit-hon-62", "[webkit-hon-62] PRIVATE") }),
      await artifact("playwright-payment-1", { "playwright-4.xml": xml("", "PRIVATE") }),
    ]);
    expect(JSON.stringify(profile)).not.toContain("PRIVATE");
    expect(profile.totals).toEqual({ executed: 4, skipped: 0, failed: 1 });
    expect(profile.reports[0]).toMatchObject({ failed: 1, executed: 1, reportMs: 6000, testMs: 7500,
      slowFiles: [{ file: "e2e/foo.spec.ts", testMs: 7500 }], slowCases: [{ position: 1, testMs: 7500 }] });
    expect(profile.overlaps.crossProject).toBe(1);
    expect(profile.overlaps.sameProject).toMatchObject([{ occurrences: [{ testMs: 7500 }, { testMs: 2000 }] }]);
  });

  it("keeps the native pass distinct, ignores skipped rows and finds the exclusive pass despite zip order", async () => {
    const profile = await profileJunit([
      await artifact("playwright-shard-1", {
        "playwright-9.xml": xml("chromium", "exclusive", "", 3, "2026-01-01T00:01:00Z"),
        "playwright-native-3g-shard-1.xml": xml("chromium", "native"),
        "playwright-1.xml": xml("chromium", "[chromium] native", skipped).replace(' time="2"', ""),
      }),
      await artifact("playwright-shard-2", {
        "playwright-4.xml": xml("chromium", "another"),
        "playwright-native-3g-shard-2.xml": xml("chromium", "another"),
      }),
    ]);
    expect(profile.reports[0].pass).toBe("exclusive");
    expect(profile.reports[2]).toMatchObject({ executed: 0, skipped: 1, testMs: 0 });
    expect(profile.overlaps).toMatchObject({ executedOnceWithSkips: { "native-3g": 1 }, nativeAndOrdinary: 1, sameProject: [] });
  });

  it("distinguishes ambiguous parameterized names from repeated work on separate shards", async () => {
    const single = xml("vitest", "same name");
    const pair = single.replace(/tests="1"/g, 'tests="2"').replace(/<testcase [^>]+><\/testcase>/, "$&$&");
    const one = await artifact("vitest-unit-1", { "vitest-unit.xml": pair });
    expect((await profileJunit([one])).overlaps).toMatchObject({ repeatedWithinReport: 1, sameProject: [] });
    const two = await artifact("vitest-unit-2", { "vitest-unit.xml": single });
    expect((await profileJunit([one, two])).overlaps.sameProject).toHaveLength(1);
  });

  it("sorts timings by duration and allows inspecting all cases without exposing names", async () => {
    const cases = Array.from({ length: 6 }, (_, i) =>
      `<testcase classname="foo.spec.ts" name="PRIVATE ${i}" time="${i}"/>`).join("");
    const report = xml("chromium", "example").replace(/tests="1"/g, 'tests="6"').replace(/<testcase [^>]+><\/testcase>/, cases);
    const zip = await artifact("playwright-shard-2", { "playwright-1.xml": report });
    expect((await profileJunit([zip])).reports[0].slowCases).toHaveLength(5);
    const complete = await profileJunit([zip], { all: true });
    expect(complete.reports[0].slowCases).toHaveLength(6);
    expect(complete.reports[0].slowCases[0]).toMatchObject({ position: 6, testMs: 5000 });
    expect(JSON.stringify(complete)).not.toContain("PRIVATE");
  });

  it("rejects missing artifacts, incomplete reports, DTDs and invalid timings", async () => {
    await expect(profileJunit([])).rejects.toThrow(/No JUnit/);
    const valid = xml("chromium", "example");
    for (const data of [valid.replace('tests="1"', 'tests="2"'), "<!DOCTYPE bad>" + valid, xml("chromium", "example", "", -1)]) {
      const zip = await artifact("playwright-shard-1", { "playwright-1.xml": data });
      await expect(profileJunit([zip])).rejects.toThrow();
    }
  });
});

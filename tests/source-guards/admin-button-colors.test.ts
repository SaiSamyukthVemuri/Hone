import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Two colour classes on one button: the stylesheet's order decides, not the code. A Save button was white on white that way.
const files = ["app/admin", "components/admin"].flatMap((root) =>
  readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".tsx")).map((name) => root + "/" + name));
const tags = (text: string) => text.match(/<(?:Pending)?Button\b[^>]*?className=\{[^}]*\}/g) ?? [];

describe("a button in Admin has one set of colours", () => {
  it("no Button or PendingButton also takes the colours of actionClass", () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.filter((file) => tags(readFileSync(file, "utf8")).some((tag) => tag.includes("actionClass")))).toEqual([]);
  });
  it("no actionClass is given a second colour beside it", () => {
    const second = /cx\(actionClass\([^)]*\)[^)]*?[" ](?:bg|text|border)-(?:danger|success|warning|info|accent|surface|fg)/;
    expect(files.filter((file) => second.test(readFileSync(file, "utf8")))).toEqual([]);
  });
  it("finds the mistake when it is there", () => {
    expect(tags('<PendingButton className={actionClass("dark")} busyLabel="Saving">Save</PendingButton>')[0]).toContain("actionClass");
  });
});

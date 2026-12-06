import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { treatmentPhotoScopeLabel } from "@/app/(app)/clients/[id]/images/photo-context";
const root = path.resolve(__dirname, "../../../");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\{\/\*/.test(l))
    .join("\n");
const MANAGER = read("app/(app)/clients/[id]/images/TreatmentImagesManager.tsx");
const MANAGER_CODE = codeOnly(MANAGER);
describe("scope label is unified (no more 'Block photo')", () => {
  it("treatmentPhotoScopeLabel returns 'Treatment area photo' for a block", () => {
    expect(
      treatmentPhotoScopeLabel({ sessionId: "s1", sessionBlockId: "b1" }),
    ).toBe("Treatment area photo");
  });
});

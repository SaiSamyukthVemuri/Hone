import { describe, expect, it } from "vitest";
import { buildImportPlan, parseImportText } from "@/lib/import/quick-import";

const jordan = {
  id: "jordan", name: "Jordan Lee", phone: "+1 (416) 555-0100", email: null, date_of_birth: null,
};

function plan(rows: string, existing = [jordan]) {
  return buildImportPlan(parseImportText(`Client name,Phone,Treatment area\n${rows}\n`), existing);
}

describe("QA-P7-02 import phone ambiguity", () => {
  it("recognizes the same name and equivalent phone as a potential match", () => {
    const [group] = plan("Jordan Lee,416-555-0100,Chin").groups;
    expect(group).toMatchObject({ action: "warning", duplicateOf: { id: "jordan", reason: "Same name and phone" } });
  });

  it("does not skip a family member who shares an existing client's number", () => {
    const [group] = plan("Rory Lee,+1 (416) 555-0100,Upper lip").groups;
    expect(group).toMatchObject({ action: "create", duplicateOf: null });
  });

  it("does not combine two family members' treatment histories in the same file", () => {
    const result = plan("Jordan Lee,416-555-0100,Chin\nRory Lee,416-555-0100,Upper lip", []);
    expect(result.groups.map(group => [group.fullName, group.treatmentAreas])).toEqual([
      ["Jordan Lee", ["Chin"]], ["Rory Lee", ["Upper lip"]],
    ]);
  });
});

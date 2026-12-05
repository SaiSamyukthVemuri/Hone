import { describe, expect, it } from "vitest";
import { parseChosenPractitionerId, toPractitionerChoices } from "@/lib/booking/practitioner-choice";

const ID = "44444444-4444-4444-8444-444444444444";

describe("parseChosenPractitionerId", () => {
  it("reads empty and absent as No preference", () => {
    for (const v of [null, undefined, "", "   "]) expect(parseChosenPractitionerId(v)).toEqual({ ok: true, id: null });
  });
  it("accepts a uuid, lower-cased", () => {
    expect(parseChosenPractitionerId(ID.toUpperCase())).toEqual({ ok: true, id: ID });
  });
  it("rejects anything else, including a File", () => {
    for (const v of ["x", "1", `${ID}x`, new File([], "a")]) expect(parseChosenPractitionerId(v)).toEqual({ ok: false });
  });
});

describe("toPractitionerChoices", () => {
  it("keeps only id and a non-blank public name, and never carries other columns", () => {
    const rows = [
      { practitioner_id: ID, public_name: " Pat One ", email: "pat@example.test" },
      { practitioner_id: "55555555-5555-4555-8555-555555555555", public_name: "   " },
      { practitioner_id: "66666666-6666-4666-8666-666666666666", public_name: null },
      { practitioner_id: 7, public_name: "Bad id" },
    ];
    const out = toPractitionerChoices(rows);
    expect(out).toEqual([{ id: ID, name: "Pat One" }]);
    expect(JSON.stringify(out)).not.toContain("example.test");
  });
  it("drops a practitioner whose display name is an email address (sign-up seeds it), and does not substitute a fallback label", () => {
    const rows = [
      { practitioner_id: ID, public_name: "Pat One" },
      { practitioner_id: "77777777-7777-4777-8777-777777777777", public_name: "pat.two@example.test" },
      { practitioner_id: "88888888-8888-4888-8888-888888888888", public_name: " Dr Lee (lee@example.test) " },
    ];
    const out = toPractitionerChoices(rows);
    expect(out).toEqual([{ id: ID, name: "Pat One" }]);
    expect(JSON.stringify(out)).not.toMatch(/example\.test|your practitioner/i);
  });
  it("treats a non-array as nobody", () => {
    for (const v of [null, undefined, {}, "x"]) expect(toPractitionerChoices(v)).toEqual([]);
  });
});

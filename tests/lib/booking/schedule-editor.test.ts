import { describe, expect, it } from "vitest";
import { scheduleEditorAllowed } from "@/lib/booking/schedule-editor";

// HON-48: who may change which availability scope. The same table is pinned
// against the database rule (schedule_editor_allowed, 0414) in
// tests/db/practitioner-self-availability.db.test.ts.
describe("scheduleEditorAllowed", () => {
  const owner = { id: "own", role: "owner" };
  const pat = { id: "pat", role: "practitioner" };

  it("an owner may change the studio-wide scope and anyone's", () => {
    expect(scheduleEditorAllowed(owner, null)).toBe(true);
    expect(scheduleEditorAllowed(owner, "own")).toBe(true);
    expect(scheduleEditorAllowed(owner, "pat")).toBe(true);
  });

  it("a practitioner may change only their own scope", () => {
    expect(scheduleEditorAllowed(pat, "pat")).toBe(true);
    expect(scheduleEditorAllowed(pat, "colleague")).toBe(false);
    expect(scheduleEditorAllowed(pat, "own")).toBe(false);
  });

  it("a practitioner may never change the studio-wide scope", () => {
    expect(scheduleEditorAllowed(pat, null)).toBe(false);
  });

  it("an unknown role is refused everywhere", () => {
    const other = { id: "x", role: "receptionist" };
    expect(scheduleEditorAllowed(other, "x")).toBe(false);
    expect(scheduleEditorAllowed(other, null)).toBe(false);
  });
});

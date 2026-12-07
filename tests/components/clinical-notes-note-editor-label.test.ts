import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const SRC = readFileSync("components/clinical-notes-section.tsx", "utf8");
const form = SRC.slice(SRC.indexOf("function NoteForm("), SRC.indexOf("function SaveButton("));
describe("the clinical-note editor is named by its label", () => {
  it("the label points at the textarea through one generated id", () => {
    expect(form).toMatch(/const bodyId = useId\(\);/);
    expect(form).toMatch(/<label htmlFor=\{bodyId\}[^>]*>\s*\{mode === "revise" \? "Revised note" : "New note"\}/);
    const textarea = form.slice(form.indexOf("<textarea"), form.indexOf("/>", form.indexOf("<textarea")));
    expect(textarea).toMatch(/\bid=\{bodyId\}/);
  });
});

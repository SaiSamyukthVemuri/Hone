import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// #2016 extended shard 1: while revising, the consultation card holds more than one textbox, and the note editor had NO accessible name
// (its "New note" / "Revised note" label was a sibling <label> with no `htmlFor`). A screen reader announced an unnamed field, and a test
// could only find it as "a textbox in the card". The label now names the editor, so "Revised note" / "New note" IS its accessible name.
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

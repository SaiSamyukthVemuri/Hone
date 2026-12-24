import { describe, expect, it } from "vitest";
import { FIELD_LABELS, MESSAGE_TEXT_MAX, inlinesToText, messageProblem, richToText, textToInlines, textToRich } from "@/lib/email/render/editor-text";
import { parseTemplateContent } from "@/lib/email/render/parse";
import { TEMPLATE_KEYS, TEMPLATES } from "@/lib/email/render/registry";
import { FIELD_KEYS, type FieldKey } from "@/lib/email/render/types";

const ALL = new Set<FieldKey>(FIELD_KEYS);

describe("editor text", () => {
  it("every field has a distinct label", () => {
    const labels = Object.values(FIELD_LABELS).map((l) => l.toLowerCase());
    expect(new Set(labels).size).toBe(FIELD_KEYS.length);
  });

  it("turns {Label} into a field and keeps everything else as text", () => {
    expect(textToInlines("See you soon, {First name}. {not a field} {studio name}!", ALL)).toEqual([
      { type: "text", text: "See you soon, " },
      { type: "field", key: "client.firstName" },
      { type: "text", text: ". {not a field} " },
      { type: "field", key: "studio.name" },
      { type: "text", text: "!" },
    ]);
  });

  it("keeps a field the template does not offer as plain text", () => {
    expect(textToInlines("{Full name}", new Set<FieldKey>(["studio.name"]))).toEqual([{ type: "text", text: "{Full name}" }]);
  });

  it("reads paragraphs, lists and dividers", () => {
    expect(textToRich("First line\nsame paragraph\n\n- one\n- {Studio name}\n\n---\n\nLast", ALL)).toEqual([
      { type: "paragraph", children: [{ type: "text", text: "First line same paragraph" }] },
      { type: "list", ordered: false, items: [[{ type: "text", text: "one" }], [{ type: "field", key: "studio.name" }]] },
      { type: "divider" },
      { type: "paragraph", children: [{ type: "text", text: "Last" }] },
    ]);
  });

  it.each(TEMPLATE_KEYS)("round-trips every default text in %s", (key) => {
    const def = TEMPLATES[key];
    const allowed = new Set(def.fields);
    const c = def.defaultContent();
    expect(textToInlines(inlinesToText(c.subject), allowed)).toEqual(c.subject);
    for (const s of c.sections) {
      if ("body" in s) expect(textToRich(richToText(s.body), allowed)).toEqual(s.body);
      for (const k of ["tag", "heading", "title", "label"] as const) {
        if (k in s) {
          const v = (s as unknown as Record<string, Parameters<typeof inlinesToText>[0]>)[k];
          expect(textToInlines(inlinesToText(v), allowed)).toEqual(v);
        }
      }
    }
  });
});

describe("text the editor accepts can be saved", () => {
  const saves = (text: string) => {
    const content = TEMPLATES.appointment_reminder.defaultContent();
    const allowed = new Set(TEMPLATES.appointment_reminder.fields);
    const target = content.sections.find((s) => "body" in s)!;
    const sections = content.sections.map((s) => (s === target ? { ...s, body: textToRich(text, allowed) } : s));
    return parseTemplateContent({ ...content, sections }, "appointment_reminder");
  };

  it("one unbroken paragraph at the editor's limit", () => {
    expect(saves("a".repeat(MESSAGE_TEXT_MAX))).not.toBeNull();
  });

  it.each([
    ["paragraphs", "\n\n", ""],
    ["list lines", "\n", "- "],
  ])("50 %s save, and 51 are named before saving", (_name, joiner, prefix) => {
    const text = (n: number) => Array.from({ length: n }, (_, i) => `${prefix}Line ${i}`).join(joiner);
    expect(messageProblem(textToRich(text(50), ALL))).toBeNull();
    expect(saves(text(50))).not.toBeNull();
    expect(messageProblem(textToRich(text(51), ALL))).toMatch(/ 51 (paragraphs|lines)\. Shorten it to 50 or fewer/);
    expect(saves(text(51))).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { parseBranding, parseTemplateContent } from "@/lib/email/render/parse";
import { TEMPLATE_KEYS, TEMPLATES } from "@/lib/email/render/registry";
import type { TemplateContent } from "@/lib/email/render/types";

const reminder = () => TEMPLATES.appointment_reminder.defaultContent();
const roundTrip = (c: unknown) => parseTemplateContent(JSON.parse(JSON.stringify(c)), "appointment_reminder");

describe("parseTemplateContent", () => {
  it.each(TEMPLATE_KEYS)("accepts the %s default exactly as stored", (key) => {
    const c = TEMPLATES[key].defaultContent();
    expect(parseTemplateContent(JSON.parse(JSON.stringify(c)), key)).toEqual(c);
  });

  it("accepts an owner's edits: reorder, hide a removable section, add text sections", () => {
    const c = reminder();
    const [hero, ...rest] = c.sections;
    c.sections = [hero, ...rest.reverse()];
    const loc = c.sections.find((s) => s.kind === "location")!;
    loc.hidden = true;
    c.sections.push({ id: "parking", kind: "text", title: [{ type: "text", text: "Parking" }], body: [{ type: "paragraph", children: [{ type: "text", text: "Free after 6." }] }] });
    expect(roundTrip(c)).toEqual(c);
  });

  const refused: Array<[string, (c: TemplateContent & Record<string, unknown>) => void]> = [
    ["an unknown key", (c) => { c.extra = 1; }],
    ["a script string where a section goes", (c) => { (c.sections as unknown[]).push("<script>"); }],
    ["a field the template does not offer", (c) => { c.subject.push({ type: "field", key: "client.fullName" }); }],
    ["a client field in the subject", (c) => { c.subject.push({ type: "field", key: "client.firstName" }); }],
    ["a date in the subject", (c) => { c.subject.push({ type: "field", key: "appointment.date" }); }],
    ["a link in the subject", (c) => { c.subject.push({ type: "link", href: "https://example.com", text: "x" }); }],
    ["an empty subject", (c) => { c.subject = [{ type: "text", text: "  " }]; }],
    ["a javascript: link", (c) => { (c.sections.find((s) => s.kind === "policy") as { body: unknown[] }).body = [{ type: "paragraph", children: [{ type: "link", href: "javascript:alert(1)", text: "x" }] }]; }],
    ["the primary action hidden", (c) => { c.sections.find((s) => s.kind === "primaryAction")!.hidden = true; }],
    ["the policy section removed", (c) => { c.sections = c.sections.filter((s) => s.kind !== "policy"); }],
    ["the hero duplicated", (c) => { c.sections.push({ ...c.sections[0], id: "hero-2" }); }],
    ["the hero not first", (c) => { c.sections.push(c.sections.shift()!); }],
    ["a duplicate section id", (c) => { c.sections.push({ id: "hero", kind: "text", title: [], body: [] }); }],
    ["a bad section id", (c) => { c.sections.push({ id: "Bad Id", kind: "text", title: [], body: [] }); }],
    ["six text sections", (c) => { for (let i = 0; i < 6; i++) c.sections.push({ id: `t${i}`, kind: "text", title: [], body: [] }); }],
    ["a portal section on the reminder", (c) => { c.sections.push({ id: "portal", kind: "portal", body: [], label: [] }); }],
    ["an over-long text run", (c) => { c.subject.push({ type: "text", text: "x".repeat(4001) }); }],
  ];
  it.each(refused)("refuses %s", (_label, mutate) => {
    const c = reminder() as TemplateContent & Record<string, unknown>;
    mutate(c);
    expect(roundTrip(c)).toBeNull();
  });

  it("refuses non-objects", () => {
    for (const v of [null, 1, "x", [], undefined]) expect(parseTemplateContent(v, "appointment_reminder")).toBeNull();
  });
});

describe("parseBranding", () => {
  it("accepts a full branding object and normalises colours", () => {
    expect(parseBranding({ designKey: "botanical", primaryColor: "#194637", buttonShape: "pill", displayName: "Fern & Field" })).toEqual({
      designKey: "botanical",
      primaryColor: "#194637",
      buttonShape: "pill",
      displayName: "Fern & Field",
    });
    expect(parseBranding({ primaryColor: "#abcdef" })).toEqual({ primaryColor: "#ABCDEF" });
  });
  it.each([
    ["a logo URL (logos come only from the stored path)", { logoUrl: "https://evil.example/x.png" }],
    ["an unknown design", { designKey: "neon" }],
    ["a non-hex colour", { primaryColor: "red" }],
    ["a CSS injection in a colour", { primaryColor: "#000;background:url(x)" }],
    ["a client field in the signature", { signature: [{ type: "paragraph", children: [{ type: "field", key: "client.firstName" }] }] }],
    ["a long display name", { displayName: "x".repeat(81) }],
  ])("refuses %s", (_label, value) => {
    expect(parseBranding(value)).toBeNull();
  });
});

describe("parseTemplateContent for the cancelled email", () => {
  it("refuses a manage button or a removed cancellation notice", () => {
    const c = TEMPLATES.appointment_cancelled.defaultContent();
    expect(parseTemplateContent(JSON.parse(JSON.stringify(c)), "appointment_cancelled")).toEqual(c);
    const withManage = { ...c, sections: [...c.sections, { id: "manage", kind: "primaryAction", label: [] }] };
    expect(parseTemplateContent(withManage, "appointment_cancelled")).toBeNull();
    const noNotice = { ...c, sections: c.sections.filter((s) => s.kind !== "cancellationNotice") };
    expect(parseTemplateContent(noNotice, "appointment_cancelled")).toBeNull();
  });
});

describe("literal detail tokens", () => {
  it("refuses a subject that would send a raw {First name} to every client", () => {
    const c = TEMPLATES.appointment_reminder.defaultContent();
    for (const text of ["Reminder: {First name}", "See you {first name }", "{Studio name} and {Service}"]) {
      const bad = { ...c, subject: [{ type: "text", text }] };
      expect(parseTemplateContent(bad, "appointment_reminder"), text).toBeNull();
    }
  });
  it("refuses a token left as text in a body or link, and keeps ordinary braces", () => {
    const c = TEMPLATES.booking_confirmation.defaultContent();
    const withText = (text: string) => ({
      ...c,
      sections: [...c.sections.slice(0, -1), { id: "t1", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "text", text }] }] }, c.sections[c.sections.length - 1]],
    });
    expect(parseTemplateContent(withText("Hi {First name}"), "booking_confirmation")).toBeNull();
    expect(parseTemplateContent(withText("Bring {your} water {}"), "booking_confirmation")).not.toBeNull();
  });
});

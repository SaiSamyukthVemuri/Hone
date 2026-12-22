// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { contrastRatio } from "@/lib/email/render/contrast";
import { BRAND_SWATCHES, DESIGNS, resolveTheme } from "@/lib/email/render/designs";
import { EmailRenderError, renderEmail } from "@/lib/email/render/render";
import { renderPreview } from "@/lib/email/render/preview";
import { TEMPLATE_KEYS, TEMPLATES } from "@/lib/email/render/registry";
import { SAMPLE_SCENARIO_KEYS, sampleScenario } from "@/lib/email/render/sample-data";
import { DESIGN_KEYS, type EmailData, type TemplateContent } from "@/lib/email/render/types";
import { plainTextPreview, previewLeaks, simulatedPreview } from "../helpers/email-preview";

const NOW = new Date("2026-12-17T15:00:00Z");

function render(content: TemplateContent, data: EmailData, branding = {}) {
  return renderEmail({ content, data, theme: resolveTheme({ studioName: data.studio.name, global: branding }), now: NOW });
}

function visibleText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const el of doc.querySelectorAll("style")) el.remove();
  const words: string[] = [];
  const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) words.push(walk.currentNode.textContent ?? "");
  return words.join(" ");
}

it("the visible-text reader sees the words of an email and none of its style rules", () => {
  expect(visibleText("<html><head><style>p{color:red}</style></head><body><p>one</p><p>two {{x}}</p></body></html>").trim()).toBe("one two {{x}}");
});

describe("renderEmail across every template, design and sample studio", () => {
  for (const key of TEMPLATE_KEYS) {
    for (const scenarioKey of SAMPLE_SCENARIO_KEYS) {
      for (const designKey of DESIGN_KEYS) {
        it(`${key} / ${scenarioKey} / ${designKey}`, () => {
          const s = sampleScenario(scenarioKey, NOW);
          const out = render(TEMPLATES[key].defaultContent(), s.data, { ...s.branding, designKey });
          expect(out.subject.length).toBeGreaterThan(0);
          for (const body of [visibleText(out.html), out.text]) {
            expect(body).not.toMatch(/\bundefined\b|\bnull\b|\{\{|\}\}|\[object/);
          }
          expect(out.html).not.toMatch(/<script|javascript:|\son[a-z]+\s*=/i);
          expect(out.html).not.toMatch(/<h1[^>]*>\s*<\/h1>|<p[^>]*>\s*<\/p>|<li[^>]*>\s*<\/li>/);
          expect(out.text).toContain("Powered by Hone");
        });
      }
    }
  }
});

describe("subject and inbox preview reveal nothing about the visit, and the booking reference stays in the body only", () => {
  const client = "Zephyrine";
  for (const key of TEMPLATE_KEYS) {
    it(key, () => {
      const s = sampleScenario("multi", NOW);
      const data: EmailData = { ...s.data, client: { firstName: client, fullName: `${client} Sample` }, appointment: { ...s.data.appointment!, serviceName: "Upper Lip Electrolysis" } };
      const a = render(TEMPLATES[key].defaultContent(), data);
      const b = render(TEMPLATES[key].defaultContent(), { ...data, bookingReference: "HN-OTHER" });
      expect(a.subject).not.toMatch(/Zephyrine|Electrolysis|Upper Lip|\b\d{1,2}:\d{2}\b|\b(AM|PM)\b|day\b|December|2026/);
      expect(a.subject).toBe(b.subject);
      expect(b.subject).not.toContain("HN-OTHER");
      for (const preview of [simulatedPreview(a.html), plainTextPreview(a.text)]) {
        expect(previewLeaks(a.subject, preview).concat(/Zephyrine|Upper Lip/.test(preview) ? ["leak"] : [])).toEqual([]);
      }
      if (key === "booking_confirmation" || key === "appointment_reminder") expect(b.text).toContain("Booking reference HN-OTHER");
    });
  }

  it("refuses a subject field other than the studio name", () => {
    const content = { ...TEMPLATES.appointment_reminder.defaultContent(), subject: [{ type: "field" as const, key: "appointment.date" as const }] };
    expect(() => render(content, sampleScenario("default", NOW).data)).toThrow(EmailRenderError);
  });
});

describe("missing information", () => {
  const s = sampleScenario("missing", NOW);
  const out = render(TEMPLATES.appointment_reminder.defaultContent(), s.data);

  it("leaves the name out cleanly and hides sections that have no data", () => {
    expect(out.text).toContain("See you soon.");
    expect(out.text).not.toMatch(/soon, \.|soon,\s*$/m);
    expect(out.text).not.toMatch(/Add to calendar|Booking reference|preferences|Directions|FORMS TO COMPLETE|by .* at /);
  });

  it("falls back to a contact line when no manage link exists", () => {
    expect(out.text).toContain("To change or cancel this appointment, please contact Northside Electrolysis directly.");
  });

  it("refuses to send a subject with an unresolved field", () => {
    const content: TemplateContent = { ...TEMPLATES.appointment_reminder.defaultContent(), subject: [{ type: "field", key: "studio.name" }] };
    expect(() => render(content, { ...s.data, studio: { ...s.data.studio, name: " " } })).toThrow(EmailRenderError);
  });

  it("drops a paragraph whose inserted field has no value, never leaving half a sentence", () => {
    const content: TemplateContent = {
      subject: [{ type: "text", text: "Hello" }],
      sections: [
        { id: "a", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "text", text: "Call us at " }, { type: "field", key: "studio.phone" }] }] },
        { id: "b", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "text", text: "Talk soon." }] }] },
      ],
      footer: { contact: false },
    };
    const r = render(content, s.data);
    expect(r.text).not.toContain("Call us at");
    expect(r.text).toContain("Talk soon.");
  });
});

describe("cancellation policy uses the studio's notice period and time zone", () => {
  const base = sampleScenario("default", NOW).data;
  const startsAt = new Date("2026-12-19T17:30:00Z");
  const withPolicy = (policy: EmailData["policy"], now = NOW): string =>
    renderEmail({
      content: TEMPLATES.appointment_reminder.defaultContent(),
      data: { ...base, appointment: { ...base.appointment!, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), timeZone: "America/Toronto" }, policy },
      theme: resolveTheme({ studioName: base.studio.name }),
      now,
    }).text;

  it("states the exact deadline and fee", () => {
    expect(withPolicy({ noticeHours: 24, cancellationFee: "$25.00 CAD", noShowFee: null })).toContain(
      "Please reschedule or cancel by Friday, December 18 at 12:30 PM EST to avoid a late cancellation fee of $25.00 CAD.",
    );
  });

  it("never hardcodes 24 hours", () => {
    expect(withPolicy({ noticeHours: 48, cancellationFee: null, noShowFee: null })).toContain("by Thursday, December 17 at 12:30 PM EST.");
  });

  it("shows no fee wording when no fee applies", () => {
    const text = withPolicy({ noticeHours: 24, cancellationFee: null, noShowFee: null });
    expect(text).not.toMatch(/fee/i);
  });

  it("does not offer a deadline that has already passed", () => {
    const late = new Date("2026-12-19T16:00:00Z");
    expect(withPolicy({ noticeHours: 24, cancellationFee: null, noShowFee: null }, late)).not.toContain("Cancellation policy");
    expect(withPolicy({ noticeHours: 24, cancellationFee: "$25.00 CAD", noShowFee: null }, late)).toContain("may apply");
  });

  it("labels daylight time correctly", () => {
    const summer = new Date("2026-07-10T17:30:00Z");
    const text = renderEmail({
      content: TEMPLATES.appointment_reminder.defaultContent(),
      data: { ...base, appointment: { ...base.appointment!, startsAt: summer, endsAt: new Date(summer.getTime() + 1_800_000), timeZone: "America/Toronto" } },
      theme: resolveTheme({ studioName: base.studio.name }),
      now: new Date("2026-07-01T00:00:00Z"),
    }).text;
    expect(text).toContain("1:30 PM EDT");
  });
});

describe("safety", () => {
  const s = sampleScenario("default", NOW);

  it("escapes studio-controlled text", () => {
    const data = { ...s.data, studio: { ...s.data.studio, name: `<img src=x onerror=alert(1)>` } };
    const out = render(TEMPLATES.booking_confirmation.defaultContent(), data);
    expect(out.html).not.toContain("<img src=x");
    expect(out.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("drops unsafe link and button destinations", () => {
    const content: TemplateContent = {
      subject: [{ type: "text", text: "Hi" }],
      sections: [
        { id: "t", kind: "text", title: [], body: [{ type: "paragraph", children: [{ type: "link", href: "javascript:alert(1)", text: "Click" }] }] },
        { id: "m", kind: "primaryAction", label: [{ type: "text", text: "Manage appointment" }] },
      ],
      footer: { contact: false },
    };
    const out = render(content, { ...s.data, actions: { manage: "javascript:alert(1)" } });
    expect(out.html).not.toMatch(/javascript:/i);
    expect(out.text).toContain("Click");
  });

  it.each(["booking_confirmation", "appointment_reminder"] as const)("%s: the studio's own button text reaches the reschedule button, and the preview shows the links clients get", (key) => {
    const content = TEMPLATES[key].defaultContent();
    const data = { ...s.data, actions: { reschedule: "https://hone.example/r", cancel: "https://hone.example/c" } };
    expect(render(content, data).text).toContain("Reschedule: https://hone.example/r");
    const edited: TemplateContent = { ...content, sections: content.sections.map((x) => (x.kind === "primaryAction" ? { ...x, label: [{ type: "text", text: "Change my visit" }] } : x)) };
    const out = render(edited, data);
    expect(out.text).toContain("Change my visit: https://hone.example/r");
    expect(out.html).toContain(">Change my visit &rarr;</a>");
    expect(out.html).not.toContain("Reschedule");
    const preview = renderPreview({ templateKey: key, designKey: "hone_default", source: "default", studio: { name: "X", timezone: "America/Toronto", address: null, contactEmail: null }, test: false, assetOrigin: null });
    expect(preview.text).toMatch(/Reschedule: .*\nCancel: /);
    expect(preview.text).not.toContain("Manage appointment");
  });

  it("keeps calendar entries free of treatment details", () => {
    const multi = sampleScenario("multi", NOW).data;
    expect(decodeURIComponent(multi.actions.addToCalendar!)).not.toContain("Laser");
  });

  it("marks a test email in the subject and the body", () => {
    const out = render(TEMPLATES.booking_confirmation.defaultContent(), { ...s.data, test: true });
    expect(out.subject.startsWith("[TEST] ")).toBe(true);
    expect(out.text).toContain("TEST EMAIL");
  });
});

describe("branding", () => {
  it("shows the studio name when there is no logo", () => {
    const out = render(TEMPLATES.booking_confirmation.defaultContent(), sampleScenario("default", NOW).data);
    expect(out.html).toMatch(/>Northside Electrolysis<\/span>/);
    expect(out.html).not.toContain("<img");
  });

  it("replaces an unreadable button colour", () => {
    const theme = resolveTheme({ studioName: "X", global: { buttonColor: "#BBBBBB" } });
    expect(contrastRatio(theme.onButton, theme.button)).toBeGreaterThanOrEqual(4.5);
  });

  it("lets a template override win over global branding without changing the global", () => {
    const global = { designKey: "botanical" as const, primaryColor: "#2F4A3A" as const };
    expect(resolveTheme({ studioName: "X", global, override: { primaryColor: "#7A1F3D" } }).brand).toBe("#7A1F3D");
    expect(resolveTheme({ studioName: "X", global }).brand).toBe("#2F4A3A");
  });

  it("keeps every design and every swatch readable", () => {
    for (const designKey of Object.keys(DESIGNS) as Array<keyof typeof DESIGNS>) {
      for (const primaryColor of [undefined, ...BRAND_SWATCHES, "#F5E6A8" as const]) {
        const th = resolveTheme({ studioName: "X", global: { designKey, ...(primaryColor ? { primaryColor } : {}) } });
        expect(contrastRatio(th.heroText, th.heroBackground)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(th.onButton, th.button)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(th.ink, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(th.text, th.card)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("appointment moved and cancelled", () => {
  const theme = () => resolveTheme({ studioName: "Northside Electrolysis" });
  it("a moved appointment shows the new time in the hero and the old one crossed out", () => {
    const s = sampleScenario("default", NOW);
    const r = renderEmail({ content: TEMPLATES.appointment_rescheduled.defaultContent(), theme: theme(), data: s.data, now: NOW });
    const before = s.data.change!.previousStartsAt!;
    expect(r.html).toMatch(/<s>[^<]+<\/s>/);
    expect(r.text).toContain("Previously: ");
    expect(r.text).toContain(before.getUTCFullYear().toString());
    expect(r.subject).toContain("has moved");
  });
  it("without a previous time the section is left out, not left blank", () => {
    const s = sampleScenario("default", NOW);
    const r = renderEmail({ content: TEMPLATES.appointment_rescheduled.defaultContent(), theme: theme(), data: { ...s.data, change: null }, now: NOW });
    expect(r.html).not.toContain("<s>");
    expect(r.html).not.toContain(">Previously<");
  });
  it.each([
    ["client", "You cancelled this appointment."],
    ["studio", "Northside Electrolysis cancelled this appointment."],
    [null, "This appointment is cancelled."],
  ] as const)("says who cancelled (%s)", (by, line) => {
    const s = sampleScenario("default", NOW);
    const data = { ...s.data, studio: { ...s.data.studio, name: "Northside Electrolysis" }, change: { previousStartsAt: null, cancelledBy: by } };
    const r = renderEmail({ content: TEMPLATES.appointment_cancelled.defaultContent(), theme: theme(), data, now: NOW });
    expect(r.text).toContain(line);
  });
  it("a cancelled email never offers to manage, reschedule or cancel, even when those links exist", () => {
    const s = sampleScenario("default", NOW);
    const data = { ...s.data, actions: { ...s.data.actions, manage: "https://example.com/m", reschedule: "https://example.com/r", cancel: "https://example.com/c" } };
    const r = renderEmail({ content: TEMPLATES.appointment_cancelled.defaultContent(), theme: theme(), data, now: NOW });
    expect(r.html).not.toContain("https://example.com/m");
    expect(r.html).not.toContain("https://example.com/r");
    expect(r.html).not.toContain("https://example.com/c");
    expect(r.html).toContain("Book a new appointment");
  });
});

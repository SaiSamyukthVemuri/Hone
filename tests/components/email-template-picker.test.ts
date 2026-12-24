// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { TemplatePicker } = await import("@/app/(app)/settings/messages/email-templates/TemplatePicker");
const { TEMPLATE_GROUPS, TEMPLATE_KEYS, TEMPLATES, sampleCaption } = await import("@/lib/email/render/registry");
const { renderPreview } = await import("@/lib/email/render/preview");

const NOW = new Date("2026-12-17T15:00:00Z");
const STUDIO = { name: "Sample Studio", timezone: "America/Toronto", address: "1 Sample Street, Toronto, ON", contactEmail: null };

function groups() {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(createElement(TemplatePicker, { value: "waitlist_invitation", path: "/x", locked: false }));
  return [...host.querySelectorAll("optgroup")].map((g) => ({ label: g.label, options: [...g.querySelectorAll("option")].map((o) => o.value) }));
}

describe("grouped email selector", () => {
  it("groups emails by category in a fixed order and lists every email once", () => {
    const shown = groups();
    expect(shown.map((g) => g.label)).toEqual(["Booking", "Waitlist", "Intake and consent", "Portal", "Payments", "Care"]);
    expect(shown.flatMap((g) => g.options).sort()).toEqual([...TEMPLATE_KEYS].sort());
    expect(shown.find((g) => g.label === "Waitlist")?.options).toEqual(["waitlist_invitation", "waitlist_confirmation", "waitlist_invitation_reminder", "waitlist_invitation_withdrawn"]);
    expect(shown.find((g) => g.label === "Intake and consent")?.options).toEqual(["intake_reminder", "intake_request"]);
  });

  it("marks an email Hone doesn't send yet, and one whose design isn't used yet", () => {
    const html = renderToStaticMarkup(createElement(TemplatePicker, { value: "waitlist_invitation", path: "/x", locked: false }));
    expect(html).toContain(">Waitlist confirmation (design not used yet)</option>");
    expect(html).toContain(">Refund confirmation (not sent yet)</option>");
    expect(html).toContain(">Booking confirmation</option>");
  });

  it("shows only categories that hold an email", () => {
    expect(TEMPLATE_GROUPS).toEqual(["Booking", "Waitlist", "Intake and consent", "Portal", "Payments", "Care"]);
    for (const g of groups()) expect(g.options.length, g.label).toBeGreaterThan(0);
  });

  it("describes the sample each email previews with", () => {
    expect(sampleCaption("appointment_reminder")).toBe("Preview uses a sample booking. Nothing is sent.");
    expect(sampleCaption("waitlist_invitation")).toBe("Preview uses a sample waitlist client. Nothing is sent.");
    expect(sampleCaption("intake_request")).toBe("Preview uses a sample intake form request. Nothing is sent.");
    expect(sampleCaption("refund_confirmation")).toBe("Preview uses a sample refund. Nothing is sent.");
    expect(sampleCaption("portal_message")).toBe("Preview uses a sample portal message. Nothing is sent.");
  });

  it.each(TEMPLATE_KEYS.filter((k) => TEMPLATES[k].sample !== "booking"))("%s previews with no booking details", (key) => {
    const r = renderPreview({ templateKey: key, designKey: "hone_default", source: "studio", studio: STUDIO, test: false, assetOrigin: null, now: NOW });
    for (const leak of ["Booking reference", "HN-7Q4K2", "Electrolysis", "2:30 PM", "Add to calendar"]) expect(r.text, leak).not.toContain(leak);
  });
});

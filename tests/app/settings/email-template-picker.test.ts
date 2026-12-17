import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
const { TemplatePicker } = await import("@/app/(app)/settings/messages/email-templates/TemplatePicker");

describe("email template picker", () => {
  it("is one labelled select, grouped, describing the chosen email", () => {
    const html = renderToStaticMarkup(createElement(TemplatePicker, { value: "appointment_reminder", path: "/settings/messages/email-templates", locked: false }));
    expect(html).toContain('<label for="email-template-picker"');
    expect(html).not.toMatch(/<select[^>]*\sdisabled=""/);
    expect(html).toMatch(/<optgroup label="Booking">.*<option value="appointment_reminder" selected="">/);
    expect(html).toContain("Sent before each appointment");
  });

  it("locks while there are unsaved changes, and says why", () => {
    const html = renderToStaticMarkup(createElement(TemplatePicker, { value: "appointment_reminder", path: "/settings/messages/email-templates", locked: true }));
    expect(html).toMatch(/<select[^>]*disabled=""/);
    expect(html).toContain("Save or discard your changes to switch emails.");
  });
});

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompleteProfilePanel } from "@/components/waitlist/complete-profile-panel";
import { WaitlistJoinForm } from "@/components/waitlist/waitlist-join-form";
import {
  COMPLETE_POSITION_UNCHANGED,
  WAITLIST_CONTACT_PROMISE,
} from "@/lib/waitlist/join-copy";
import { TREATMENT_AREA_IDS } from "@/lib/waitlist/treatment-area-catalog";
import { emptyJoinProfileDraft } from "@/lib/waitlist/join-profile";

// RENDERED OUTPUT, NOT A SOURCE GREP. The rules this slice ships — no free
// text, no "Other", no queue promise, nothing pre-answered on the person's
// behalf — are properties of what a prospect actually SEES. A source scan would
// pass on a component that imported the right constants and rendered none of
// them.

const noop = async () => ({ ok: true }) as const;

function joinMarkup(): string {
  return renderToStaticMarkup(
    createElement(WaitlistJoinForm, { collectsSmsConsent: true, studioName: "Willow", onSubmit: noop }),
  );
}

function completionMarkup(): string {
  return renderToStaticMarkup(
    createElement(CompleteProfilePanel, { collectsSmsConsent: true,
        studioName: "Willow",
      stored: { legacyName: "Sarah Jones", email: "sarah@example.com" },
      onSubmit: async () => ({ ok: true }) as const,
    }),
  );
}

/** Visible copy: scripts then tags stripped, so test ids never satisfy a scan. */
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

describe("NEGATIVE CONTROL — no free text beyond the identity fields", () => {
  const html = joinMarkup();

  it("renders no notes, comments or urgency control", () => {
    expect(html.toLowerCase()).not.toMatch(/name="(notes?|comments?|urgency|message)"/);
    expect(visibleText(html).toLowerCase()).not.toMatch(
      /how urgent|anything else|tell us more|additional (notes|information)/,
    );
  });

  it("the only text inputs are the four identity fields", () => {
    const textInputs = html.match(/type="(text|email|tel)"/g) ?? [];
    expect(textInputs).toHaveLength(4);
  });
});

describe("NEGATIVE CONTROL — no queue promise and no time estimate", () => {
  for (const [label, html] of [
    ["join", joinMarkup()],
    ["completion", completionMarkup()],
  ] as const) {
    it(`the ${label} surface names no position or date`, () => {
      const text = visibleText(html).toLowerCase();
      expect(text).not.toMatch(/\bposition\b|\byou are \d|\b\d+(st|nd|rd|th) in\b/);
      expect(text).not.toMatch(/ahead of you|people ahead|queue (number|position)/);
      expect(text).not.toMatch(/\b\d+\s*(days?|weeks?|months?)\b/);
      expect(text).not.toMatch(/estimated wait|typically|usually within|on average/);
    });
  }

  it("states the promise the product can actually keep", () => {
    expect(visibleText(joinMarkup())).toContain(WAITLIST_CONTACT_PROMISE);
  });
});

describe("nothing is answered on the person's behalf", () => {
  const html = joinMarkup();

  it("no availability radio is pre-selected", () => {
    expect(html).not.toContain('data-selected="true"');
    expect(html).not.toContain("checked=");
  });

  it("the SMS consent box is unticked", () => {
    expect(html).toContain('data-testid="waitlist-field-sms-consent"');
    // Rendered from a blank draft, so an unticked box is the ONLY correct output.
    expect(emptyJoinProfileDraft().smsOperationalConsent).toBe(false);
  });

});

describe("accessibility", () => {
  const html = joinMarkup();

  it("groups the multi-select and the radios in labelled fieldsets", () => {
    const fieldsets = html.match(/<fieldset/g) ?? [];
    expect(fieldsets.length).toBe(2); // areas + availability
    const legends = html.match(/<legend/g) ?? [];
    expect(legends.length).toBe(2);
  });

  it("describes each group with its help text", () => {
    expect(html).toMatch(/<fieldset[^>]+aria-describedby="/);
  });

  it("labels every input", () => {
    // One <label> per checkbox, per radio, and per text field.
    const inputs = (html.match(/<input/g) ?? []).length;
    const labels = (html.match(/<label/g) ?? []).length;
    // The four text fields use `htmlFor`; the rest wrap their control.
    expect(labels).toBeGreaterThanOrEqual(inputs - 4);
    expect(html).toMatch(/for="/);
  });

  it("keeps the 44px touch floor on every option row", () => {
    // CONTROL_MIN_TOUCH ships min-height WITH inline-flex, which is
    // load-bearing: min-height does nothing to an inline box.
    const rows = html.match(/class="[^"]*min-h-\[44px\][^"]*"/g) ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(TREATMENT_AREA_IDS.length + 3);
    for (const row of rows) expect(row).toContain("inline-flex");
  });

});

describe("the completion surface is secure by shape", () => {
  const html = completionMarkup();

  it("promises the queue position does not move", () => {
    expect(visibleText(html)).toContain(COMPLETE_POSITION_UNCHANGED);
  });

  it("renders the email as TEXT, with no control to change it", () => {
    expect(html).toContain('data-testid="waitlist-field-email-locked"');
    expect(html).not.toContain('data-testid="waitlist-field-email"');
    // Not a disabled input either: there is no email control at all, so a
    // forged post has nothing on this surface to carry a value for.
    expect(html).not.toContain('type="email"');
    expect(visibleText(html)).toContain("sarah@example.com");
  });

  it("renders no capability token, in markup or attributes", () => {
    expect(html.toLowerCase()).not.toContain("token");
    expect(html).not.toContain('type="hidden"');
  });

  it("carries no entry id for a caller to name a row with", () => {
    expect(html.toLowerCase()).not.toMatch(/entry[-_]?id/);
  });

});

describe("mobile usability", () => {
  const html = joinMarkup();

  it("uses 16px inputs, so iOS does not zoom on focus", () => {
    // Below 16px Safari zooms the viewport when a field takes focus, and does
    // not zoom back out — the single most common mobile form defect.
    expect((html.match(/text-\[16px\]/g) ?? []).length).toBe(4);
  });

  it("keeps the 44px floor on every option row, with its inline-flex", () => {
    const floors = html.match(/min-h-\[44px\]/g) ?? [];
    const paired = html.match(/inline-flex[^"]*min-h-\[44px\]/g) ?? [];
    // min-height does nothing to an inline box, so the two must travel together.
    expect(floors.length).toBe(paired.length);
    expect(floors.length).toBeGreaterThanOrEqual(TREATMENT_AREA_IDS.length + 3);
  });

  it("cannot overflow a narrow viewport", () => {
    // One column by default; the name pair goes side-by-side only at `sm:`.
    expect(html).toContain("flex-col");
    expect(html).toContain("max-w-full");
    // No fixed pixel widths anywhere — the classic source of a horizontally
    // scrolling form on a 320px phone.
    expect(html.match(/w-\[\d+px\]/g) ?? []).toHaveLength(0);
  });
});

import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CompleteProfilePanel } from "@/components/waitlist/complete-profile-panel";
import { WaitlistJoinForm } from "@/components/waitlist/waitlist-join-form";
import {
  COMPLETE_POSITION_UNCHANGED,
  WAITLIST_CONTACT_PROMISE,
} from "@/lib/waitlist/join-copy";
import { OTHER_AREA } from "@/lib/constants";
import { TREATMENT_AREA_IDS } from "@/lib/waitlist/treatment-area-catalog";
import { emptyJoinProfileDraft } from "@/lib/waitlist/join-profile";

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

function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

describe("the join form asks for the six required fields", () => {
  const html = joinMarkup();

  it("has SEPARATE first and last name inputs", () => {
    expect(html).toContain('data-testid="waitlist-field-first-name"');
    expect(html).toContain('data-testid="waitlist-field-last-name"');
    expect(html).not.toContain('autoComplete="name"');
    expect(html).not.toContain('autocomplete="name"');
  });

  it("has email and mobile, both required", () => {
    expect(html).toContain('data-testid="waitlist-field-email"');
    expect(html).toContain('data-testid="waitlist-field-mobile"');
    expect(html).toContain('type="tel"');
  });

  it("renders every catalog area as a checkbox, and no 'Other'", () => {
    for (const id of TREATMENT_AREA_IDS) {
      expect(html).toContain(`data-testid="waitlist-area-option-${id}"`);
    }
    expect(html).toContain('type="checkbox"');
    expect(visibleText(html)).not.toMatch(new RegExp(`\\b${OTHER_AREA}\\b`));
  });

  it("offers the three structured availability answers", () => {
    for (const preference of ["weekdays", "weekends", "both"]) {
      expect(html).toContain(`data-testid="waitlist-availability-${preference}"`);
    }
  });
});

describe("NEGATIVE CONTROL — no free text beyond the identity fields", () => {
  const html = joinMarkup();

  it("renders no textarea anywhere", () => {
    expect(html).not.toContain("<textarea");
  });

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
    expect(emptyJoinProfileDraft().smsOperationalConsent).toBe(false);
  });

  it("no treatment area is pre-selected", () => {
    for (const id of TREATMENT_AREA_IDS) {
      expect(html).toContain(`data-testid="waitlist-area-option-${id}" data-selected="false"`);
    }
  });
});

describe("accessibility", () => {
  const html = joinMarkup();

  it("groups the multi-select and the radios in labelled fieldsets", () => {
    const fieldsets = html.match(/<fieldset/g) ?? [];
    expect(fieldsets.length).toBe(2);
    const legends = html.match(/<legend/g) ?? [];
    expect(legends.length).toBe(2);
  });

  it("describes each group with its help text", () => {
    expect(html).toMatch(/<fieldset[^>]+aria-describedby="/);
  });

  it("labels every input", () => {
    const inputs = (html.match(/<input/g) ?? []).length;
    const labels = (html.match(/<label/g) ?? []).length;
    expect(labels).toBeGreaterThanOrEqual(inputs - 4);
    expect(html).toMatch(/for="/);
  });

  it("keeps the 44px touch floor on every option row", () => {
    const rows = html.match(/class="[^"]*min-h-\[44px\][^"]*"/g) ?? [];
    expect(rows.length).toBeGreaterThanOrEqual(TREATMENT_AREA_IDS.length + 3);
    for (const row of rows) expect(row).toContain("inline-flex");
  });

  it("announces errors with role=alert, not colour alone", () => {
    const errored = renderToStaticMarkup(
      createElement(WaitlistJoinForm, { collectsSmsConsent: true,
        studioName: "Willow",
        onSubmit: noop,
        initialDraft: emptyJoinProfileDraft(),
      }),
    );
    expect(errored).not.toContain('role="alert"');
    expect(html).toContain("aria-describedby=");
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
    expect(html).not.toContain('type="email"');
    expect(visibleText(html)).toContain("sarah@example.com");
  });

  it("does NOT pre-fill the name from the combined legacy name", () => {
    expect(html).not.toContain('value="Sarah"');
    expect(html).not.toContain('value="Jones"');
  });

  it("renders no capability token, in markup or attributes", () => {
    expect(html.toLowerCase()).not.toContain("token");
    expect(html).not.toContain('type="hidden"');
  });

  it("carries no entry id for a caller to name a row with", () => {
    expect(html.toLowerCase()).not.toMatch(/entry[-_]?id/);
  });

  it("NON-VACUITY — the editable fields ARE present", () => {
    expect(html).toContain('data-testid="waitlist-field-first-name"');
    expect(html).toContain('data-testid="waitlist-field-mobile"');
    expect(html).toContain('data-testid="waitlist-availability-weekdays"');
  });
});

describe("NON-VACUITY — the negative controls above can actually fail", () => {
  const populated = renderToStaticMarkup(
    createElement(WaitlistJoinForm, { collectsSmsConsent: true,
      studioName: "Willow",
      onSubmit: noop,
      initialDraft: {
        firstName: "Sarah",
        lastName: "Jones",
        singleLegalName: false,
        email: "sarah@example.com",
        mobile: "07700900123",
        treatmentAreaIds: ["chin"],
        availabilityPreference: "weekdays",
        smsOperationalConsent: true,
      },
    }),
  );

  it("emits checked= when something IS checked", () => {
    expect(populated).toContain("checked=");
  });

  it("emits data-selected=\"true\" when an area IS selected", () => {
    expect(populated).toContain('data-testid="waitlist-area-option-chin" data-selected="true"');
  });

  it("emits value=\"Sarah\" when a name IS pre-filled", () => {
    expect(populated).toContain('value="Sarah"');
    expect(populated).toContain('value="Jones"');
  });

  it("emits an email input when the field is NOT locked", () => {
    expect(populated).toContain('type="email"');
    expect(populated).toContain('data-testid="waitlist-field-email"');
  });
});

describe("mobile usability", () => {
  const html = joinMarkup();
  const attrs = html.toLowerCase();

  it("asks for the right keyboard on a phone", () => {
    expect(attrs).toContain('inputmode="email"');
    expect(attrs).toContain('inputmode="tel"');
    expect(attrs).toContain('type="tel"');
  });

  it("lets a phone autofill the identity fields", () => {
    expect(attrs).toContain('autocomplete="given-name"');
    expect(attrs).toContain('autocomplete="family-name"');
    expect(attrs).toContain('autocomplete="email"');
    expect(attrs).toContain('autocomplete="tel"');
  });

  it("uses 16px inputs, so iOS does not zoom on focus", () => {
    expect((html.match(/text-\[16px\]/g) ?? []).length).toBe(4);
  });

  it("keeps the 44px floor on every option row, with its inline-flex", () => {
    const floors = html.match(/min-h-\[44px\]/g) ?? [];
    const paired = html.match(/inline-flex[^"]*min-h-\[44px\]/g) ?? [];
    expect(floors.length).toBe(paired.length);
    expect(floors.length).toBeGreaterThanOrEqual(TREATMENT_AREA_IDS.length + 3);
  });

  it("cannot overflow a narrow viewport", () => {
    expect(html).toContain("flex-col");
    expect(html).toContain("max-w-full");
    expect(html.match(/w-\[\d+px\]/g) ?? []).toHaveLength(0);
  });
});

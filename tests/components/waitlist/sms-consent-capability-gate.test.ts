import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ProfileFields } from "@/components/waitlist/profile-fields";
import { WaitlistJoinForm } from "@/components/waitlist/waitlist-join-form";
import { CompleteProfilePanel } from "@/components/waitlist/complete-profile-panel";
import { emptyJoinProfileDraft } from "@/lib/waitlist/join-profile";
import { joinCollectionNotice } from "@/lib/waitlist/join-copy";
import type { StoredWaitlistProfile } from "@/lib/waitlist/join-profile";

const ROOT = path.resolve(__dirname, "../../..");
const src = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

const STORED: StoredWaitlistProfile = {
  firstName: null,
  lastName: null,
  legacyName: "Old Name",
  email: "legacy@example.com",
  mobile: null,
  treatmentAreaIds: null,
  availabilityPreference: null,
};

const CONSENT_BLOCK = "waitlist-sms-consent";
const CONSENT_INPUT = "waitlist-field-sms-consent";

describe("the consent control appears only when the binding can honour a STOP", () => {
  it("ProfileFields renders NO consent control when the capability is false", () => {
    const html = renderToStaticMarkup(
      createElement(ProfileFields, {
        draft: emptyJoinProfileDraft(),
        errors: {},
        onChange: () => {},
        collectsSmsConsent: false,
      }),
    );
    expect(html).not.toContain(CONSENT_BLOCK);
    expect(html).not.toContain(CONSENT_INPUT);
  });

  it("ProfileFields renders it when the capability is true", () => {
    const html = renderToStaticMarkup(
      createElement(ProfileFields, {
        draft: emptyJoinProfileDraft(),
        errors: {},
        onChange: () => {},
        collectsSmsConsent: true,
      }),
    );
    expect(html).toContain(CONSENT_BLOCK);
    expect(html).toContain(CONSENT_INPUT);
  });

  it("the rest of the profile still renders when consent is withheld", () => {
    const html = renderToStaticMarkup(
      createElement(ProfileFields, {
        draft: emptyJoinProfileDraft(),
        errors: {},
        onChange: () => {},
        collectsSmsConsent: false,
      }),
    );
    for (const field of [
      "waitlist-field-first-name",
      "waitlist-field-last-name",
      "waitlist-profile-fields",
    ]) {
      expect(html, field).toContain(field);
    }
  });

  it("a draft already carrying consent cannot smuggle the control back", () => {
    const html = renderToStaticMarkup(
      createElement(ProfileFields, {
        draft: { ...emptyJoinProfileDraft(), smsOperationalConsent: true },
        errors: {},
        onChange: () => {},
        collectsSmsConsent: false,
      }),
    );
    expect(html).not.toContain(CONSENT_BLOCK);
    expect(html).not.toContain(CONSENT_INPUT);
  });
});

describe("both shipped surfaces pass the capability through", () => {
  for (const [name, render] of [
    [
      "WaitlistJoinForm",
      (on: boolean) =>
        renderToStaticMarkup(
          createElement(WaitlistJoinForm, {
            studioName: "Willow",
            onSubmit: async () => ({ ok: true }) as const,
            collectsSmsConsent: on,
          }),
        ),
    ],
    [
      "CompleteProfilePanel",
      (on: boolean) =>
        renderToStaticMarkup(
          createElement(CompleteProfilePanel, {
            studioName: "Willow",
            stored: STORED,
            onSubmit: async () => ({ ok: true }) as const,
            collectsSmsConsent: on,
          }),
        ),
    ],
  ] as const) {
    it(`${name} withholds the control when the capability is false`, () => {
      expect(render(false)).not.toContain(CONSENT_INPUT);
    });

    it(`${name} offers it when the capability is true`, () => {
      expect(render(true)).toContain(CONSENT_INPUT);
    });
  }
});

describe("the disclosure enumerates only what is actually collected", () => {
  const TEXT_CLAUSE = "whether you agreed to text messages";

  it("omits the consent clause when the question is not asked", () => {
    expect(joinCollectionNotice(false)).not.toContain(TEXT_CLAUSE);
  });

  it("includes it when the question IS asked", () => {
    expect(joinCollectionNotice(true)).toContain(TEXT_CLAUSE);
  });

  it("both wordings still enumerate the fields that are always collected", () => {
    for (const on of [true, false]) {
      const notice = joinCollectionNotice(on);
      for (const field of ["name", "email", "mobile number", "treatment areas", "availability"]) {
        expect(notice, `${on}: ${field}`).toContain(field);
      }
      expect(notice, `${on}: purpose`).toContain("to manage this waitlist");
    }
  });

  for (const [name, render] of [
    [
      "WaitlistJoinForm",
      (on: boolean) =>
        renderToStaticMarkup(
          createElement(WaitlistJoinForm, {
            studioName: "Willow",
            onSubmit: async () => ({ ok: true }) as const,
            collectsSmsConsent: on,
          }),
        ),
    ],
    [
      "CompleteProfilePanel",
      (on: boolean) =>
        renderToStaticMarkup(
          createElement(CompleteProfilePanel, {
            studioName: "Willow",
            stored: STORED,
            onSubmit: async () => ({ ok: true }) as const,
            collectsSmsConsent: on,
          }),
        ),
    ],
  ] as const) {
    it(`${name} renders a notice that matches its own question`, () => {
      expect(render(false)).not.toContain(TEXT_CLAUSE);
      expect(render(true)).toContain(TEXT_CLAUSE);
    });
  }
});

describe("the capability cannot be acquired by omission", () => {
  it("every surface declares the prop as REQUIRED, not defaulted", () => {
    for (const file of [
      "components/waitlist/profile-fields.tsx",
      "components/waitlist/waitlist-join-form.tsx",
      "components/waitlist/complete-profile-panel.tsx",
    ]) {
      const text = src(file);
      expect(text, `${file} declares the prop`).toMatch(
        /collectsSmsConsent:\s*boolean;/,
      );
      expect(text, `${file} must not make it optional`).not.toMatch(
        /collectsSmsConsent\?\s*:/,
      );
      expect(text, `${file} must not default it`).not.toMatch(
        /collectsSmsConsent\s*=\s*(true|false)/,
      );
    }
  });

  it("the control lives behind the gate, not beside it", () => {
    const text = src("components/waitlist/profile-fields.tsx");
    const gate = text.indexOf("{collectsSmsConsent && (");
    const block = text.indexOf(`data-testid="${CONSENT_BLOCK}"`);
    expect(gate, "the gate exists").toBeGreaterThan(-1);
    expect(block, "the block exists").toBeGreaterThan(-1);
    expect(block, "the block is inside the gate").toBeGreaterThan(gate);
  });
});

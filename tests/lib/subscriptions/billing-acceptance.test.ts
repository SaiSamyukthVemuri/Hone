import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  billingRuntimeEnabled,
  checkoutAllowedFor,
  isSelfServeCheckoutEnabled,
  parseBillingAcceptanceEmails,
} from "@/lib/subscriptions/plans";
import { getPlanChoices } from "@/lib/subscriptions/plan-selection";

// Controlled live acceptance: HONE_BILLING_ACCEPTANCE_EMAILS lets only the named buyers reach paid checkout while
// HONE_SELF_SERVE_CHECKOUT_ENABLED (public signup) stays off. Every rule here fails closed. Synthetic addresses only.

const LIST = "HONE_BILLING_ACCEPTANCE_EMAILS";
const FLAG = "HONE_SELF_SERVE_CHECKOUT_ENABLED";
const SECRET = { HONE_BILLING_WEBHOOK_SECRET: "whsec_fixture" };
const buyer = "buyer+acceptance@example.test";

describe("parseBillingAcceptanceEmails", () => {
  it("trims, lowercases and de-duplicates entries", () => {
    expect([...parseBillingAcceptanceEmails("  Buyer+Acceptance@Example.TEST , second@example.test,buyer+acceptance@example.test ")])
      .toEqual([buyer, "second@example.test"]);
  });

  it.each([undefined, "", "   ", ",", " , ,"])("admits no one for an unset or empty list (%j)", (raw) => {
    expect(parseBillingAcceptanceEmails(raw).size).toBe(0);
  });

  it("ignores empty segments, so a trailing comma does not void the list", () => {
    expect([...parseBillingAcceptanceEmails(buyer + ",")]).toEqual([buyer]);
  });

  it.each([
    "*",
    "*@example.test",
    "@example.test",
    "example.test",
    "a@b@example.test",
    "a b@example.test",
    "a@example",
    "a@.test",
    "\"quoted\"@example.test",
    "a".repeat(250) + "@example.test",
  ])("one malformed entry (%j) voids the whole list", (bad) => {
    expect(parseBillingAcceptanceEmails(`${buyer},${bad}`).size).toBe(0);
    expect(parseBillingAcceptanceEmails(`${bad},${buyer}`).size).toBe(0);
  });

  it("separates entries only by commas", () => {
    expect(parseBillingAcceptanceEmails(`${buyer};second@example.test`).size).toBe(0);
    expect(parseBillingAcceptanceEmails(`${buyer} second@example.test`).size).toBe(0);
  });
});

describe("checkoutAllowedFor", () => {
  const listed = { ...SECRET, [LIST]: buyer };

  it("admits no one, listed or public, without a webhook signing secret", () => {
    expect(checkoutAllowedFor({ [LIST]: buyer }, buyer)).toBe(false);
    expect(checkoutAllowedFor({ [FLAG]: "true" }, buyer)).toBe(false);
  });

  it("admits a listed email with the public flag off, whatever its case or whitespace", () => {
    expect(checkoutAllowedFor(listed, buyer)).toBe(true);
    expect(checkoutAllowedFor(listed, "  BUYER+Acceptance@example.test ")).toBe(true);
    expect(checkoutAllowedFor({ ...listed, [FLAG]: "false" }, buyer)).toBe(true);
  });

  it("refuses an unlisted email, a near match and a missing email", () => {
    for (const email of ["other@example.test", "buyer@example.test", "buyer+acceptance@example.test.evil", "", null, undefined]) {
      expect(checkoutAllowedFor(listed, email)).toBe(false);
    }
  });

  it("admits no one when the list is unset, empty or malformed", () => {
    expect(checkoutAllowedFor(SECRET, buyer)).toBe(false);
    expect(checkoutAllowedFor({ ...SECRET, [LIST]: "" }, buyer)).toBe(false);
    expect(checkoutAllowedFor({ ...SECRET, [LIST]: `${buyer},not-an-email` }, buyer)).toBe(false);
  });

  it("admits anyone with an email once public signup is on, exactly as today", () => {
    expect(checkoutAllowedFor({ ...SECRET, [FLAG]: "true" }, "other@example.test")).toBe(true);
    expect(checkoutAllowedFor({ ...SECRET, [FLAG]: "TRUE" }, "other@example.test")).toBe(false);
  });

  it("ignores the list outside Production on Vercel", () => {
    for (const vercel of ["preview", "development"]) {
      expect(checkoutAllowedFor({ ...listed, VERCEL_ENV: vercel }, buyer)).toBe(false);
    }
    expect(checkoutAllowedFor({ ...listed, VERCEL_ENV: "production" }, buyer)).toBe(true);
  });
});

describe("billingRuntimeEnabled", () => {
  it("is on with the public flag, or with a valid non-empty list", () => {
    expect(billingRuntimeEnabled({ [FLAG]: "true" })).toBe(true);
    expect(billingRuntimeEnabled({ [LIST]: buyer })).toBe(true);
  });

  it("is off when both are off, the list is empty or malformed, or on a Preview", () => {
    expect(billingRuntimeEnabled({})).toBe(false);
    expect(billingRuntimeEnabled({ [FLAG]: "false", [LIST]: " , " })).toBe(false);
    expect(billingRuntimeEnabled({ [LIST]: "*" })).toBe(false);
    expect(billingRuntimeEnabled({ [LIST]: buyer, VERCEL_ENV: "preview" })).toBe(false);
  });

  it("kill switch: unsetting the list returns every gate to today's off state", () => {
    const on = { ...SECRET, [LIST]: buyer };
    expect([billingRuntimeEnabled(on), checkoutAllowedFor(on, buyer)]).toEqual([true, true]);
    const off = { ...SECRET, [LIST]: undefined };
    expect([billingRuntimeEnabled(off), checkoutAllowedFor(off, buyer), isSelfServeCheckoutEnabled(off)])
      .toEqual([false, false, false]);
  });
});

describe("HONE_BILLING_RUNTIME_ENABLED (billing stays live for paid studios)", () => {
  const RUNTIME = "HONE_BILLING_RUNTIME_ENABLED";

  it("keeps billing running with the list unset and public signup off, and refuses every checkout", () => {
    const env = { ...SECRET, [RUNTIME]: "true" };
    expect(billingRuntimeEnabled(env)).toBe(true);
    expect(checkoutAllowedFor(env, buyer)).toBe(false);
    expect(checkoutAllowedFor({ ...env, [LIST]: "" }, buyer)).toBe(false);
    expect(isSelfServeCheckoutEnabled(env)).toBe(false);
    expect(getPlanChoices(env)).toEqual([]);
  });

  it("is on only for exactly \"true\"", () => {
    for (const value of ["", "TRUE", "1", "yes", " true"]) expect(billingRuntimeEnabled({ [RUNTIME]: value })).toBe(false);
  });

  it("behaves like the public flag in every environment, Preview included", () => {
    expect(billingRuntimeEnabled({ [RUNTIME]: "true", VERCEL_ENV: "preview" })).toBe(true);
  });

  it("with all three off, every gate is off exactly as today", () => {
    const env = { [FLAG]: undefined, [LIST]: undefined, [RUNTIME]: undefined };
    expect([billingRuntimeEnabled(env), checkoutAllowedFor(env, buyer), isSelfServeCheckoutEnabled(env)])
      .toEqual([false, false, false]);
  });
});

describe("public pages read only the public flag", () => {
  it("the list alone opens no public plan choice", () => {
    expect(isSelfServeCheckoutEnabled({ [LIST]: buyer })).toBe(false);
    expect(getPlanChoices({ [LIST]: buyer })).toEqual([]);
  });

  it("no public entry point calls the acceptance gates", () => {
    const ROOT = path.resolve(__dirname, "../../..");
    const PUBLIC = [
      "app/pricing/page.tsx",
      "app/page.tsx",
      "app/_components/marketing/SiteHeader.tsx",
      "app/(auth)/login/layout.tsx",
      "lib/subscriptions/plan-selection.ts",
    ];
    for (const file of PUBLIC) {
      const src = readFileSync(path.join(ROOT, file), "utf8");
      expect(src, file).not.toMatch(/billingRuntimeEnabled|checkoutAllowedFor|HONE_BILLING_ACCEPTANCE_EMAILS|HONE_BILLING_RUNTIME_ENABLED/);
    }
    expect(readFileSync(path.join(ROOT, "lib/subscriptions/plan-selection.ts"), "utf8")).toMatch(/isSelfServeCheckoutEnabled\(env\)/);
  });
});

describe("the invite-only copy at /signup", () => {
  it("is word for word the /no-access page's invite-only copy", async () => {
    const { INVITE_ONLY_MESSAGE } = await import("@/lib/auth/invite-only-copy");
    const page = readFileSync(path.resolve(__dirname, "../../..", "app/(auth)/no-access/page.tsx"), "utf8");
    expect(page).toContain(JSON.stringify(INVITE_ONLY_MESSAGE));
  });
});

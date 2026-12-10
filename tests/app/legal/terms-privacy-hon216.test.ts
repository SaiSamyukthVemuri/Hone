import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PRICING_PLANS } from "@/lib/marketing/content";

const REPO = path.resolve(__dirname, "../../..");
const read = (p: string) => readFileSync(path.join(REPO, p), "utf8");

const TERMS = read("app/terms/page.tsx");
const PRIVACY = read("app/privacy/page.tsx");
const LEGAL_PAGES = {
  terms: TERMS,
  privacy: PRIVACY,
  "sms-terms": read("app/sms-terms/page.tsx"),
  "sms-consent": read("app/sms-consent/page.tsx"),
} as const;
const PACKAGE = JSON.parse(read("package.json")) as {
  dependencies: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const DEPS = { ...PACKAGE.dependencies, ...PACKAGE.devDependencies };

describe("HON-216: the legal pages describe Hone Care, Inc. in the US", () => {
  it.each(Object.entries(LEGAL_PAGES))("%s names the company and Delaware", (_name, src) => {
    expect(src).toContain("Hone Care, Inc.");
    expect(src).toMatch(/Delaware corporation/);
  });

  it.each(Object.entries(LEGAL_PAGES))("%s never mentions HIPAA", (_name, src) => {
    expect(src).not.toMatch(/HIPAA/i);
  });

  it.each([
    ["terms", TERMS],
    ["privacy", PRIVACY],
  ])("%s carries no Ontario law, Canadian-dollar amount or pilot wording", (_name, src) => {
    expect(src).not.toMatch(/Ontario/);
    expect(src).not.toMatch(/\bCAD\b/);
    expect(src).not.toMatch(/\bpilot\b/i);
  });

  it("the Terms choose Delaware law and Delaware courts", () => {
    expect(TERMS).toMatch(/governed by the laws of the State of Delaware/);
    expect(TERMS).toMatch(/courts located in the State of\s+Delaware/);
  });

  it("the liability cap is stated in US dollars", () => {
    const cap = TERMS.slice(TERMS.indexOf('id="limitation-of-liability"'), TERMS.indexOf('id="indemnification"'));
    expect(cap).toMatch(/US\$\d+/);
  });
});

describe("HON-216: Terms prices match the pricing page source", () => {
  const priced = PRICING_PLANS.filter((p) => p.priceLabel && p.cadence);

  it("the pricing source still publishes priced plans", () => {
    expect(priced.length).toBeGreaterThan(0);
  });

  it.each(priced.map((p) => [p.name, `${p.priceLabel}${p.cadence}`]))(
    "the Terms list %s at %s",
    (name, price) => {
      expect(TERMS).toContain(`${name}: ${price}`);
    },
  );

  it("every monthly price in the Terms is a published price", () => {
    const published = new Set(priced.map((p) => `${p.priceLabel}${p.cadence}`));
    const inTerms = TERMS.match(/US\$\d+\/month/g) ?? [];
    expect(inTerms.length).toBeGreaterThan(0);
    for (const price of inTerms) expect(published).toContain(price);
  });
});

describe("HON-216: Terms billing matches the HON-89 subscription rules", () => {
  const billing = TERMS.slice(TERMS.indexOf('id="payment-and-billing"'), TERMS.indexOf('id="termination"'));

  it("a failed renewal keeps full use for 7 days", () => {
    expect(billing).toMatch(/keeps\s+full use of Hone for 7 days after the payment fails/);
  });

  it("after the deadline only new bookings and new chart entries stop", () => {
    expect(billing).toMatch(/cannot add new bookings or new chart entries/);
    expect(billing).toMatch(/still see existing records/);
    expect(billing).toMatch(/export the\s+studio&rsquo;s data/);
  });

  it("payment restores the same studio, staff and records", () => {
    expect(billing).toMatch(/Your studio, staff and\s+records stay as they were/);
  });

  it("cancellation takes effect at the end of the paid period and can be undone", () => {
    expect(billing).toMatch(/takes effect at the end of the\s+period you have already paid for/);
    expect(billing).toMatch(/undo the cancellation/);
  });

  it("never says nonpayment suspends or deletes the account", () => {
    expect(billing).not.toMatch(/suspend (your|the) account/i);
    expect(billing).not.toMatch(/delete/i);
  });

  it("keeps studio-to-client payments outside this section", () => {
    expect(billing).toMatch(/separate\s+from the payments your studio takes from its own clients/);
  });
});

// Each named sub-processor must be one the code really uses. A provider with no
// entry here fails, so adding a name to the pages means adding its evidence.
const SUBPROCESSOR_EVIDENCE: Record<string, () => boolean> = {
  Vercel: () => "@vercel/analytics" in DEPS,
  Supabase: () => "@supabase/supabase-js" in DEPS,
  Resend: () => "resend" in DEPS,
  Twilio: () => existsSync(path.join(REPO, "lib/sms/provider/twilio-provider.ts")),
  Stripe: () => "stripe" in DEPS,
  Sentry: () => "@sentry/nextjs" in DEPS,
  PostHog: () => "posthog-js" in DEPS || "posthog-node" in DEPS,
  Upstash: () => "@upstash/redis" in DEPS,
  Google: () => existsSync(path.join(REPO, "lib/google-calendar/oauth.ts")),
};

const providerList = (src: string, anchor: string) => {
  const start = src.indexOf(anchor);
  expect(start, `${anchor} not found`).toBeGreaterThan(-1);
  const ul = src.slice(src.indexOf("<UL>", start), src.indexOf("</UL>", start));
  return [...ul.matchAll(/:\s*([A-Z][A-Za-z]+)/g)].map((m) => m[1]);
};

describe("HON-216: sub-processors are real and listed the same way on both pages", () => {
  const terms = providerList(TERMS, 'id="dpa-subprocessors"');
  const privacy = providerList(PRIVACY, "<strong>With service providers</strong>");

  it("both pages name the same providers", () => {
    expect(new Set(privacy)).toEqual(new Set(terms));
  });

  it.each(Object.keys(SUBPROCESSOR_EVIDENCE))("%s is listed and used by the code", (name) => {
    expect(terms).toContain(name);
    expect(SUBPROCESSOR_EVIDENCE[name](), `${name} is listed but the code no longer uses it`).toBe(true);
  });

  it("lists no provider without evidence", () => {
    for (const name of terms) expect(Object.keys(SUBPROCESSOR_EVIDENCE)).toContain(name);
  });

  it("does not list an AI provider the code does not use", () => {
    expect("@anthropic-ai/sdk" in DEPS).toBe(false);
    expect(TERMS).not.toMatch(/Anthropic/);
    expect(PRIVACY).not.toMatch(/Anthropic/);
  });
});

// Acceptance records store current_terms_version() / current_privacy_version(),
// which are the effective date. Moving a page's effective date without a
// migration that bumps the function would record acceptance of the wrong text.
describe("HON-216: the effective dates match the recorded policy versions", () => {
  const migrationsDir = path.join(REPO, "supabase/migrations");
  const latestVersion = (fn: string) => {
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
    let version: string | null = null;
    const re = new RegExp(`function public\\.${fn}\\(\\)[\\s\\S]*?select '(\\d{4}-\\d{2}-\\d{2})'`);
    for (const f of files) {
      const m = readFileSync(path.join(migrationsDir, f), "utf8").match(re);
      if (m) version = m[1];
    }
    return version;
  };
  const isoOf = (human: string) => new Date(`${human} 00:00:00 UTC`).toISOString().slice(0, 10);

  it("the Terms effective date is current_terms_version()", () => {
    const effective = TERMS.match(/effectiveDate="([^"]+)"/)?.[1];
    expect(effective).toBeTruthy();
    expect(
      isoOf(effective as string),
      "changing the Terms effective date needs a migration that bumps current_terms_version()",
    ).toBe(latestVersion("current_terms_version"));
  });

  it("the Privacy Policy effective date is current_privacy_version()", () => {
    const effective = PRIVACY.match(/const EFFECTIVE_DATE = "([^"]+)";/)?.[1];
    expect(effective).toBeTruthy();
    expect(
      isoOf(effective as string),
      "changing the Privacy Policy effective date needs a migration that bumps current_privacy_version()",
    ).toBe(latestVersion("current_privacy_version"));
  });
});

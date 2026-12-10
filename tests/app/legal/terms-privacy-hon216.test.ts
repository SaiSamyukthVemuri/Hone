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

describe("HON-216: Terms billing is true today and states the HON-89 rules for online plans", () => {
  const billing = TERMS.slice(TERMS.indexOf('id="payment-and-billing"'), TERMS.indexOf('id="termination"'));
  const online = TERMS.slice(TERMS.indexOf('id="online-plans"'), TERMS.indexOf('id="price-changes"'));

  it("says online plans are not available and studios pay by written agreement", () => {
    expect(billing).toMatch(/Online plans and self-service checkout are not yet\s+available/);
    expect(billing).toMatch(/subscribes to Hone by written agreement with us/);
  });

  it("the HON-89 rules sit in a section that is only about online plans, in the future tense", () => {
    expect(online.length).toBeGreaterThan(500);
    expect(online).toMatch(/When online plans launch/);
    expect(online).toMatch(/these rules will apply\s+to a plan bought online/);
  });

  it("a failed payment keeps full use for 7 days", () => {
    expect(online).toMatch(/will\s+keep full use of Hone for 7 days after the payment fails/);
  });

  it("after the deadline only new bookings and new chart entries stop", () => {
    expect(online).toMatch(/not be able to add new bookings or new chart entries/);
    expect(online).toMatch(/still see existing records/);
    expect(online).toMatch(/export the\s+studio&rsquo;s data/);
  });

  it("payment restores the same studio, staff and records", () => {
    expect(online).toMatch(/Your studio, staff\s+and records will stay as they were/);
  });

  it("cancellation takes effect at the end of the paid period and can be undone", () => {
    expect(online).toMatch(/will take effect at the end of the period you have already paid for/);
    expect(online).toMatch(/undo the cancellation/);
  });

  it("keeps studio-to-client payments outside this section", () => {
    expect(billing).toMatch(/separate\s+from the payments your studio takes from its own clients/);
  });
});

describe("HON-216: nowhere do the Terms let unpaid fees suspend the account", () => {
  const termination = TERMS.slice(TERMS.indexOf('id="termination"'), TERMS.indexOf('id="disclaimers"'));
  const suspendList = termination.slice(
    termination.indexOf("We may suspend or terminate your account if"),
    termination.indexOf("</UL>"),
  );

  it("the suspension grounds in section 9 do not include fees", () => {
    expect(suspendList.length).toBeGreaterThan(50);
    expect(suspendList).not.toMatch(/fee|pay/i);
  });

  it("section 9 sends unpaid fees to the agreement or section 8.3 and rules out suspension", () => {
    expect(termination).toMatch(/Unpaid fees are handled under your written agreement/);
    expect(termination).toMatch(/We do not suspend your account for unpaid fees/);
  });

  it("no sentence anywhere ties suspending the account to payment", () => {
    const text = TERMS.replace(/\{" "\}/g, " ").replace(/<\/?(P|li|UL|H2|H3)\b[^>]*>/g, ". ").replace(/\s+/g, " ");
    for (const sentence of text.split(/(?<=[.:])\s/)) {
      if (/suspend/i.test(sentence) && !/do not suspend/i.test(sentence)) {
        expect(sentence, sentence).not.toMatch(/fee|payment|unpaid|nonpayment/i);
      }
    }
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

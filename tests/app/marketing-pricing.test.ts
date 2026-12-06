import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRICING_PLANS, CURRENCY, POSITIONING } from "@/lib/marketing/content";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
}

const RAW = read("app/pricing/page.tsx");
const PAGE = stripComments(RAW).replace(/\s+/g, " ");

describe("pricing: USD + three tiers", () => {
  it("declares USD and the three tiers in the shared source of truth", () => {
    expect(CURRENCY).toBe("USD");
    const ids = PRICING_PLANS.map((p) => p.id);
    expect(ids).toEqual(["solo", "studio", "larger"]);
  });

  it("renders the plans from the shared constants + metadata helper", () => {
    expect(PAGE).toMatch(/PRICING_PLANS/);
    expect(PAGE).toMatch(/marketingMetadata\("\/pricing"\)/);
  });

  it("shows USD prices + Studio seats + contact-us above three + guided onboarding", () => {
    expect(PAGE).toMatch(/US\$49\/month for one practitioner/);
    expect(PAGE).toMatch(/US\$99\/month/);
    expect(PAGE).toMatch(/prices are in US dollars \(USD\)/i);
    expect(PAGE).toMatch(/more than three practitioners, contact us/);
    expect(PAGE).not.toMatch(/\bCAD\b|Canadian dollars|founding solo|first 12 months/i);
    expect(PAGE).toMatch(/up to three practitioners/);
    expect(PAGE).toMatch(/Studio setup is completed through guided onboarding/);
  });

  it("has exactly one H1 (Display) and a visible FAQ", () => {
    expect((RAW.match(/<Display\b/g) ?? []).length).toBe(1);
    expect(PAGE).toMatch(/FAQ\.map/);
    expect(PAGE).toMatch(/<Title className="max-w-\[14ch\]">Pricing questions<\/Title>/);
  });

  it("carries the payment qualifier and the conditional replaces statement", () => {
    expect(PAGE).toMatch(/PAYMENT_QUALIFIER/);
    expect(PAGE).toMatch(/REPLACES_STATEMENT/);
  });
});

describe("pricing: no forbidden pricing claims", () => {
  it("drops the $19 pilot / $149 annual / early-access framing", () => {
    expect(PAGE).not.toMatch(/\$19\b/);
    expect(PAGE).not.toMatch(/\$149/);
    expect(PAGE).not.toMatch(/founding pilot/i);
    expect(PAGE).not.toMatch(/early access/i);
    expect(PAGE).not.toMatch(/\bpilot\b/i);
    expect(PAGE).not.toMatch(/founding annual|\$\d+\s*(per|\/)\s*year/i);
  });

  it("makes no caps/quotas, multi-location, or named-competitor absolute claim", () => {
    const CLAIM_SURFACE = `${PAGE} ${POSITIONING.noCapsLine}`;
    const beyondVerified = CLAIM_SURFACE.split(POSITIONING.noCapsLine).join(" ");
    expect(beyondVerified).not.toMatch(
      /appointment (cap|limit)|client (cap|limit)|SMS (quota|limit)/i,
    );
    expect(CLAIM_SURFACE).not.toMatch(/unlimited/i);
    expect(CLAIM_SURFACE).not.toMatch(/storage (cap|limit|quota)|usage quota|SMS allowance/i);
    expect(PAGE).not.toMatch(/multi.?location/i);
    expect(PAGE).not.toMatch(/Calendly|Square Appointments/i);
    expect(PAGE).not.toMatch(/Jane/);
  });

  it("never markets Google Calendar", () => {
    expect(PAGE).not.toMatch(/google calendar/i);
    expect(PAGE).not.toMatch(/calendar sync/i);
  });

  it("does not imply self-service live-payment activation", () => {
    expect(PAGE).not.toMatch(/turn on (live )?payments yourself|activate payments yourself/i);
  });
});

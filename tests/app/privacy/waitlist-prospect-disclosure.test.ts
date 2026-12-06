import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}
const GATE = read("scripts/check-production-env-gates.mjs");
vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(
      async (studio: { slug: string | null }) =>
        actual.resolveAdmission({
          storedMode: null,
          storedSetAt: null,
          readFailed: false,
          studioSlug: studio.slug,
        }),
    ),
  };
});
vi.mock("@/app/book/[slug]/waitlist-actions", () => ({
  submitNewClientBookingWaitlistAction: async () => ({ ok: true as const }),
}));
const { NewClientWaitlistForm } = await import(
  "@/app/book/[slug]/NewClientWaitlistForm"
);
const waitlistHtml = () =>
  renderToStaticMarkup(
    createElement(NewClientWaitlistForm, {
      slug: "willow-electrolysis",
      studioName: "Willow Electrolysis",
      onContinueAsExistingClient: () => {},
    }),
  );
describe("public waitlist form — notice at the point of collection", () => {
  const html = waitlistHtml();
  it("names WHO handles it, WHAT is collected, and WHY", () => {
    expect(html).toContain("Willow Electrolysis and Hone use");
    expect(html).toContain("the name, email and phone number you enter here");
    expect(html).toContain("and whether you agreed to text messages");
    expect(html).toContain("to manage this waitlist and contact you about availability");
  });
  it("the e2e locator for this notice still matches what the form renders", () => {
    const spec = read("e2e/new-client-waitlist.spec.ts");
    const source = spec.match(
      /const collectionNotice = page\.getByText\(\s*\/([^\n]*?)\/([a-z]*),?\s*\)/,
    );
    expect(source, "e2e spec must still locate the notice by text regex").toBeTruthy();
    const [, pattern, flags] = source as RegExpMatchArray;
    expect(html).toMatch(new RegExp(pattern, flags));
  });
  it("links to the privacy policy from the collection surface itself", () => {
    expect(html).toMatch(/<a[^>]*href="\/privacy"[^>]*>/);
    expect(html).toMatch(/Privacy Policy<\/a>/);
  });
  it("is NOT hidden, collapsed, or visually suppressed", () => {
    const at = html.indexOf("Willow Electrolysis and Hone use");
    const notice = html.slice(html.lastIndexOf("<p", at));
    expect(notice).toContain("text-[13px]");
    expect(notice).not.toMatch(/<details|hidden|sr-only|display:\s*none|opacity:\s*0|font-size:\s*(?:[0-9]|10|11)px/);
    expect(notice).toMatch(/underline/);
  });
  it("sits WITH the submit control, not in a footer far from it", () => {
    const cta = html.indexOf("Join waitlist");
    const notice = html.indexOf("Willow Electrolysis and Hone use");
    expect(cta).toBeGreaterThan(-1);
    expect(notice).toBeGreaterThan(cta);
    expect(html.slice(cta, notice)).not.toContain("</form>");
  });
  it("adds NO consent checkbox — this collection is not separable from the request", () => {
    const inputs = [...html.matchAll(/<input[^>]*>/g)].map((m) => m[0]);
    const radios = inputs.filter((input) => input.includes('type="radio"'));
    expect(inputs.filter((input) => !radios.includes(input))).toHaveLength(3);
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      expect(radio).toContain('name="sms_consent_answer"');
      expect(radio).not.toMatch(/\bchecked\b/);
    }
    expect(html).not.toContain('type="checkbox"');
  });
  it("keeps the existing copy discipline: no capacity, queue or position signal", () => {
    const lower = html.toLowerCase();
    for (const forbidden of [
      "utilization", "utilisation", "capacity", "queue", "position",
      "conversion", "%", "critical", "fully booked",
    ]) {
      expect(lower, `notice must not introduce "${forbidden}"`).not.toContain(forbidden);
    }
  });
});
describe("the Stage-B contract is stated verbatim where operators read it", () => {
  const CONTRACT = {
    role: "Gate 4 is report-only.",
    failure:
      "It does not fail the build solely because of\n *      NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS.",
    existence:
      "The report does not prove a configured entry names an existing studio.",
    activation: "The report does not prove that a studio is activated.",
    runtime: "Runtime exact-membership is the activation control.",
    wildcard:
      "Configured values are literal; there is no wildcard or global-enable\n *      interpretation.",
    dark:
      "An empty normalized durable allowlist leaves every studio on the\n *      non-durable path.",
    skip:
      "The production-only configuration report is skipped outside production,\n *      while runtime membership still applies.",
    admission:
      "Naming a studio in NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS activates\n *      nothing unless that studio is also named in\n *      NEW_CLIENT_WAITLIST_STUDIO_SLUGS.",
  } as const;
  it("the gate script is still the single place they are authored", () => {
    const gate = read("scripts/check-production-env-gates.mjs");
    expect(gate).toContain("GATE 4 CONTRACT");
    for (const [name, sentence] of Object.entries(CONTRACT)) {
      expect(gate, `contract sentence missing: ${name}`).toContain(sentence);
    }
  });
  it("the deployment guide repeats the four an operator needs", () => {
    const doc = read("docs/10_DEPLOYMENT_AND_ENV.md");
    expect(doc).toContain(CONTRACT.role);
    expect(doc).toContain(
      "It does not fail the build solely because of `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS`.",
    );
    expect(doc).toContain(CONTRACT.runtime);
    expect(doc).toContain(
      "The production-only configuration report is skipped outside production, while runtime membership still applies.",
    );
    expect(doc).toContain(
      "Naming a studio in `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS` activates nothing unless that studio is also named in `NEW_CLIENT_WAITLIST_STUDIO_SLUGS`.",
    );
  });
  it("the risk register repeats the three a reviewer needs", () => {
    const risks = read("docs/03_SECURITY_AND_PRIVACY.md");
    expect(risks).toContain(CONTRACT.existence);
    expect(risks).toContain(CONTRACT.activation);
    expect(risks).toContain(CONTRACT.runtime);
  });
});
describe("the activation guard rests on the disclosure above", () => {
  it("the Stage-A blanket prohibition is gone", () => {
    expect(GATE).not.toMatch(/stage-a-durable-waitlist-env/);
    expect(GATE).toMatch(/stage-b-durable-waitlist-env/);
  });
  it("the gate cites the disclosure it depends on, by path", () => {
    expect(GATE).toContain("app/privacy/page.tsx");
    expect(GATE).toContain("tests/app/privacy/waitlist-prospect-disclosure.test.ts");
  });
  it("activation still requires an explicit per-studio name in production", () => {
    expect(GATE).toContain("NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS");
    expect(GATE).toMatch(/MODERN_WRITER_SLUG_RE/);
    expect(GATE).not.toMatch(/SKIP_WAITLIST|WAITLIST_BYPASS|ALLOW_DURABLE|FORCE_DURABLE/i);
    expect(GATE.toLowerCase()).not.toContain("willow");
  });
});

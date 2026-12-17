import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}
const PAGE = read("app/(app)/clients/[id]/page.tsx");
const SESSION_PAGE = read(
  "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx",
);
const SUMMARY = read("components/last-session-summary.tsx");
const CARD = read("components/session-payment-prepare-card.tsx");
const RESOLVER = read("lib/billing/session-payment-amount.ts");
describe("From last visit remains available beside the treatment timeline", () => {
  const TAB = read("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx");
  const headingIdx = TAB.indexOf(">Treatment timeline</h2>");
  const watch = TAB.indexOf("<FromLastVisitForToday");
  it("the timeline exists and page.tsx mounts it with the plan", () => {
    expect(headingIdx).toBeGreaterThan(0);
    expect(PAGE).toMatch(/\{sessionTimeline && \(\s*<SessionsTab[\s\S]*?preClientWatchPlan=\{preClientWatchPlan\}/);
  });
  it("shows watch and plan following treatment time, before the treatment timeline", () => {
    expect(watch).toBeGreaterThan(TAB.indexOf("<TreatmentTimeCard"));
    expect(watch).toBeLessThan(headingIdx);
    expect(TAB).toMatch(/<FromLastVisitForToday summary=\{preClientWatchPlan\} \/>/);
  });
  it("is omitted cleanly when there is no watch/plan content", () => {
    expect(TAB).toMatch(/preClientWatchPlan && hasFromLastVisitContent\(preClientWatchPlan\) && <FromLastVisitForToday/);
    expect(SUMMARY).toMatch(
      /if \(!hasFromLastVisitContent\(summary\)\) \{\s*\n\s*return null;/,
    );
  });
  it("renders exactly once on the Sessions tab (no duplicate warning/plan box)", () => {
    expect(TAB.match(/<FromLastVisitForToday/g)?.length).toBe(1);
    expect(PAGE.match(/<FromLastVisitForToday/g) ?? []).toHaveLength(0);
  });
  it("historical entries remain separate from the watch and plan", () => {
    expect(TAB).toMatch(/<ElectrolysisEntryList entries=\{session\.electrolysis_entries\}/);
    expect(TAB).toMatch(/<LaserEntryList entries=\{session\.laser_entries\}/);
  });
  it("old area-level caution data still feeds the Watch lines", () => {
    const helper = read("lib/sessions/clinical-summary.ts");
    expect(helper).toMatch(/caution_for_next_session/);
    expect(helper).toMatch(/watchLines/);
    expect(SUMMARY).toMatch(/Watch:<\/span>/);
    expect(SUMMARY).toMatch(/Plan:<\/span>/);
  });
  it("the other surfaces keep the standalone box (default variant unchanged)", () => {
    const newSession = read("app/(app)/clients/[id]/sessions/new/page.tsx");
    const calendar = read("app/(app)/calendar/[id]/page.tsx");
    expect(newSession).not.toMatch(/<FromLastVisitForToday[\s\S]{0,120}attached/);
    expect(calendar).not.toMatch(/<FromLastVisitForToday[\s\S]{0,120}attached/);
  });
});
const TODAY = "2026-06-12";
describe("Session payment prepare form wiring", () => {
  it("the session page resolves the default from appointment + custom pricing and passes it down", () => {
    expect(SESSION_PAGE).toMatch(/getAuthoritativeSessionPaymentAmount\(\{/);
    expect(SESSION_PAGE).toMatch(
      /service:services\(name, price_cents, modality\)/,
    );
    expect(SESSION_PAGE).toMatch(/getAuthoritativeSessionPaymentAmount\(\{/);
    expect(SESSION_PAGE).toMatch(/amountResult=\{sessionPaymentAmount\}/);
    const pageCode = SESSION_PAGE.replace(/\/\*[\s\S]*?\*\//g, "").replace(
      /^\s*\/\/.*$/gm,
      "",
    );
    expect(pageCode).not.toMatch(/from\("client_pricing"\)/);
  });
  it("the REFERENCE is rendered by the server decision and is not itself editable", () => {
    expect(CARD).toMatch(/formatCadFromCents\(amount\.amountCents\)/);
    const amountRegion = CARD.slice(
      CARD.indexOf('data-testid="authoritative-amount"') - 400,
      CARD.indexOf('data-testid="authoritative-amount"') + 400,
    );
    expect(amountRegion).toMatch(/data-testid="authoritative-amount"/);
    expect(amountRegion).not.toMatch(/<input(?![^>]*type="hidden")/);
    expect(CARD).not.toMatch(/name="amount_dollars"/);
    expect(CARD).not.toMatch(/aria-label="Amount in Canadian dollars"/);
    expect(CARD).toMatch(/name="expected_amount_cents"/);
  });
  it("the final charge sits BELOW the reference, so the reminder reads first", () => {
    const reference = CARD.indexOf('data-testid="authoritative-amount"');
    const finalCharge = CARD.indexOf('name="final_amount_dollars"');
    expect(reference).toBeGreaterThan(-1);
    expect(finalCharge).toBeGreaterThan(reference);
    expect(CARD.indexOf('name="internal_note"')).toBeGreaterThan(finalCharge);
  });
  it("source copy names the client-specific or booked-service price truthfully", () => {
    expect(CARD).toMatch(/Booked service/);
    expect(CARD).toMatch(/\{amount\.serviceName\}/);
    expect(CARD).toMatch(/Client-specific price for this service\./);
    expect(CARD).toMatch(/Booked service price\./);
    expect(CARD).toMatch(/Custom pricing reminder:/);
    expect(CARD).not.toMatch(/You can adjust before preparing/);
  });
  it("has NO historical session-price fallback — unresolved pricing BLOCKS", () => {
    const cardCode = CARD.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(cardCode).not.toMatch(/Suggestion from session price/);
    expect(cardCode).not.toMatch(/pricePaidCents != null/);
    expect(CARD).toMatch(/data-testid="pricing-blocked"/);
    expect(CARD).toMatch(/presentation\.unresolvedExplanation/);
    const PERM_MSG = readFileSync(
      join(process.cwd(), "lib/billing/ready-control-permission.ts"),
      "utf8",
    );
    expect(PERM_MSG).toMatch(/unresolvedAmountMessage\(amountResult\)/);
  });
  it("prepare copy is neutral (charge happens on run) and nothing implies the client paid", () => {
    expect(CARD).toMatch(
      /This prepares a payment record\. The client is not charged until you\s*\n?\s*run the charge\./,
    );
    expect(CARD).not.toMatch(/already paid|payment received/i);
  });
});
describe("safety: defaulting is display-only", () => {
  it("the resolver imports nothing (pure) and never calls Stripe", () => {
    expect(RESOLVER).not.toMatch(/^import /m);
    expect(RESOLVER).not.toMatch(/require\(/);
    expect(RESOLVER).not.toMatch(/paymentIntents|stripeClient|getStripe/);
  });
  it("prepare/execute actions and the executor are untouched surfaces", () => {
    const actions = read(
      "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts",
    );
    expect(actions).not.toMatch(/resolveSessionPaymentDefault/);
    expect(actions).not.toMatch(/resolveAuthoritativeSessionPaymentAmount\(/);
    expect(
      existsSync(join(process.cwd(), "lib/billing/session-payment-charge.ts")),
    ).toBe(true);
    const executor = read("lib/billing/session-payment-charge.ts");
    expect(executor).not.toMatch(/resolveSessionPaymentDefault/);
  });
});

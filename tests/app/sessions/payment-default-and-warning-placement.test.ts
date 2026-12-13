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
describe("From last visit box is attached to the Last treatment card", () => {
  // The Sessions card moved into SessionsTab (titled "Last charted treatment" per the approved design).
  const TAB = read("app/(app)/clients/[id]/_profile/tabs/SessionsTab.tsx");
  const headingIdx = TAB.indexOf(">Last charted treatment</h2>");
  const cardRegion = TAB.slice(
    headingIdx,
    TAB.indexOf("<ClientAppointmentTimeline", headingIdx),
  );
  it("the card region exists and page.tsx mounts the tab", () => {
    expect(headingIdx).toBeGreaterThan(-1);
    expect(cardRegion.length).toBeGreaterThan(0);
    expect(PAGE).toMatch(/\{activeTab === "sessions" && \(\s*<SessionsTab/);
  });
  it("renders inside the card as a flush footer band (attached variant)", () => {
    expect(cardRegion).toMatch(
      /<FromLastVisitForToday[\s\S]{0,120}attached/,
    );
    // Flush to the panel edge: the negative margins equal the panel's own padding at each size.
    expect(cardRegion).toMatch(/-mx-4 -mb-4 mt-4 md:-mx-5 md:-mb-\[18px\]/);
    expect(TAB).toMatch(/data-testid="sessions-last-treatment" className=\{cx\(PROFILE_PANEL,/);
    expect(read("components/profile-panel.tsx")).toMatch(/PROFILE_PANEL = "[^"]*\bp-4 md:px-5 md:py-\[18px\]/);
    expect(SUMMARY).toMatch(
      /attached\s*\?\s*"rounded-b-lg border-t border-blue-200/,
    );
  });
  it("appears after the area summaries and before the card closes", () => {
    const areas = cardRegion.indexOf("<AreaSummaries");
    const box = cardRegion.indexOf("<FromLastVisitForToday");
    expect(areas).toBeGreaterThan(-1);
    expect(box).toBeGreaterThan(areas);
  });
  it("is omitted cleanly when there is no watch/plan content", () => {
    expect(cardRegion).toMatch(/hasFromLastVisitContent\(preClientWatchPlan\)/);
    expect(SUMMARY).toMatch(
      /if \(!hasFromLastVisitContent\(summary\)\) \{\s*\n\s*return null;/,
    );
  });
  it("renders exactly once on the Sessions tab (no duplicate warning/plan box)", () => {
    expect(TAB.match(/<FromLastVisitForToday/g)?.length).toBe(1);
    expect(PAGE.match(/<FromLastVisitForToday/g) ?? []).toHaveLength(0);
  });
  it("also renders for the legacy entries fallback, so a plan note is not dropped", () => {
    const entries = cardRegion.indexOf("<LastSessionEntries");
    const box = cardRegion.indexOf("<FromLastVisitForToday");
    expect(entries).toBeGreaterThan(-1);
    expect(box).toBeGreaterThan(entries);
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

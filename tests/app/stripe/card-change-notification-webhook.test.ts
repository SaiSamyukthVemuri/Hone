import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROUTE = readFileSync(
  join(process.cwd(), "app/api/stripe/webhook/route.ts"),
  "utf8",
);

const HANDLER_START = ROUTE.indexOf("async function handleSetupIntentSucceeded");
const HANDLER = ROUTE.slice(HANDLER_START);
const FIRST_NOTIFY = HANDLER.indexOf("ensureCardChangeNotification(admin,");
const LAST_NOTIFY = HANDLER.lastIndexOf("ensureCardChangeNotification(admin,");
const BEFORE_FIRST_NOTIFY = HANDLER.slice(0, FIRST_NOTIFY);
const BEFORE_LAST_NOTIFY = HANDLER.slice(0, LAST_NOTIFY);
const AFTER_LAST_NOTIFY = HANDLER.slice(LAST_NOTIFY);

describe("card-change notification webhook wiring", () => {
  it("imports the durable orchestration (not the fire-and-forget recorder)", () => {
    expect(ROUTE).toMatch(
      /import \{ ensureCardChangeNotification \} from "@\/lib\/billing\/card-change-notification";/,
    );
    expect(ROUTE).not.toMatch(/recordPractitionerNotification/);
  });

  it("is called (awaited) in the single ordered-admission branch", () => {
    const calls = HANDLER.match(/await ensureCardChangeNotification\(admin,/g) ?? [];
    expect(calls.length).toBe(1);
  });

  it("the live-mode dormancy guard + cross-studio/forged rejections return BEFORE ANY notification (Tests 6 & 7)", () => {
    for (const guard of [
      "shouldIgnoreLiveModeEvent",
      "livemodeEventIgnored: true",
      'terminalCardRejection(event, ctx, si, "missing_metadata")',
      'terminalCardRejection(event, ctx, si, "missing_account_context")',
      'terminalCardRejection(event, ctx, si, "studio_metadata_mismatch")',
      'terminalCardRejection(event, ctx, si, "missing_customer")',
      'terminalCardRejection(event, ctx, si, "customer_lineage_mismatch")',
      'terminalCardRejection(event, ctx, si, "signature_lineage_mismatch")',
    ]) {
      expect(BEFORE_FIRST_NOTIFY).toContain(guard);
    }
  });

  it("the payment-method quality rejections return before the FRESH-insert notify", () => {
    for (const rejection of [
      'terminalCardRejection(event, ctx, si, "missing_payment_method")',
      'terminalCardRejection(event, ctx, si, "non_card_payment_method")',
    ]) {
      expect(BEFORE_LAST_NOTIFY).toContain(rejection);
    }
    expect(AFTER_LAST_NOTIFY).not.toContain("terminalCardRejection(");
  });

  it("persists the card atomically and keeps the analytics ordering", () => {
    expect(HANDLER).not.toMatch(/\.update\(\{ status: "removed"/);
    expect(HANDLER).not.toMatch(/\.from\("client_payment_methods"\)\s*\n\s*\.insert\(\{/);
    expect(HANDLER).toMatch(/admin\.rpc\(\s*\n?\s*"save_client_card_on_file_ordered"/);
    const analyticsIdx = HANDLER.indexOf('event: "card_on_file_saved"');
    expect(analyticsIdx).toBeGreaterThan(-1);
    const freshNotifyIdx = HANDLER.lastIndexOf("await ensureCardChangeNotification(admin,");
    expect(analyticsIdx).toBeLessThan(freshNotifyIdx);
  });

  it("notification content is read only from the still-active saved card", () => {
    const helper = readFileSync(join(process.cwd(), "lib/billing/card-change-notification.ts"), "utf8");
    expect(helper).toContain('.eq("status", "active")');
    expect(BEFORE_FIRST_NOTIFY).toContain('saved?.outcome === "unknown_event_order"');
    expect(BEFORE_FIRST_NOTIFY).toContain('saved?.outcome === "stale_event"');
    expect(BEFORE_FIRST_NOTIFY).not.toContain('if (existing)');
  });
  it("does not wire card notifications into the money / account handlers", () => {
    const moneyRegion = ROUTE.slice(
      ROUTE.indexOf('case "account.updated"'),
      ROUTE.indexOf('case "setup_intent.succeeded"'),
    );
    expect(moneyRegion).not.toContain("ensureCardChangeNotification");
  });
});

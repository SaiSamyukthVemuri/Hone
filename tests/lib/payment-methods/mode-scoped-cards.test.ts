import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../../../", rel), "utf8");
}

describe("1) consent template label", () => {
  it('card_authorization label is "Card-on-file authorization" (no "(deferred)")', () => {
    const src = read("app/(app)/settings/consent/ConsentTemplatesEditor.tsx");
    expect(src).toMatch(/card_authorization: "Card-on-file authorization"/);
    expect(src).not.toMatch(/Card on file \(deferred\)/);
  });
});

describe("2+3) Settings → Payments readiness copy", () => {
  const src = read("app/(app)/settings/payments/PaymentsSettings.tsx");

  it("separates booking-time collection (off) from portal card-on-file (available)", () => {
    expect(src).toMatch(/Public booking does not collect cards from clients/);
    expect(src).toMatch(/Card-on-file is\s*\n?\s*available through the client portal/);
    expect(src).toMatch(/Booking collection off/);
    expect(src).toMatch(/Booking-time card collection not enabled \(portal card-on-file is separate and available\)/);
    expect(src).not.toMatch(/Card collection is not enabled yet\. No cards are being collected\./);
  });

  it("the mode line is informational — never a grey unfinished task in live mode", () => {
    expect(src).toMatch(/<ReadinessItem\s+ok\s+okLabel=\{/);
    expect(src).toMatch(
      /isTestMode \? "Test mode: no live charges" : "Live mode enabled"/,
    );
    expect(src).not.toMatch(/ok=\{isTestMode\}/);
  });
});

describe("4) getActiveCardForStudioClient is mode-scoped", () => {
  it('filters by .eq("stripe_livemode", inferStripeLivemode())', () => {
    const src = read("lib/payment-methods/queries.ts");
    const block = src.slice(src.indexOf('.from("client_payment_methods")'));
    expect(block).toMatch(/\.eq\("stripe_livemode", inferStripeLivemode\(\)\)/);
    expect(src).toMatch(/import \{ inferStripeLivemode \} from "@\/lib\/stripe\/server"/);
  });
});

describe("5) card retire-on-replace is mode-scoped", () => {
  it("the command retires only the SAME-mode active card", () => {
    const sql = read("supabase/migrations/0180_card_payment_method_replacement_integrity.sql");
    const body = sql.slice(sql.indexOf("update public.client_payment_methods"));
    const stmt = body.slice(0, body.indexOf("returning"));
    expect(stmt).toMatch(/cpm\.stripe_livemode = p_stripe_livemode/);
    expect(stmt).toMatch(/cpm\.status = 'active'/);
  });

  it("the webhook passes the EVENT's mode into the command, never a literal", () => {
    const src = read("app/api/stripe/webhook/route.ts");
    const commandIdx = src.indexOf('"save_client_card_on_file_ordered"');
    expect(commandIdx).toBeGreaterThan(-1);
    const call = src.slice(commandIdx);
    const args = call.slice(0, call.indexOf("},"));
    expect(args).toMatch(/p_stripe_livemode: ctx\.livemode/);
    expect(src).not.toMatch(/\.eq\("stripe_livemode", (true|false)\)/);
    expect(args).not.toMatch(/p_stripe_livemode: (true|false)/);
  });
});

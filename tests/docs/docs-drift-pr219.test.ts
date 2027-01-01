import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
function read(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
}
const OVERVIEW = read("docs/00_PRODUCT_OVERVIEW.md");
const AUDIT = read("docs/18_LIVE_PAYMENTS_AUDIT.md");
const SECURITY = read("docs/03_SECURITY_AND_PRIVACY.md");
const MARKDOWN_LITE = read("lib/email/markdown-lite.ts");
describe("docs/00: payment claims match the shipped state", () => {
  it("no longer claims that no code path issues a refund", () => {
    expect(OVERVIEW).not.toMatch(/No code path issues a refund/);
    expect(OVERVIEW).not.toMatch(/No receipt or charge notice email is sent/);
  });
  it("describes test-mode receipts and owner-only refunds as built on the unified ledger", () => {
    expect(OVERVIEW).toMatch(
      /Test-mode receipts and full-amount, owner-only refunds ARE built on the unified `payment_charge_attempts` ledger/,
    );
  });
  it("names 0101 as having dropped the canonical ledger's livemode-false CHECK", () => {
    expect(OVERVIEW).toMatch(
      /DB CHECK that pinned `stripe_livemode = false` on the canonical `payment_charge_attempts` ledger was \*\*dropped by migration 0101\*\*/,
    );
    expect(OVERVIEW).not.toMatch(
      /canonical `payment_charge_attempts` ledger \(and the legacy, read-only `manual_fee_charge_attempts` table\) has a DB CHECK/,
    );
  });
  it("states live rows are supported for approved studios, with evidence", () => {
    expect(OVERVIEW).toMatch(/live payments ARE built and in use/i);
    expect(OVERVIEW).toMatch(/enabled for two approved studios/i);
    expect(OVERVIEW).toMatch(/6 succeeded live-mode charges/i);
  });
  it("keeps the legacy manual_fee_charge_attempts table test-mode-only", () => {
    expect(OVERVIEW).toMatch(
      /only the legacy, read-only `manual_fee_charge_attempts` table still carries one/,
    );
  });
  // Updated 2026-12-17: #1526 made the live allowlist admit late_cancellation_fee for every studio, gated instead by
  // each studio's owner-enabled cancellation-fee rules, so "late-cancel fees are hard-held" stopped being true. The
  // overview must still say no-show fees are held, and must say what gates late-cancellation fees now.
  it("keeps live no-show fees held server-side and says what gates late-cancellation fees", () => {
    expect(OVERVIEW).toMatch(
      /live manual no-show fees \(\*\*server-side hold\*\* except studios listed in `HONE_NO_SHOW_FEE_LIVE_STUDIO_IDS`\)/,
    );
    expect(OVERVIEW).toMatch(/each studio's own cancellation-fee rules gate it/);
    expect(OVERVIEW).not.toMatch(/late-cancel fees \((\*\*)?server-side hard hold|late-cancel fees \(hard-held/);
  });
  it("still refuses to claim broad self-serve live payments are ready", () => {
    expect(OVERVIEW).toMatch(/broad self-serve live payments \(a new studio starts in test mode\)/i);
    expect(OVERVIEW).toMatch(/broad self-serve live payments are not ready/i);
  });
  it("the Soon list no longer defers things that already shipped", () => {
    expect(OVERVIEW).not.toMatch(
      /Soon:[^\n]*(Receipts and refunds|outbox\/claim discipline|Hashed calendar feed tokens|Automated tests \+ CI)/,
    );
    expect(OVERVIEW).toMatch(/Email sends use atomic claim discipline/);
    expect(OVERVIEW).toMatch(/Calendar feed tokens are hashed at rest/);
  });
  it("broad SaaS launch no longer lists refund + receipt code as missing", () => {
    expect(OVERVIEW).not.toMatch(/refund \+ receipt code/);
  });
  it("states supervised live for approved studios without overclaiming broad readiness", () => {
    expect(OVERVIEW).toMatch(/\| Live payment \| \*\*Supervised live for approved studios/);
    expect(OVERVIEW).toMatch(/broad self-serve live payments are not ready/i);
    expect(OVERVIEW).toMatch(/public booking card collection/i);
  });
});
describe("docs/18: legacy fee executor is no longer presented as runtime", () => {
  it("never cites manual-fee-charge.ts as a runtime writer path", () => {
    expect(AUDIT).not.toMatch(/`lib\/billing\/manual-fee-charge\.ts` via/);
    expect(AUDIT).not.toMatch(/is still the live runtime/);
    expect(AUDIT).not.toMatch(/\): still the live runtime/);
    expect(AUDIT).not.toMatch(/The ledger is \*\*still split\*\*/);
  });
  it("inventory row marks the legacy table as read-only history with no runtime writers", () => {
    expect(AUDIT).toMatch(/\*\*none since PR #196\*\*/);
    expect(AUDIT).toMatch(/LEGACY, read-only history/);
  });
  it("fee flow row points at the unified executor and canonical ledger", () => {
    expect(AUDIT).toMatch(
      /No-show \/ late-cancel fee[^\n]*session-payment-charge\.ts[^\n]*unified executor since PR #196/,
    );
  });
  it("gate counts state exactly ONE paymentIntents.create call site", () => {
    expect(AUDIT).toMatch(/`paymentIntents\.create` exactly 1 allowlisted/);
    expect(AUDIT).not.toMatch(/`paymentIntents\.create` exactly 2 allowlisted/);
  });
  it("dual-ledger section is marked resolved without dropping the 0032 cleanup follow-up", () => {
    expect(AUDIT).toMatch(/RESOLVED \(PR #196 unification \+ PR #218 cleanup/);
    expect(AUDIT).toMatch(/still exist in prod with zero runtime references/);
  });
  it("distinguishes its dated historical verdict from today's supervised-live posture", () => {
    expect(AUDIT).toMatch(
      /\*\*Verdict \(2026-06-10 — HISTORICAL; superseded[^)]*\): NOT READY FOR LIVE PAYMENTS\.\*\*/,
    );
    expect(AUDIT).not.toMatch(/^\*\*Verdict: NOT READY FOR LIVE PAYMENTS\.\*\*/m);
    expect(AUDIT).toMatch(/supervised live session payments are live for approved studios/i);
  });
  it("marks its live-mode gate section as superseded rather than current", () => {
    expect(AUDIT).toMatch(/## 2\. Live-mode gates .*NOW SUPERSEDED/);
    expect(AUDIT).toMatch(
      /migration \*\*0101\*\* dropped[\s>]*`payment_charge_attempts_livemode_false_check`/,
    );
    expect(AUDIT).toMatch(/8 rows with `stripe_livemode=true`/);
  });
});
describe("docs/03: OPS_ALERT_EMAILS language matches lib/ops/alert-email.ts", () => {
  it("no longer claims the env var is unread or that email dispatch is deferred", () => {
    expect(SECURITY).not.toMatch(/not read today/);
    expect(SECURITY).not.toMatch(
      /Operator email dispatch is deferred to a future PR/,
    );
  });
  it("states the variable IS read, by which helper, and its production-required status", () => {
    expect(SECURITY).toMatch(
      /`OPS_ALERT_EMAILS` \(comma-separated recipient list\) IS read by that helper/,
    );
    expect(SECURITY).toMatch(/`lib\/ops\/alert-email\.ts`/);
    expect(SECURITY).toMatch(/optional outside production/);
    expect(SECURITY).toMatch(/REQUIRED in production/);
    expect(SECURITY).toMatch(/once-per-instance warning is logged and the email is skipped/);
    expect(SECURITY).toMatch(/durable row and the dashboard are unaffected/);
  });
  it("matches the runtime helper: alert-email.ts really reads OPS_ALERT_EMAILS", () => {
    const helper = read("lib/ops/alert-email.ts");
    expect(helper).toMatch(/process\.env\.OPS_ALERT_EMAILS/);
    expect(helper).not.toMatch(/from "@\/lib\/email\/send-appointment"/);
  });
});
describe("lib/email/markdown-lite.ts: preview usage and escape-first order", () => {
  it("the claimed usage is real: the preview modal consumes markdownLiteToHtml via dangerouslySetInnerHTML", () => {
    const preview = read("app/(app)/settings/studio/PostcareEditingHelpers.tsx");
    expect(preview).toMatch(/markdownLiteToHtml\(/);
    expect(preview).toMatch(/dangerouslySetInnerHTML/);
  });
  it("renderer behavior is unchanged: escape-first order and scheme allowlist intact", () => {
    expect(MARKDOWN_LITE).toMatch(
      /const escaped = escapeHtml\(text\);/,
    );
    expect(MARKDOWN_LITE).toMatch(/lower\.startsWith\("https:\/\/"\)/);
    expect(MARKDOWN_LITE).toMatch(/lower\.startsWith\("mailto:"\)/);
  });
});

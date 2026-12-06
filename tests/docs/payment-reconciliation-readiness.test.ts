import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

function readDoc(rel: string): string {
  return readFileSync(path.resolve(__dirname, "../..", rel), "utf8");
}

const READINESS = readDoc("docs/16_LIVE_PAYMENTS_READINESS.md");
const PAYMENTS = readDoc("docs/06_PAYMENTS_AND_STRIPE.md");
const DEPLOY = readDoc("docs/10_DEPLOYMENT_AND_ENV.md");
const SMOKE = readDoc("docs/12_SMOKE_TESTS.md");
const HANDOFF = readDoc("docs/14_AI_HANDOFF.md");

const SECTION_17 = (() => {
  const start = READINESS.indexOf(
    "## 17. Payment reconciliation + controlled live-payment readiness runbook",
  );
  expect(start, "docs/16 §17 must exist").toBeGreaterThan(-1);
  return READINESS.slice(start);
})();

describe("docs/16 §17: current post-live state (live-capable; Willow still supervised)", () => {
  it("states the current post-live truth (live-capable, proven on a controlled test studio)", () => {
    expect(SECTION_17).toMatch(/production is now LIVE-CAPABLE/i);
    expect(SECTION_17).toMatch(/Live billing (is|has been) PROVEN on a controlled test studio/i);
    expect(SECTION_17).toMatch(/\(historical — 2026-07-02\)/);
  });

  it("keeps Willow's own enablement supervised and does not overclaim broad rollout", () => {
    expect(SECTION_17).toMatch(/Willow still requires her (OWN|own) (live )?onboarding/i);
    expect(SECTION_17).toMatch(/supervised/i);
    expect(SECTION_17).toMatch(/Public booking card collection is OFF/i);
    expect(SECTION_17).toMatch(/separate[\s,]*explicit[\s\S]{0,40}owner-approved[\s\S]{0,20}future step/i);
  });

  it("documents that PR #281 success persistence is complete and authoritative", () => {
    expect(SECTION_17).toMatch(/PR #281/);
    expect(SECTION_17).toMatch(/requires?\s+\*?\*?Stripe success/i);
    expect(SECTION_17).toMatch(/ledger (write|persistence)/i);
  });

  it("documents the webhook reconciliation backstop", () => {
    expect(SECTION_17).toMatch(/payment_intent\.succeeded/);
    expect(SECTION_17).toMatch(/backstop/i);
  });

  it("documents operator visibility via the admin Ops alerts page", () => {
    expect(SECTION_17).toMatch(/\/admin\/ops-alerts/);
    expect(SECTION_17).toMatch(/Ops alerts/);
  });
});

describe("docs/16 §17: forbidden actions without owner approval", () => {
  it("lists the four forbidden live-enablement actions", () => {
    expect(SECTION_17).toMatch(/STRIPE_ALLOW_LIVE_MODE=true/);
    expect(SECTION_17).toMatch(/live Stripe keys|sk_live_/);
    expect(SECTION_17).toMatch(/live charge/i);
    expect(SECTION_17).toMatch(/card-required/i);
  });
});

describe("docs/16 §17: rollback plan is listed", () => {
  it("has an explicit rollback section with the key steps", () => {
    expect(SECTION_17).toMatch(/Rollback plan/i);
    expect(SECTION_17).toMatch(/Disable the live-mode env flag/i);
    expect(SECTION_17).toMatch(/sk_test_/);
    expect(SECTION_17).toMatch(/[Pp]ause the charging path/);
    expect(SECTION_17).toMatch(/Inspect[\s\S]{0,40}ops alerts/i);
    expect(SECTION_17).toMatch(/Stripe dashboard/);
  });
});

describe("docs/16 §17: Before / During / After controlled-payment checklist", () => {
  it("has Before, During, and After sections", () => {
    expect(SECTION_17).toMatch(/Before the first controlled live payment/i);
    expect(SECTION_17).toMatch(/During the first controlled live payment/i);
    expect(SECTION_17).toMatch(/After the first controlled live payment/i);
  });

  it("During: one studio, one operator, one small payment, stop on mismatch", () => {
    expect(SECTION_17).toMatch(/One studio only/i);
    expect(SECTION_17).toMatch(/One operator/i);
    expect(SECTION_17).toMatch(/One small controlled payment/i);
    expect(SECTION_17).toMatch(/Stop immediately on any mismatch/i);
  });
});

describe("docs/16: reconciliation SQL snippets are read-only", () => {
  const sqlBlocks = Array.from(
    SECTION_17.matchAll(/```sql\n([\s\S]*?)```/g),
  ).map((m) => m[1]);

  it("at least the six §17.7 reconciliation queries exist", () => {
    expect(sqlBlocks.length).toBeGreaterThanOrEqual(6);
  });

  it("every sql block begins with a SELECT (after comments)", () => {
    for (const block of sqlBlocks) {
      const firstStatement = block
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith("--"))
        .join(" ");
      expect(firstStatement, `block must start with select: ${block.slice(0, 60)}`).toMatch(
        /^select\b/i,
      );
    }
  });

  it("no sql block contains INSERT/UPDATE/DELETE/DROP/ALTER/TRUNCATE as a statement keyword", () => {
    for (const block of sqlBlocks) {
      const code = block
        .split("\n")
        .map((l) => l.replace(/--.*$/, ""))
        .join("\n");
      expect(code).not.toMatch(/\b(insert|update|delete|drop|alter|truncate)\b/i);
    }
  });
});

describe("docs/16 §17: Stripe gate expectations unchanged", () => {
  it("documents one paymentIntents.create / one refunds.create / zero charges / zero checkout", () => {
    expect(SECTION_17).toMatch(/\*\*one\*\*\s*`paymentIntents\.create`/i);
    expect(SECTION_17).toMatch(/\*\*one\*\*\s*`refunds\.create`/i);
    expect(SECTION_17).toMatch(/\*\*zero\*\*\s*`charges\.create`/i);
    expect(SECTION_17).toMatch(/\*\*zero\*\*\s*`checkout\.sessions`/i);
  });

  it("the corrected §7.2 names session-payment-charge.ts, not the deleted manual-fee-charge.ts", () => {
    expect(READINESS).toMatch(
      /1 occurrence in lib\/billing\/session-payment-charge\.ts only/,
    );
  });
});

describe("docs/16 §17.7: reconciliation queries cover the essential checks", () => {
  it("queries pending_stripe age, ops_alerts, and stripe_events", () => {
    expect(SECTION_17).toMatch(/status = 'pending_stripe'/);
    expect(SECTION_17).toMatch(/from public\.ops_alerts/);
    expect(SECTION_17).toMatch(/from public\.stripe_events/);
  });

  it("references the PR #281 success-persistence critical events", () => {
    expect(SECTION_17).toContain("session_payment_succeeded_write_failed");
    expect(SECTION_17).toContain("session_payment_succeeded_write_zero_rows");
  });

  it("references refund-review alerts", () => {
    expect(SECTION_17).toMatch(/payment_refund_%/);
  });
});

describe("supporting docs frame PR #282 as readiness, not enablement", () => {
  it("docs/06 points at the §17 runbook and says no enablement", () => {
    expect(PAYMENTS).toMatch(/PR #282/);
    expect(PAYMENTS).toMatch(/NOT live-payment enablement/i);
  });

  it("docs/10 has the rollback pointer and reaffirms live disabled", () => {
    expect(DEPLOY).toMatch(/PR #282/);
    expect(DEPLOY).toMatch(/rollback/i);
    expect(DEPLOY).toMatch(/STRIPE_ALLOW_LIVE_MODE/);
  });

  it("docs/12 documents the read-only reconciliation checks", () => {
    expect(SMOKE).toMatch(/Payment reconciliation read-only checks \(PR #282\)/);
    expect(SMOKE).toMatch(/`?SELECT`?-only/);
  });

  it("docs/14 current-status is at PR #282 or later and keeps live payments disabled", () => {
    const m = HANDOFF.match(/Current production status \(as of PR #(\d+)\)/);
    expect(m).not.toBeNull();
    if (m) expect(Number(m[1])).toBeGreaterThanOrEqual(282);
    expect(HANDOFF).toMatch(/HISTORICAL, APPEND-ONLY PER-PR HANDOFF LOG/);
    expect(HANDOFF).toMatch(/None of them is current state/i);
  });
});

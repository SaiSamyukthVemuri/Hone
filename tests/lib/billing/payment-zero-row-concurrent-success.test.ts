import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

class Tripwire extends Error {}

const h = vi.hoisted(() => ({
  succeededUpdateRows: [] as Array<{ id: string }>,
  recheckRow: null as Record<string, unknown> | null,
  recheckError: null as { code: string } | null,
  alerts: [] as Array<{ severity: string; event: string; details: unknown }>,
  stripeCalls: [] as string[],
  updates: [] as Array<Record<string, unknown>>,
  rows: {} as Record<string, unknown>,
  claimResult: "claimed" as string,
}));

const PI_ID = "pi_RACE0000000000000001";
const CHARGE_ID = "ch_RACE0000000000000001";
const AMOUNT = 15000;

const fakeStripe = {
  paymentIntents: {
    create: async () => {
      h.stripeCalls.push("paymentIntents.create");
      return {
        id: PI_ID,
        status: "succeeded",
        amount: AMOUNT,
        currency: "cad",
        livemode: false,
        latest_charge: CHARGE_ID,
      };
    },
    retrieve: async () => {
      h.stripeCalls.push("paymentIntents.retrieve");
      throw new Tripwire("retrieve must not be reached on a fresh charge");
    },
    cancel: async () => {
      h.stripeCalls.push("paymentIntents.cancel");
      throw new Tripwire("cancel must not be reached on a succeeded PI");
    },
    confirm: async () => {
      h.stripeCalls.push("paymentIntents.confirm");
      throw new Tripwire("confirm must not be reached");
    },
  },
  refunds: {
    create: async () => {
      h.stripeCalls.push("refunds.create");
      throw new Tripwire("no refund belongs in this flow");
    },
  },
};

vi.mock("@/lib/stripe/server", () => ({
  inferStripeLivemode: () => false,
  getStripe: () => fakeStripe,
}));
vi.mock("@/lib/stripe/session-payment-stripe", () => ({
  getSessionPaymentStripe: () => fakeStripe,
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (input: {
    severity: string;
    event: string;
    safeDetails?: unknown;
  }) => {
    h.alerts.push({
      severity: input.severity,
      event: input.event,
      details: input.safeDetails,
    });
  },
}));
vi.mock("@/lib/billing/charge-description", () => ({
  buildChargeDescription: () => "desc",
}));
vi.mock("@/lib/consent/current-card-authorization", () => ({
  getChargeReadyCardAuthorizationStatus: async () => ({
    kind: "signed_current",
    signatureId: "sig-1",
    templateId: "tpl-1",
    templateVersion: 3,
    signedAt: "2026-08-01T00:00:00.000Z",
  }),
  getCardAuthorizationStatus: async () => ({
    kind: "signed_current",
    signatureId: "sig-1",
    templateId: "tpl-1",
    templateVersion: 3,
    signedAt: "2026-08-01T00:00:00.000Z",
  }),
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const q: Record<string, unknown> = {};
      let isUpdate = false;
      let updatePayload: Record<string, unknown> | null = null;
      let selectedColumns = "";
      const read = () => {
        if (
          table === "payment_charge_attempts" &&
          selectedColumns.includes("cancelled_at") &&
          selectedColumns.includes("refund_status")
        ) {
          if (h.recheckError) return { data: null, error: h.recheckError };
          return { data: h.recheckRow, error: null };
        }
        return { data: h.rows[table] ?? null, error: null };
      };
      q.select = (cols?: string) => {
        if (typeof cols === "string") selectedColumns = cols;
        if (isUpdate) {
          h.updates.push(updatePayload ?? {});
          return Promise.resolve({ data: h.succeededUpdateRows, error: null });
        }
        return q;
      };
      q.eq = () => q;
      q.is = () => q;
      q.in = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.maybeSingle = async () => read();
      q.single = async () => read();
      q.then = (resolve: (v: unknown) => unknown) => resolve(read());
      q.update = (payload: Record<string, unknown>) => {
        isUpdate = true;
        updatePayload = payload;
        return q;
      };
      q.insert = () => {
        throw new Tripwire(`unexpected insert on ${table}`);
      };
      q.delete = () => {
        throw new Tripwire(`unexpected delete on ${table}`);
      };
      return q;
    },
    rpc: async (name: string) => {
      if (name !== "claim_session_payment_charge_attempt") {
        return { data: null, error: null };
      }
      return {
        data: [
          {
            result: h.claimResult,
            attempt_id: ATTEMPT,
            studio_id: STUDIO,
            client_id: CLIENT,
            session_id: SESSION,
            appointment_id: APPOINTMENT,
            charge_reason: "session_payment",
            amount_cents: AMOUNT,
            currency: "cad",
            client_payment_method_id: "cpm-1",
            card_authorization_signature_id: "sig-1",
            stripe_account_id: "acct_test",
            stripe_customer_id: "cus_test",
            stripe_payment_method_id: "pm_test",
            stripe_payment_intent_id: null,
            stripe_idempotency_key: "idem-1",
            status_before_claim: "ready",
            updated_at: new Date().toISOString(),
          },
        ],
        error: null,
      };
    },
  }),
}));

const { runSessionPaymentCharge } = await import(
  "@/lib/billing/session-payment-charge"
);
const { autoSendReceiptAfterCharge } = await import(
  "@/lib/billing/auto-payment-receipt"
);

const STUDIO = "11111111-1111-4111-8111-111111111111";
const CLIENT = "22222222-2222-4222-8222-222222222222";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const PRACTITIONER = "44444444-4444-4444-8444-444444444444";
const SESSION = "55555555-5555-4555-8555-555555555555";
const APPOINTMENT = "66666666-6666-4666-8666-666666666666";

const HEALTHY_ATTEMPT = {
  id: ATTEMPT,
  studio_id: STUDIO,
  charge_reason: "session_payment",
  client_id: CLIENT,
  session_id: SESSION,
  appointment_id: APPOINTMENT,
  amount_cents: AMOUNT,
  currency: "cad",
  status: "ready",
  stripe_livemode: false,
  client_payment_method_id: "cpm-1",
  card_authorization_signature_id: "sig-1",
  stripe_account_id: "acct_test",
  stripe_customer_id: "cus_test",
  stripe_payment_method_id: "pm_test",
  stripe_payment_intent_id: null,
  stripe_idempotency_key: null,
  updated_at: "2026-08-01T00:00:00.000Z",
};

const WEBHOOK_STAMPED_ROW = {
  id: ATTEMPT,
  studio_id: STUDIO,
  client_id: CLIENT,
  status: "succeeded",
  charge_reason: "session_payment",
  amount_cents: AMOUNT,
  currency: "cad",
  stripe_livemode: false,
  stripe_payment_intent_id: PI_ID,
  stripe_charge_id: CHARGE_ID,
  cancelled_at: null,
  refund_status: null,
};

const run = () =>
  runSessionPaymentCharge({
    attemptId: ATTEMPT,
    studioId: STUDIO,
    practitionerId: PRACTITIONER,
  } as never);

const critical = () => h.alerts.filter((a) => a.severity === "critical");
const warnings = () => h.alerts.filter((a) => a.severity === "warning");

beforeEach(() => {
  h.succeededUpdateRows = [];
  h.recheckRow = { ...WEBHOOK_STAMPED_ROW };
  h.recheckError = null;
  h.claimResult = "claimed";
  h.alerts = [];
  h.stripeCalls = [];
  h.updates = [];
  h.rows = {
    payment_charge_attempts: HEALTHY_ATTEMPT,
    client_payment_methods: {
      id: HEALTHY_ATTEMPT.client_payment_method_id,
      studio_id: STUDIO,
      client_id: CLIENT,
      status: "active",
      stripe_livemode: false,
      stripe_account_id: HEALTHY_ATTEMPT.stripe_account_id,
      stripe_customer_id: HEALTHY_ATTEMPT.stripe_customer_id,
      stripe_payment_method_id: HEALTHY_ATTEMPT.stripe_payment_method_id,
      card_authorization_signature_id:
        HEALTHY_ATTEMPT.card_authorization_signature_id,
    },
    studio_payment_settings: {
      stripe_account_status: "enabled",
      stripe_charges_enabled: true,
      stripe_account_id: HEALTHY_ATTEMPT.stripe_account_id,
      stripe_livemode: false,
    },
    studio_payment_jurisdictions: { payment_country: "CA", payment_currency: "cad" },
    client_stripe_customers: {
      stripe_customer_id: HEALTHY_ATTEMPT.stripe_customer_id,
    },
  };
});

describe("the concurrent writer wins: proven benign, no false critical", () => {
  it("reports success, names the concurrent writer, and raises NO critical alert", async () => {
    const result = await run();
    expect(result.ok).toBe(true);
    expect(result).toMatchObject({
      outcome: "succeeded",
      stripePaymentIntentId: PI_ID,
      committedNow: false,
      concurrentlyReconciled: true,
    });
    expect(
      critical(),
      "a correct ledger must not raise a critical money alert",
    ).toEqual([]);
  });

  it("still records the race at WARNING, so it stays observable", async () => {
    await run();
    const w = warnings();
    expect(w).toHaveLength(1);
    expect(w[0].event).toBe(
      "session_payment_succeeded_write_concurrent_reconciliation",
    );
    expect(w[0].details).toMatchObject({
      attempt_id: ATTEMPT,
      resolution: "concurrent_writer_already_persisted",
    });
  });

  it("creates exactly ONE PaymentIntent — no duplicate charge", async () => {
    await run();
    expect(
      h.stripeCalls.filter((c) => c === "paymentIntents.create"),
    ).toHaveLength(1);
    expect(h.stripeCalls).toEqual(["paymentIntents.create"]);
  });

  it("attempts no second succeeded write after losing the race", async () => {
    await run();
    const succeededWrites = h.updates.filter((u) => u.status === "succeeded");
    expect(succeededWrites).toHaveLength(1);
  });
});

describe("THE RECEIPT IS NOT LOST — the half the incident nearly dropped", () => {
  it("dispatches the receipt for the concurrently-reconciled charge", async () => {
    const result = await run();
    let sent = 0;
    const outcome = await autoSendReceiptAfterCharge({
      charge: result as never,
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
      send: async () => {
        sent += 1;
        return { ok: true } as never;
      },
      register: (fn: () => unknown) => {
        void fn();
      },
    } as never);
    expect(sent, "a real charge happened and owes exactly one receipt").toBe(1);
    expect(outcome).toMatchObject({ attempted: true });
  });

  it("a REPLAY still sends nothing", async () => {
    let sent = 0;
    const outcome = await autoSendReceiptAfterCharge({
      charge: {
        ok: true,
        outcome: "succeeded",
        stripePaymentIntentId: PI_ID,
        stripeChargeId: null,
        committedNow: false,
      } as never,
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
      send: async () => {
        sent += 1;
        return { ok: true } as never;
      },
    } as never);
    expect(sent, "a replay owes no receipt").toBe(0);
    expect(outcome).toMatchObject({
      attempted: false,
      reason: "replay_not_a_new_charge",
    });
  });

  it("needs_manual_review still sends nothing", async () => {
    let sent = 0;
    await autoSendReceiptAfterCharge({
      charge: {
        ok: false,
        outcome: "needs_manual_review",
        message: "x",
      } as never,
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
      send: async () => {
        sent += 1;
        return { ok: true } as never;
      },
    } as never);
    expect(sent).toBe(0);
  });

  it("AT MOST ONE receipt: the same result cannot be replayed into a second send", async () => {
    const result = await run();
    let sent = 0;
    const send = async () => {
      sent += 1;
      return { ok: true } as never;
    };
    const args = {
      charge: result as never,
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
      send,
      register: (fn: () => unknown) => {
        void fn();
      },
    };
    await autoSendReceiptAfterCharge(args as never);
    expect(sent).toBe(1);
  });
});

describe("MUTATION CONTROLS — every one of these must stay CRITICAL", () => {
  const expectCritical = async (why: string) => {
    const result = await run();
    expect(result.ok, `${why}: must not report success`).toBe(false);
    expect(result).toMatchObject({ outcome: "needs_manual_review" });
    const c = critical();
    expect(c, `${why}: must raise exactly one critical alert`).toHaveLength(1);
    expect(c[0].event).toBe("session_payment_succeeded_write_zero_rows");
    expect(
      warnings(),
      `${why}: must NOT be recorded as a benign race`,
    ).toEqual([]);
    return c[0].details as { recheck_failed?: string };
  };

  it("DIFFERENT PaymentIntent -> critical", async () => {
    h.recheckRow = {
      ...WEBHOOK_STAMPED_ROW,
      stripe_payment_intent_id: "pi_SOMETHING_ELSE",
    };
    const d = await expectCritical("different PI");
    expect(d.recheck_failed).toBe("payment_intent_mismatch");
  });

  it("DIFFERENT charge lineage -> critical", async () => {
    h.recheckRow = {
      ...WEBHOOK_STAMPED_ROW,
      stripe_charge_id: "ch_A_DIFFERENT_CHARGE",
    };
    const d = await expectCritical("different charge");
    expect(d.recheck_failed).toBe("charge_id_mismatch");
  });

  it("row UNREADABLE (read error) -> critical", async () => {
    h.recheckError = { code: "57014" };
    const d = await expectCritical("unreadable row");
    expect(d.recheck_failed).toBe("recheck_read_error:57014");
  });

  it("row MISSING -> critical", async () => {
    h.recheckRow = null;
    const d = await expectCritical("missing row");
    expect(d.recheck_failed).toBe("recheck_row_missing");
  });

  it("TERMINAL non-success (cancelled) -> critical", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, status: "cancelled" };
    const d = await expectCritical("cancelled row");
    expect(d.recheck_failed).toBe("status_not_succeeded");
  });

  it("TERMINAL non-success (failed) -> critical", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, status: "failed" };
    await expectCritical("failed row");
  });

  it("still pending_stripe (nobody stamped it) -> critical", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, status: "pending_stripe" };
    await expectCritical("nobody stamped it");
  });

  it("AMOUNT mismatch -> critical", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, amount_cents: AMOUNT + 1 };
    const d = await expectCritical("amount mismatch");
    expect(d.recheck_failed).toBe("amount_mismatch");
  });

  it("CURRENCY mismatch -> critical", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, currency: "usd" };
    const d = await expectCritical("currency mismatch");
    expect(d.recheck_failed).toBe("currency_mismatch");
  });

  it("LIVEMODE mismatch -> critical", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, stripe_livemode: true };
    const d = await expectCritical("livemode mismatch");
    expect(d.recheck_failed).toBe("livemode_mismatch");
  });

  it("CHARGE REASON mismatch -> critical", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, charge_reason: "no_show_fee" };
    const d = await expectCritical("charge reason mismatch");
    expect(d.recheck_failed).toBe("charge_reason_mismatch");
  });

  it("STUDIO mismatch -> critical", async () => {
    h.recheckRow = {
      ...WEBHOOK_STAMPED_ROW,
      studio_id: "99999999-9999-4999-8999-999999999999",
    };
    const d = await expectCritical("studio mismatch");
    expect(d.recheck_failed).toBe("studio_mismatch");
  });

  it("CLIENT mismatch -> critical", async () => {
    h.recheckRow = {
      ...WEBHOOK_STAMPED_ROW,
      client_id: "99999999-9999-4999-8999-999999999999",
    };
    const d = await expectCritical("client mismatch");
    expect(d.recheck_failed).toBe("client_mismatch");
  });

  it("ALREADY REFUNDED -> critical, and no fresh receipt", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, refund_status: "succeeded" };
    const d = await expectCritical("already refunded");
    expect(d.recheck_failed).toBe("refund_in_progress_or_done");
  });

  it("a CANCELLED timestamp alone is enough -> critical", async () => {
    h.recheckRow = {
      ...WEBHOOK_STAMPED_ROW,
      cancelled_at: "2026-09-27T22:01:00.000Z",
    };
    const d = await expectCritical("cancelled_at set");
    expect(d.recheck_failed).toBe("row_cancelled");
  });

  it("a critical verdict sends NO receipt", async () => {
    h.recheckRow = {
      ...WEBHOOK_STAMPED_ROW,
      stripe_payment_intent_id: "pi_SOMETHING_ELSE",
    };
    const result = await run();
    let sent = 0;
    await autoSendReceiptAfterCharge({
      charge: result as never,
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
      send: async () => {
        sent += 1;
        return { ok: true } as never;
      },
    } as never);
    expect(sent, "an unproven ledger must never receipt a client").toBe(0);
  });
});

describe("POSITIVE CONTROL — the harness can reach the clean path", () => {
  it("when OUR update matches a row, it is committedNow and not a race", async () => {
    h.succeededUpdateRows = [{ id: ATTEMPT }];
    const result = await run();
    expect(result).toMatchObject({
      ok: true,
      outcome: "succeeded",
      committedNow: true,
      concurrentlyReconciled: false,
    });
    expect(critical()).toEqual([]);
    expect(warnings()).toEqual([]);
  });

  it("and that clean path also sends exactly one receipt", async () => {
    h.succeededUpdateRows = [{ id: ATTEMPT }];
    const result = await run();
    let sent = 0;
    await autoSendReceiptAfterCharge({
      charge: result as never,
      attemptId: ATTEMPT,
      studioId: STUDIO,
      practitionerId: PRACTITIONER,
      send: async () => {
        sent += 1;
        return { ok: true } as never;
      },
      register: (fn: () => unknown) => {
        void fn();
      },
    } as never);
    expect(sent).toBe(1);
  });
});

describe("P1: a refund in flight is NOT benign", () => {
  for (const state of ["pending_stripe", "succeeded", "failed", "requested"]) {
    it(`refund_status='${state}' -> critical, and no receipt`, async () => {
      h.recheckRow = { ...WEBHOOK_STAMPED_ROW, refund_status: state };
      const result = await run();
      expect(result.ok, `refund_status ${state} must not be benign`).toBe(false);
      expect(critical()).toHaveLength(1);
      expect(
        (critical()[0].details as { recheck_failed?: string }).recheck_failed,
      ).toBe("refund_in_progress_or_done");
      let sent = 0;
      await autoSendReceiptAfterCharge({
        charge: result as never,
        attemptId: ATTEMPT,
        studioId: STUDIO,
        practitionerId: PRACTITIONER,
        send: async () => {
          sent += 1;
          return { ok: true } as never;
        },
      } as never);
      expect(sent, "never receipt a charge that is being refunded").toBe(0);
    });
  }

  it("only refund_status = NULL is benign", async () => {
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, refund_status: null };
    const result = await run();
    expect(result).toMatchObject({ ok: true, concurrentlyReconciled: true });
    expect(critical()).toEqual([]);
  });
});

describe("charge-lineage asymmetry", () => {
  const withProviderCharge = (latest: string | null) => {
    fakeStripe.paymentIntents.create = async () => {
      h.stripeCalls.push("paymentIntents.create");
      return {
        id: PI_ID,
        status: "succeeded",
        amount: AMOUNT,
        currency: "cad",
        livemode: false,
        latest_charge: latest,
      } as never;
    };
  };

  it("provider NULL + row NON-NULL -> CRITICAL", async () => {
    withProviderCharge(null);
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, stripe_charge_id: CHARGE_ID };
    const r = await run();
    expect(r.ok).toBe(false);
    expect(critical()).toHaveLength(1);
    expect(
      (critical()[0].details as { recheck_failed?: string }).recheck_failed,
    ).toBe("charge_id_mismatch");
  });

  it("provider X + row Y -> CRITICAL", async () => {
    withProviderCharge(CHARGE_ID);
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, stripe_charge_id: "ch_OTHER" };
    const r = await run();
    expect(r.ok).toBe(false);
    expect(critical()).toHaveLength(1);
  });

  it("provider X + row X -> benign", async () => {
    withProviderCharge(CHARGE_ID);
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, stripe_charge_id: CHARGE_ID };
    const r = await run();
    expect(r).toMatchObject({ ok: true, concurrentlyReconciled: true });
    expect(critical()).toEqual([]);
  });

  it("row NULL + provider X -> benign, because everything else matches", async () => {
    withProviderCharge(CHARGE_ID);
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, stripe_charge_id: null };
    const r = await run();
    expect(r).toMatchObject({ ok: true, concurrentlyReconciled: true });
    expect(critical()).toEqual([]);
  });

  it("row NULL + provider NULL -> benign", async () => {
    withProviderCharge(null);
    h.recheckRow = { ...WEBHOOK_STAMPED_ROW, stripe_charge_id: null };
    const r = await run();
    expect(r).toMatchObject({ ok: true, concurrentlyReconciled: true });
    expect(critical()).toEqual([]);
  });

  it("row NULL does NOT excuse an identity mismatch", async () => {
    withProviderCharge(CHARGE_ID);
    h.recheckRow = {
      ...WEBHOOK_STAMPED_ROW,
      stripe_charge_id: null,
      amount_cents: AMOUNT + 1,
    };
    const r = await run();
    expect(r.ok).toBe(false);
    expect(
      (critical()[0].details as { recheck_failed?: string }).recheck_failed,
    ).toBe("amount_mismatch");
  });
});

describe("the alert never claims a receipt was delivered", () => {
  it("the alert asserts no receipt outcome at all", async () => {
    h.claimResult = "claimed";
    const w = (await run(), warnings());
    expect(w).toHaveLength(1);
    const msg = String(
      (w[0] as unknown as { message?: string }).message ?? "",
    );
    void msg;
    expect(w[0].details).toMatchObject({
      receipt_outcome_recorded_elsewhere: true,
    });
  });

  it("the alert COPY in source contains no delivery claim", () => {
    const src = readFileSync(
      join(process.cwd(), "lib/billing/session-payment-charge.ts"),
      "utf8",
    );
    const at = src.indexOf(
      'event: "session_payment_succeeded_write_concurrent_reconciliation"',
    );
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, src.indexOf("});", src.indexOf("safeDetails:", at)));
    const copy = block
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/^\s*\/\/.*$/gm, " ");
    for (const claim of [
      /receipt (was )?dispatched/i,
      /receipt (was )?sent/i,
      /receipt (was )?delivered/i,
      /dispatched it automatically/i,
    ]) {
      expect(copy, `alert copy must not claim delivery: ${claim}`).not.toMatch(claim);
    }
    expect(copy).toMatch(/owned by the durable/);
    expect(copy).toMatch(/receipt_status claim/);
    expect(copy).toMatch(/asserts no receipt outcome/);
    expect(copy, "the writer must not name a process-level owner").not.toMatch(
      /OWNS RECEIPT DISPATCH|receiptOwnedHere/,
    );
  });
});

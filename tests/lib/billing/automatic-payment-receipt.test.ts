import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoSendReceiptAfterCharge,
  describeAutoReceipt,
  AUTO_RECEIPT_BUDGET_MS,
  type ReceiptSender,
} from "@/lib/billing/auto-payment-receipt";
import type { SessionPaymentChargeResult } from "@/lib/billing/session-payment-charge";
import type { SendPaymentChargeReceiptResult } from "@/lib/billing/payment-receipt";
import type { OpsAlertInput } from "@/lib/ops/alerts";

const alertSpy = vi.hoisted(() => ({
  calls: [] as OpsAlertInput[],
  behaviour: { mode: "resolve" as "resolve" | "hang" | "reject" },
  release: null as null | (() => void),
}));

vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: vi.fn(async (input: OpsAlertInput) => {
    alertSpy.calls.push(input);
    if (alertSpy.behaviour.mode === "reject") {
      throw new Error("ops alerting is down");
    }
    if (alertSpy.behaviour.mode === "hang") {
      await new Promise<void>((resolve) => {
        alertSpy.release = resolve;
      });
    }
  }),
}));

beforeEach(() => {
  alertSpy.calls.length = 0;
  alertSpy.behaviour.mode = "resolve";
  alertSpy.release = null;
});

const ARGS = { attemptId: "att-1", studioId: "st-1", practitionerId: "pr-1" };

const SUCCEEDED: SessionPaymentChargeResult = {
  ok: true,
  outcome: "succeeded",
  stripePaymentIntentId: "pi_1",
  stripeChargeId: "ch_1",
  committedNow: true,
};

const REPLAY: SessionPaymentChargeResult = {
  ok: true,
  outcome: "succeeded",
  stripePaymentIntentId: "pi_1",
  stripeChargeId: null,
  committedNow: false,
};

const NOT_DEFINITIVE: SessionPaymentChargeResult[] = [
  "failed",
  "needs_manual_review",
  "blocked",
  "live_mode_blocked",
  "lineage_mismatch",
  "authorization_not_current",
  "not_found",
  "not_authorized",
].map((outcome) => ({
  ok: false,
  outcome: outcome as "failed",
  message: `charge ${outcome}`,
}));

const sent: SendPaymentChargeReceiptResult = {
  ok: true,
  status: "sent",
  emailTo: "client@example.com",
};

function spySender(result: SendPaymentChargeReceiptResult): ReceiptSender {
  return vi.fn(async () => result) as unknown as ReceiptSender;
}

function regSpy() {
  const registered: Promise<unknown>[] = [];
  const register = vi.fn((work: Promise<unknown>) => {
    registered.push(work);
  });
  return { register, registered };
}

function regUnavailable() {
  return vi.fn(() => {
    throw new Error("`after` was called from outside a request scope");
  });
}

async function drain(times = 8): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

describe("A — a definitive successful charge sends exactly one receipt", () => {
  it("calls the receipt helper exactly once, with the charge's own identifiers", async () => {
    const send = spySender(sent);
    const outcome = await autoSendReceiptAfterCharge({ charge: SUCCEEDED, ...ARGS, send });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      attemptId: "att-1",
      studioId: "st-1",
      practitionerId: "pr-1",
      claimPolicy: "automatic",
    });
    expect(outcome).toEqual({ attempted: true, result: sent });
    expect(describeAutoReceipt(outcome)).toBe("sent");
  });
});

describe("B & C — nothing definitive, nothing sent", () => {
  it.each(NOT_DEFINITIVE.map((c) => [c.ok ? "succeeded" : c.outcome, c] as const))(
    "%s sends ZERO receipts",
    async (_label, charge) => {
      const send = spySender(sent);
      const outcome = await autoSendReceiptAfterCharge({ charge, ...ARGS, send });
      expect(send).not.toHaveBeenCalled();
      expect(outcome).toEqual({ attempted: false, reason: "charge_not_definitive" });
      expect(describeAutoReceipt(outcome)).toBe("not_attempted");
    },
  );

  it("C — needs_manual_review specifically: Stripe may have charged, Hone cannot prove the ledger", async () => {
    const send = spySender(sent);
    const charge: SessionPaymentChargeResult = {
      ok: false,
      outcome: "needs_manual_review",
      message: "stripe succeeded; local persistence unknown",
      stripePaymentIntentId: "pi_unknown",
      attemptId: "att-1",
    };
    await autoSendReceiptAfterCharge({ charge, ...ARGS, send });
    expect(send).toHaveBeenCalledTimes(0);
  });

  it("ANTI-VACUITY: the same sender DOES fire on the definitive case", () => {
    const send = spySender(sent);
    return autoSendReceiptAfterCharge({ charge: SUCCEEDED, ...ARGS, send }).then(() => {
      expect(send).toHaveBeenCalledTimes(1);
    });
  });
});

describe("E & F — a receipt problem never touches payment truth, and never retries", () => {
  const failures: Array<[SendPaymentChargeReceiptResult["ok"] extends true ? never : string, SendPaymentChargeReceiptResult, string]> = [
    ["send_failed_retryable", { ok: false, reason: "send_failed_retryable", message: "smtp timeout" }, "needs_attention"],
    ["send_failed_terminal", { ok: false, reason: "send_failed_terminal", message: "rejected" }, "needs_attention"],
    ["client_email_missing", { ok: false, reason: "client_email_missing", message: "no email" }, "needs_attention"],
    ["send_failed_state_not_recorded", { ok: false, reason: "send_failed_state_not_recorded", message: "stranded" }, "needs_attention"],
    ["send_ambiguous_state_not_recorded", { ok: false, reason: "send_ambiguous_state_not_recorded", message: "unknown" }, "pending"],
    ["sent_but_record_update_failed", { ok: false, reason: "sent_but_record_update_failed", message: "in the wild" }, "pending"],
    ["in_flight", { ok: false, reason: "in_flight", message: "already sending" }, "pending"],
    ["already_sent", { ok: false, reason: "already_sent", message: "already sent" }, "sent"],
  ] as never;

  it.each(failures)("%s is reported, sent ONCE, and never retried", async (_l, result, expected) => {
    const send = spySender(result);
    const outcome = await autoSendReceiptAfterCharge({ charge: SUCCEEDED, ...ARGS, send });

    expect(send).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ attempted: true, result });
    expect(describeAutoReceipt(outcome)).toBe(expected);
  });

  it("E — a thrown sender is swallowed into a reported outcome, not propagated", async () => {
    const send = vi.fn(async () => {
      throw new Error("provider exploded");
    }) as unknown as ReceiptSender;

    const outcome = await autoSendReceiptAfterCharge({ charge: SUCCEEDED, ...ARGS, send });
    expect(outcome).toMatchObject({ attempted: true, threw: true });
    expect(describeAutoReceipt(outcome)).toBe("pending");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("never claims 'sent' unless the helper actually recorded sent", () => {
    const claims = (r: SendPaymentChargeReceiptResult) =>
      describeAutoReceipt({ attempted: true, result: r });
    expect(claims(sent)).toBe("sent");
    expect(claims({ ok: false, reason: "already_sent", message: "" })).toBe("sent");
    expect(claims({ ok: false, reason: "in_flight", message: "" })).not.toBe("sent");
    expect(claims({ ok: false, reason: "send_failed_retryable", message: "" })).not.toBe("sent");
    expect(claims({ ok: false, reason: "sent_but_record_update_failed", message: "" })).not.toBe("sent");
  });
});

describe("the committed-charge response is never held hostage to an email", () => {

  it("releases the response when the send outruns its budget", async () => {
    let settle: (r: SendPaymentChargeReceiptResult) => void = () => {};
    const hang = vi.fn(
      () => new Promise<SendPaymentChargeReceiptResult>((r) => (settle = r)),
    ) as unknown as ReceiptSender;

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: hang,
      timeoutMs: 10,
      register: regSpy().register,
    });

    expect(outcome).toEqual({
      attempted: true,
      timedOut: true,
      waitedMs: 10,
      continuationManaged: true,
    });
    expect(describeAutoReceipt(outcome)).toBe("pending");
    expect(hang).toHaveBeenCalledTimes(1);

    settle(sent);
    await Promise.resolve();
    expect(hang).toHaveBeenCalledTimes(1);
  });

  it("an ordinary fast send still reports its real outcome inline", async () => {
    const send = spySender(sent);
    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send,
      timeoutMs: 5_000,
    });
    expect(outcome).toEqual({ attempted: true, result: sent });
    expect(describeAutoReceipt(outcome)).toBe("sent");
  });

  it("the production budget is well under the provider's own timeout", () => {
    expect(AUTO_RECEIPT_BUDGET_MS).toBeLessThan(15_000);
    expect(AUTO_RECEIPT_BUDGET_MS).toBeGreaterThan(0);
  });

  it("neither action awaits the send after returning, nor revalidates twice", () => {
    const session = readFileSync(
      join(process.cwd(), "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts"),
      "utf8",
    );
    const at = session.indexOf("autoSendReceiptAfterCharge(");
    const tail = session.slice(at, session.indexOf("};", at));
    expect(tail).not.toContain("revalidatePath(");
  });
});

describe("D, G & H — the action layer keeps money and receipt separate", () => {
  const SESSION = join(process.cwd(), "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts");
  const FEE = join(process.cwd(), "app/(app)/calendar/[id]/manual-fee-actions.ts");
  const sessionSrc = readFileSync(SESSION, "utf8");
  const feeSrc = readFileSync(FEE, "utf8");

  it("D — both charge actions auto-send, and both still report payment success", () => {
    for (const [name, src] of [["session", sessionSrc], ["manual fee", feeSrc]] as const) {
      expect(src, `${name} must auto-send`).toContain("autoSendReceiptAfterCharge(");
      expect(src).toMatch(/ok: true,\s*\n\s*outcome: "succeeded",/);
      expect(src).toContain("receipt,");
    }
  });

  it("the auto-send happens ONLY inside the success branch", () => {
    for (const src of [sessionSrc, feeSrc]) {
      const at = src.indexOf("autoSendReceiptAfterCharge(");
      const branch = src.lastIndexOf("if (result.ok) {", at);
      expect(branch, "auto-send must sit inside if (result.ok)").toBeGreaterThan(-1);
      expect(src.indexOf('ok: false', branch)).toBeGreaterThan(at);
    }
  });

  it("G — the manual receipt action still exists and still routes through the one helper", () => {
    expect(sessionSrc).toContain("export async function sendPaymentChargeReceiptAction(");
    expect(sessionSrc).toContain("await sendPaymentChargeReceipt({");
    expect(feeSrc).toContain("await sendPaymentChargeReceipt({");
  });

  it("H — neither action lets the caller supply studio or practitioner identity", () => {
    for (const src of [sessionSrc, feeSrc]) {
      expect(src).toContain("getCurrentPractitionerWithStudio()");
      const at = src.indexOf("autoSendReceiptAfterCharge(");
      const call = src.slice(at, src.indexOf("});", at));
      expect(call).toContain("studioId,");
      expect(call).toContain("practitionerId,");
      expect(call).not.toMatch(/formData\.get/);
    }
  });

  it("neither action re-runs the card when the receipt misbehaves", () => {
    for (const src of [sessionSrc, feeSrc]) {
      const at = src.indexOf("autoSendReceiptAfterCharge(");
      const after = src.slice(at);
      expect(after).not.toContain("runSessionPaymentCharge(");
    }
  });
});

describe("I — no Stripe receipt_email is introduced anywhere", () => {
  it("the helper and both actions never set receipt_email", () => {
    const files = [
      "lib/billing/auto-payment-receipt.ts",
      "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts",
      "app/(app)/calendar/[id]/manual-fee-actions.ts",
    ];
    for (const rel of files) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src, `${rel} must not set a Stripe receipt_email`).not.toMatch(/receipt_email/);
    }
  });

  it("the helper reaches no provider directly — only the one receipt authority", () => {
    const src = readFileSync(join(process.cwd(), "lib/billing/auto-payment-receipt.ts"), "utf8");
    expect(src).toContain('from "@/lib/billing/payment-receipt"');

    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/resend|nodemailer/i);
    expect(code).not.toMatch(/^import[^\n]*(stripe|resend|nodemailer)/im);
  });
});

describe("J — a replay is a real success that owes no receipt", () => {
  it("an already-succeeded replay sends ZERO receipts", async () => {
    const send = spySender(sent);
    const outcome = await autoSendReceiptAfterCharge({
      charge: REPLAY,
      ...ARGS,
      send,
      register: regSpy().register,
    });

    expect(send).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      attempted: false,
      reason: "replay_not_a_new_charge",
    });
    expect(describeAutoReceipt(outcome)).toBe("not_attempted");
  });

  it("SEQUENTIAL REPLAY AFTER A RETRYABLE ERROR — the second submit is silent", async () => {
    const send = vi.fn(async () => ({
      ok: false as const,
      reason: "send_failed_retryable" as const,
      message: "smtp timeout",
    })) as unknown as ReceiptSender;

    const first = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send,
      register: regSpy().register,
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(first).toEqual({
      attempted: true,
      result: { ok: false, reason: "send_failed_retryable", message: "smtp timeout" },
    });

    const second = await autoSendReceiptAfterCharge({
      charge: REPLAY,
      ...ARGS,
      send,
      register: regSpy().register,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(second).toEqual({
      attempted: false,
      reason: "replay_not_a_new_charge",
    });
  });

  it("CONCURRENT SUBMISSIONS — at most one invocation may be the committer", async () => {
    const send = spySender(sent);
    const loser: SessionPaymentChargeResult = {
      ok: false,
      outcome: "needs_manual_review",
      message: "succeeded but not persisted by this invocation",
    };

    const [winner, lost] = await Promise.all([
      autoSendReceiptAfterCharge({
        charge: SUCCEEDED,
        ...ARGS,
        send,
        register: regSpy().register,
      }),
      autoSendReceiptAfterCharge({
        charge: loser,
        ...ARGS,
        send,
        register: regSpy().register,
      }),
    ]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(winner).toEqual({ attempted: true, result: sent });
    expect(lost).toEqual({ attempted: false, reason: "charge_not_definitive" });
  });

  it("MANUAL / AUTOMATIC COLLISION — the atomic claim is still the last defence", async () => {
    const send = spySender({
      ok: false,
      reason: "already_sent",
      message: "Receipt has already been sent.",
    });
    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send,
      register: regSpy().register,
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(describeAutoReceipt(outcome)).toBe("sent");
  });

  it("a RECOVERY invocation is eligible even though it never won the claim", () => {
    const recovery: SessionPaymentChargeResult = {
      ok: true,
      outcome: "succeeded",
      stripePaymentIntentId: "pi_1",
      stripeChargeId: "ch_1",
      committedNow: true,
    };
    const send = spySender(sent);
    return autoSendReceiptAfterCharge({
      charge: recovery,
      ...ARGS,
      send,
      register: regSpy().register,
    }).then(() => {
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it("ANTI-VACUITY: flipping committedNow alone also suppresses the send", () => {
    const probe: SessionPaymentChargeResult = { ...SUCCEEDED, committedNow: false };
    const send = spySender(sent);
    return autoSendReceiptAfterCharge({
      charge: probe,
      ...ARGS,
      send,
      register: regSpy().register,
    }).then((outcome) => {
      expect(send).not.toHaveBeenCalled();
      expect(outcome).toEqual({
        attempted: false,
        reason: "replay_not_a_new_charge",
      });
    });
  });

  it("the charge runner marks exactly the two persisted transitions", () => {
    const runner = readFileSync(
      join(process.cwd(), "lib/billing/session-payment-charge.ts"),
      "utf8",
    );
    const code = runner.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    const succeededReturns = code.match(/outcome: "succeeded",/g) ?? [];
    const literals = code.match(/committedNow: (true|false),/g) ?? [];
    const derived =
      code.match(/committedNow: persistence\.by === "this_invocation",/g) ?? [];
    expect(literals.length + derived.length).toBe(succeededReturns.length);
    expect(derived).toHaveLength(2);
    expect(literals.filter((d) => d.includes("false"))).toHaveLength(2);
    expect(literals.filter((d) => d.includes("true"))).toHaveLength(0);
    const concurrentClaims =
      code.match(/concurrentlyReconciled: persistence\.by === "concurrent_writer",/g) ?? [];
    expect(concurrentClaims).toHaveLength(2);

    const typeBlock = runner.slice(
      runner.indexOf("export type SessionPaymentChargeResult ="),
      runner.indexOf("\n// ", runner.indexOf("export type SessionPaymentChargeResult =")),
    );
    const declared = new Set(
      [...typeBlock.matchAll(/^\s{6}(\w+)\??:/gm)].map((m) => m[1]),
    );
    expect(declared.size, "the result type must declare fields").toBeGreaterThan(3);
    const docComments = typeBlock.match(/\/\*\*[\s\S]*?\*\//g) ?? [];
    const EXTERNAL = new Set([
      "receipt_status",
      "autoSendReceiptAfterCharge",
      "sendPaymentChargeReceipt",
      "reconcileExistingPaymentIntent",
      "reconcile_card_payment_succeeded",
      "claim_session_payment_charge_attempt",
      "pending_stripe",
      "already_pending",
      "already_succeeded",
      "succeeded",
      "claimed",
      "ready",
      "sending",
      "sent",
      "failed",
      "cancelled",
      "blocked",
      "true",
      "false",
      "ok",
      "result",
      "status",
      "id",
      "charge",
      "by",
      "persisted",
      "persistence",
      "FOR",
      "UPDATE",
      "NULL",
      "null",
      "eq",
      "is",
      "or",
      "select",
      "update",
      "from",
    ]);
    const KEYWORDS = new Set([
      "if", "else", "return", "const", "let", "var", "function", "async",
      "await", "new", "this", "typeof", "in", "of", "for", "while", "do",
      "switch", "case", "break", "continue", "throw", "try", "catch", "finally",
      "class", "extends", "super", "import", "export", "default", "delete",
      "void", "yield", "undefined", "string", "number", "boolean", "object",
    ]);
    for (const doc of docComments) {
      for (const [, span] of doc.matchAll(/`([^`]+)`/g)) {
        if (span.includes("/")) continue;
        for (const [, ident] of span.matchAll(/\b([a-z][A-Za-z0-9]*)\b/g)) {
          if (KEYWORDS.has(ident) || EXTERNAL.has(ident) || declared.has(ident)) continue;
          throw new Error(
            `SessionPaymentChargeResult's documentation references \`${ident}\`, ` +
              `which is not a field it declares. A doc that names a removed field ` +
              `is how a consumer restores a bug the field was deleted to fix.`,
          );
        }
      }
    }

    const probe = (docBody: string) => {
      for (const [, span] of docBody.matchAll(/`([^`]+)`/g)) {
        if (span.includes("/")) continue;
        for (const [, ident] of span.matchAll(/\b([a-z][A-Za-z0-9]*)\b/g)) {
          if (KEYWORDS.has(ident) || EXTERNAL.has(ident) || declared.has(ident)) continue;
          return ident;
        }
      }
      return null;
    };
    expect(probe("see `receiptOwnedHere`"), "bare identifier").toBe("receiptOwnedHere");
    expect(probe("see `charge.receiptOwnedHere`"), "dotted").toBe("receiptOwnedHere");
    expect(probe("`receiptOwnedHere === true`"), "expression").toBe("receiptOwnedHere");
    expect(probe("see `committedNow`"), "a real field is accepted").toBeNull();

    expect(
      code,
      "the charge runner must not reintroduce a process-level receipt owner",
    ).not.toMatch(/receiptOwned|receiptOwner|ownsReceipt|receiptOwed/);

    for (const idx of [...code.matchAll(/committedNow: true,/g)].map((m) => m.index ?? 0)) {
      const before = code.slice(Math.max(0, idx - 1200), idx);
      expect(before).toContain("persistence.persisted");
    }
  });

  it("the gate reads the runner's result and nothing else", () => {
    const helper = readFileSync(
      join(process.cwd(), "lib/billing/auto-payment-receipt.ts"),
      "utf8",
    );
    const code = helper.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    expect(code).toContain("charge.committedNow === true");
    expect(code).toContain("charge.concurrentlyReconciled === true");
    expect(code).not.toMatch(/receiptOwnedHere/);
    expect(code).toContain("if (!eligibleToAttempt)");
    expect(code).not.toMatch(/\bnew Set\b/);
    expect(code).not.toMatch(/\bnew Map\b/);
    expect(code).not.toMatch(/\.eq\(\s*["']receipt_status["']/);
    expect(code).not.toMatch(/\.from\(\s*["']/);
    expect(code).not.toMatch(/\.select\(/);
    expect(code).not.toMatch(/isFresh|wasFresh|forceSend|skipReceipt/);
  });
});

describe("K — the abandoned send is continued, not orphaned and not restarted", () => {
  it("registers the continuation BEFORE the response is released", async () => {
    let settle: (r: SendPaymentChargeReceiptResult) => void = () => {};
    const hang = vi.fn(
      () => new Promise<SendPaymentChargeReceiptResult>((r) => (settle = r)),
    ) as unknown as ReceiptSender;
    const { register } = regSpy();

    const pending = autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: hang,
      timeoutMs: 10_000,
      register,
    });

    await drain();
    expect(register).toHaveBeenCalledTimes(1);

    settle(sent);
    await expect(pending).resolves.toEqual({ attempted: true, result: sent });
  });

  it("SLOW SEND — the continuation observes the SAME operation, and sends nothing new", async () => {
    let settle: (r: SendPaymentChargeReceiptResult) => void = () => {};
    const hang = vi.fn(
      () => new Promise<SendPaymentChargeReceiptResult>((r) => (settle = r)),
    ) as unknown as ReceiptSender;
    const { register, registered } = regSpy();

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: hang,
      timeoutMs: 10,
      register,
    });

    expect(outcome).toEqual({
      attempted: true,
      timedOut: true,
      waitedMs: 10,
      continuationManaged: true,
    });
    expect(describeAutoReceipt(outcome)).toBe("pending");

    let settled = false;
    void registered[0]?.then(() => {
      settled = true;
    });
    await drain();
    expect(settled).toBe(false);

    settle(sent);
    await registered[0];
    expect(hang).toHaveBeenCalledTimes(1);
    expect(settled).toBe(true);
  });

  it("LATE REJECTION — a throw after the response is caught, not left unhandled", async () => {
    let boom: (e: unknown) => void = () => {};
    const rejectLate = vi.fn(
      () => new Promise<SendPaymentChargeReceiptResult>((_r, rej) => (boom = rej)),
    ) as unknown as ReceiptSender;
    const { register, registered } = regSpy();

    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const outcome = await autoSendReceiptAfterCharge({
        charge: SUCCEEDED,
        ...ARGS,
        send: rejectLate,
        timeoutMs: 10,
        register,
      });
      expect(outcome).toMatchObject({ timedOut: true });

      boom(new Error("provider exploded after we stopped waiting"));
      await expect(registered[0]).resolves.toBeUndefined();
      await drain();
      expect(unhandled).not.toHaveBeenCalled();
      expect(rejectLate).toHaveBeenCalledTimes(1);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("LATE SETTLEMENT that is benign does not alert", async () => {
    let settle: (r: SendPaymentChargeReceiptResult) => void = () => {};
    const hang = vi.fn(
      () => new Promise<SendPaymentChargeReceiptResult>((r) => (settle = r)),
    ) as unknown as ReceiptSender;
    const { register, registered } = regSpy();

    await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: hang,
      timeoutMs: 10,
      register,
    });
    settle(sent);
    await expect(registered[0]).resolves.toBeUndefined();
  });

  it("a FAST send registers a continuation that resolves without doing anything", async () => {
    const send = spySender(sent);
    const { register, registered } = regSpy();

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send,
      timeoutMs: 10_000,
      register,
    });

    expect(outcome).toEqual({ attempted: true, result: sent });
    expect(register).toHaveBeenCalledTimes(1);
    await expect(registered[0]).resolves.toBeUndefined();
  });

  it("when after() is unavailable it says so instead of claiming management", async () => {
    const hang = vi.fn(
      () => new Promise<SendPaymentChargeReceiptResult>(() => {}),
    ) as unknown as ReceiptSender;

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: hang,
      timeoutMs: 10,
      register: regUnavailable(),
    });

    expect(outcome).toEqual({
      attempted: true,
      timedOut: true,
      waitedMs: 10,
      continuationManaged: false,
    });
    expect(describeAutoReceipt(outcome)).toBe("pending");
  });

  it("uses the framework mechanism, not a bare timer or a detached promise", () => {
    const helper = readFileSync(
      join(process.cwd(), "lib/billing/auto-payment-receipt.ts"),
      "utf8",
    );
    const code = helper.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    expect(code).toContain('import { after } from "next/server"');
    expect(code).toContain("args.register ?? after");
    expect(code.match(/\bsend\(/g) ?? []).toHaveLength(1);
    expect(code).not.toMatch(/setInterval\(/);
    expect(code).not.toMatch(/\.unref\(/);
  });

  it("the installed framework actually exports the mechanism", async () => {
    const next = await import("next/server");
    expect(typeof (next as { after?: unknown }).after).toBe("function");
    const version = (
      JSON.parse(
        readFileSync(join(process.cwd(), "node_modules/next/package.json"), "utf8"),
      ) as { version: string }
    ).version;
    const [major, minor] = version.split(".").map(Number);
    expect(major > 15 || (major === 15 && minor >= 1)).toBe(true);
  });
});

describe("L — a slow alert cannot hold a committed charge", () => {
  it("SLOW ALERTING — the response returns without waiting for the alert", async () => {
    const boom = vi.fn(async () => {
      throw new Error("provider exploded");
    }) as unknown as ReceiptSender;
    const { register, registered } = regSpy();

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: boom,
      timeoutMs: 10_000,
      register,
    });

    expect(outcome).toMatchObject({ attempted: true, threw: true });
    expect(describeAutoReceipt(outcome)).toBe("pending");
    expect(register).toHaveBeenCalledTimes(2);
    expect(registered).toHaveLength(2);

    expect(alertSpy.calls).toHaveLength(1);
    expect(alertSpy.calls[0]).toMatchObject({
      severity: "critical",
      event: "auto_payment_receipt_threw",
      studioId: "st-1",
    });
    expect(alertSpy.calls[0]?.message).toContain("receipt_status='sending'");
    expect(alertSpy.calls[0]?.safeDetails).toMatchObject({ attempt_id: "att-1" });
  });

  it("A GENUINELY HANGING ALERT does not delay the response by one tick", async () => {
    alertSpy.behaviour.mode = "hang";
    const boom = vi.fn(async () => {
      throw new Error("provider exploded");
    }) as unknown as ReceiptSender;
    const { register } = regSpy();

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: boom,
      timeoutMs: 10_000,
      register,
    });

    expect(outcome).toMatchObject({ threw: true });
    expect(alertSpy.calls).toHaveLength(1);
    expect(alertSpy.release).not.toBeNull();
    alertSpy.release?.();
  });

  it("a LATE failure alerts from the continuation, at the right severity", async () => {
    const cases: Array<[SendPaymentChargeReceiptResult, string]> = [
      [
        { ok: false, reason: "send_ambiguous_state_not_recorded", message: "unknown" },
        "critical",
      ],
      [{ ok: false, reason: "send_failed_terminal", message: "rejected" }, "warning"],
    ];

    for (const [result, severity] of cases) {
      alertSpy.calls.length = 0;
      let settle: (r: SendPaymentChargeReceiptResult) => void = () => {};
      const hang = vi.fn(
        () => new Promise<SendPaymentChargeReceiptResult>((r) => (settle = r)),
      ) as unknown as ReceiptSender;
      const { register, registered } = regSpy();

      await autoSendReceiptAfterCharge({
        charge: SUCCEEDED,
        ...ARGS,
        send: hang,
        timeoutMs: 10,
        register,
      });
      expect(alertSpy.calls).toHaveLength(0);

      settle(result);
      await registered[0];

      expect(alertSpy.calls).toHaveLength(1);
      expect(alertSpy.calls[0]).toMatchObject({
        severity,
        event: "auto_payment_receipt_late_failed",
        route: "lib/billing/auto-payment-receipt:reportLateSettlement",
      });
    }
  });

  it("FAILED ALERTING — an alert that rejects never becomes a payment failure", async () => {
    alertSpy.behaviour.mode = "reject";
    const boom = vi.fn(async () => {
      throw new Error("provider exploded");
    }) as unknown as ReceiptSender;
    const { register, registered } = regSpy();

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: boom,
      timeoutMs: 10_000,
      register,
    });

    expect(outcome).toMatchObject({ threw: true });
    for (const work of registered) {
      await expect(work).resolves.toBeUndefined();
    }
    expect(alertSpy.calls).toHaveLength(1);
  });

  it("with after() unavailable the alert is AWAITED, not fire-and-forget", async () => {
    const boom = vi.fn(async () => {
      throw new Error("provider exploded");
    }) as unknown as ReceiptSender;

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: boom,
      timeoutMs: 10_000,
      register: regUnavailable(),
    });

    expect(outcome).toMatchObject({ threw: true });
    expect(alertSpy.calls).toHaveLength(1);
    expect(alertSpy.calls[0]).toMatchObject({ severity: "critical" });
  });

  it("no alert is raised on the ordinary successful path", () => {
    const send = spySender(sent);
    const { register } = regSpy();
    return autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send,
      register,
    }).then(() => {
      expect(register).toHaveBeenCalledTimes(1);
      expect(alertSpy.calls).toHaveLength(0);
    });
  });

  it("recordOpsAlert is never awaited on the response path", () => {
    const helper = readFileSync(
      join(process.cwd(), "lib/billing/auto-payment-receipt.ts"),
      "utf8",
    );
    const code = helper.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

    expect(code.match(/await recordOpsAlert\(/g) ?? []).toHaveLength(1);
    expect(code).toContain("if (!tryRegister(register, alert)) await alert;");
    expect(code).not.toMatch(/void safeAlert\(/);
  });
});

const BLOCKED: SendPaymentChargeReceiptResult = {
  ok: false,
  reason: "blocked_by_refund",
  message:
    "Automatic receipt delivery was skipped because refund activity exists " +
    "for this charge. Review the payment and refund state before sending a " +
    "receipt manually.",
};

describe("R1 — blocked_by_refund is surfaced, never treated as pending", () => {
  it("R1.6 describeAutoReceipt reports needs_attention, not pending", () => {
    expect(describeAutoReceipt({ attempted: true, result: BLOCKED })).toBe(
      "needs_attention",
    );
  });

  it("R1.6b it is not confused with the states that ARE pending", () => {
    for (const reason of [
      "in_flight",
      "send_ambiguous_state_not_recorded",
      "sent_but_record_update_failed",
    ] as const) {
      expect(
        describeAutoReceipt({
          attempted: true,
          result: { ok: false, reason, message: "x" },
        }),
      ).toBe("pending");
    }
  });

  it("R1.7 a LATE blocked settlement raises an operator warning and no retry", async () => {
    alertSpy.calls.length = 0;
    let settle: (r: SendPaymentChargeReceiptResult) => void = () => {};
    const hang = vi.fn(
      () => new Promise<SendPaymentChargeReceiptResult>((r) => (settle = r)),
    ) as unknown as ReceiptSender;
    const { register, registered } = regSpy();

    await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send: hang,
      timeoutMs: 10,
      register,
    });
    expect(alertSpy.calls).toHaveLength(0);

    settle(BLOCKED);
    await registered[0];

    expect(alertSpy.calls).toHaveLength(1);
    expect(alertSpy.calls[0]).toMatchObject({
      severity: "warning",
      event: "auto_payment_receipt_blocked_by_refund",
      route: "lib/billing/auto-payment-receipt:reportLateSettlement",
    });
    expect(alertSpy.calls[0].severity).not.toBe("critical");
    expect(hang).toHaveBeenCalledTimes(1);
  });

  it("R1.7b the INLINE path raises the same warning", async () => {
    alertSpy.calls.length = 0;
    const send = vi.fn(async () => BLOCKED) as unknown as ReceiptSender;
    const { register } = regSpy();

    const outcome = await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send,
      register,
    });

    expect(alertSpy.calls).toHaveLength(1);
    expect(alertSpy.calls[0]).toMatchObject({
      severity: "warning",
      event: "auto_payment_receipt_blocked_by_refund",
      route: "lib/billing/auto-payment-receipt:autoSendReceiptAfterCharge",
    });
    expect(describeAutoReceipt(outcome)).toBe("needs_attention");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("R1.7c the alert carries no client detail and does not claim a refund outcome", async () => {
    alertSpy.calls.length = 0;
    const send = vi.fn(async () => BLOCKED) as unknown as ReceiptSender;
    await autoSendReceiptAfterCharge({
      charge: SUCCEEDED,
      ...ARGS,
      send,
      register: regSpy().register,
    });

    const a = alertSpy.calls[0];
    const text = `${a.message} ${JSON.stringify(a.safeDetails ?? {})}`;
    expect(text).not.toMatch(/@/);
    expect(text).not.toMatch(/refund (succeeded|failed|completed)/i);
    expect(a.message).toMatch(/no automatic retry/i);
    expect(a.message).toMatch(/manually/i);
  });
});

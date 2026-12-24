import "server-only";
import Stripe from "stripe";
import { fakeDepositReads } from "@/lib/stripe/e2e-fake-deposits";
import {
  appendFakeCallToLedger,
  readFakeOutcome,
  readFakePiState,
  readFakeWebhookTiming,
  writeFakePiState,
} from "@/lib/stripe/e2e-fake-ledger";

export type FakeStripeMethod =
  | "pi_create"
  | "pi_retrieve"
  | "pi_cancel"
  | "refund_create"
  | "refund_retrieve"
  | "refund_list";

export type FakeStripeCall = {
  method: FakeStripeMethod;
  idempotencyKey: string | null;
  stripeAccount: string | null;
  amountCents: number | null;
  currency: string | null;
  resultId: string;
  replay: boolean;
};

const callsByRun = new Map<string, FakeStripeCall[]>();
const idempotentResultByRun = new Map<string, Map<string, string>>();
const seqByRun = new Map<string, number>();
const processNonce = Math.random().toString(16).slice(2, 10).padEnd(8, "0");
type FakeMoney = { amount: number | null; currency: string | null };
const moneyByIdByRun = new Map<string, Map<string, FakeMoney>>();
function rememberMoney(run: string, id: string, money: FakeMoney): void {
  const m = moneyByIdByRun.get(run) ?? new Map<string, FakeMoney>();
  m.set(id, money);
  moneyByIdByRun.set(run, m);
}
type FakeRefundMeta = { charge: string | null; created: number; metadata: Record<string, string> };
const refundMetaByRun = new Map<string, Map<string, FakeRefundMeta>>();
function rememberRefundMeta(run: string, id: string, meta: FakeRefundMeta): void {
  const m = refundMetaByRun.get(run) ?? new Map<string, FakeRefundMeta>();
  m.set(id, meta);
  refundMetaByRun.set(run, m);
}
function recalledRefundMeta(run: string, id: string): FakeRefundMeta | null {
  return refundMetaByRun.get(run)?.get(id) ?? null;
}
type FakeFee = { id: string; amount: number; currency: string | null; refunds: Array<{ id: string; amount: number; created: number; metadata: Record<string, string> }> };
const feeByChargeByRun = new Map<string, Map<string, FakeFee>>();
const feesOf = (run: string): Map<string, FakeFee> => {
  const m = feeByChargeByRun.get(run) ?? new Map<string, FakeFee>();
  feeByChargeByRun.set(run, m);
  return m;
};
const nowSeconds = () => Math.floor(Date.now() / 1000);
const feeReturned = (fee: FakeFee) => fee.refunds.reduce((n, f) => n + f.amount, 0);
// Constraint: as Stripe does it: the rounded-down share of this refund, and the rest with a complete one.
function returnFeePart(run: string, chargeId: string, amount: number, id: string): void {
  const fee = feesOf(run).get(chargeId);
  const paid = recalledMoney(run, chargeId).amount ?? 0;
  if (!fee || paid <= 0) return;
  const refunded = [...(refundMetaByRun.get(run)?.entries() ?? [])].reduce((n, [r, m]) => n + (m.charge === chargeId ? recalledMoney(run, r).amount ?? 0 : 0), 0);
  const part = refunded >= paid ? fee.amount - feeReturned(fee) : Math.floor((fee.amount * amount) / paid);
  if (part > 0) fee.refunds.push({ id: `fr_${id}`, amount: part, created: nowSeconds(), metadata: {} });
}
function recalledMoney(run: string, id: string | null | undefined): FakeMoney {
  if (!id) return { amount: null, currency: null };
  return moneyByIdByRun.get(run)?.get(id) ?? { amount: null, currency: null };
}

type FakePi = {
  id: string;
  status: string;
  amount: number | null;
  currency: string | null;
  metadata: Record<string, string>;
  latestCharge: string | null;
  customer?: string | null;
  lastPaymentError?: { type: "card_error"; code: string; decline_code: string; message: string } | null;
};
const piByIdByRun = new Map<string, Map<string, FakePi>>();
function storePi(run: string, pi: FakePi): void {
  const m = piByIdByRun.get(run) ?? new Map<string, FakePi>();
  m.set(pi.id, pi);
  piByIdByRun.set(run, m);
  try {
    writeFakePiState(run, pi);
  } catch {
  }
}
function storedPi(run: string, id: string): FakePi | null {
  try {
    const persisted = readFakePiState(run, id) as FakePi | null;
    if (persisted) {
      const m = piByIdByRun.get(run) ?? new Map<string, FakePi>();
      m.set(id, persisted);
      piByIdByRun.set(run, m);
      return persisted;
    }
  } catch {
  }
  return piByIdByRun.get(run)?.get(id) ?? null;
}
const CANCELLABLE = new Set(["requires_payment_method", "requires_capture", "requires_confirmation", "requires_action"]);
function piObject(pi: FakePi) {
  const captured = pi.status === "succeeded";
  return {
    id: pi.id,
    object: "payment_intent",
    status: pi.status,
    amount: pi.amount,
    currency: pi.currency,
    metadata: { ...pi.metadata },
    livemode: false,
    amount_received: captured ? (pi.amount ?? 0) : 0,
    latest_charge: pi.latestCharge,
    ...(pi.customer ? { customer: pi.customer } : {}),
    ...(pi.status === "canceled" ? { cancellation_reason: "requested_by_customer" } : {}),
    ...(pi.lastPaymentError ? { last_payment_error: { ...pi.lastPaymentError } } : {}),
  };
}

const DECLINE_ERROR = {
  type: "card_error" as const,
  code: "card_declined",
  decline_code: "generic_decline",
  message: "Your card was declined.",
};
const FAKE_WEBHOOK_DELAY_MS = 750;

export function buildFakePaymentFailedEvent(pi: FakePi, stripeAccount: string | null) {
  return {
    id: `evt_test_e2e_${pi.id}`,
    object: "event",
    api_version: "2024-06-20",
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    type: "payment_intent.payment_failed",
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    ...(stripeAccount ? { account: stripeAccount } : {}),
    data: { object: piObject(pi) },
  };
}

function localOriginOrNull(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" || (u.hostname !== "127.0.0.1" && u.hostname !== "localhost")) return null;
    if (u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

const FAKE_WEBHOOK_REDELIVERIES = 8;
const FAKE_WEBHOOK_REDELIVERY_GAP_MS = 1000;

const timersByRun = new Map<string, Set<ReturnType<typeof setTimeout>>>();
function schedule(run: string, fn: () => void, ms: number): void {
  const set = timersByRun.get(run) ?? new Set<ReturnType<typeof setTimeout>>();
  timersByRun.set(run, set);
  const t = setTimeout(() => {
    set.delete(t);
    fn();
  }, ms);
  set.add(t);
  if (typeof t === "object" && t && "unref" in t) (t as { unref: () => void }).unref();
}

function redeliverLater(run: string, piId: string, account: string | null, attempt: number): void {
  if (attempt > FAKE_WEBHOOK_REDELIVERIES) return;
  schedule(run, () => {
    void (async () => {
      const out = await deliverFakePaymentFailedWebhook(run, piId, account);
      if (!out.delivered) redeliverLater(run, piId, account, attempt + 1);
    })();
  }, FAKE_WEBHOOK_REDELIVERY_GAP_MS);
}
async function redeliverFromFirstAttempt(run: string, piId: string, account: string | null): Promise<void> {
  const out = await deliverFakePaymentFailedWebhook(run, piId, account);
  if (!out.delivered) redeliverLater(run, piId, account, 1);
}

export async function deliverFakePaymentFailedWebhook(
  run: string,
  piId: string,
  stripeAccount: string | null,
  deps: { fetchImpl?: typeof fetch; origin?: string; secret?: string } = {},
): Promise<{ delivered: boolean; status: number | null }> {
  const pi = storedPi(run, piId);
  const secret = deps.secret ?? process.env.STRIPE_WEBHOOK_SECRET;
  if (!pi || !secret) return { delivered: false, status: null };
  const payload = JSON.stringify(buildFakePaymentFailedEvent(pi, stripeAccount));
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  const candidate =
    deps.origin ??
    process.env.HONE_E2E_APP_ORIGIN ??
    (process.env.PORT && /^[0-9]{2,5}$/.test(process.env.PORT) ? `http://127.0.0.1:${process.env.PORT}` : null);
  const origin = candidate ? localOriginOrNull(candidate) : null;
  if (!origin) return { delivered: false, status: null };
  try {
    const res = await (deps.fetchImpl ?? fetch)(`${origin}/api/stripe/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signature },
      body: payload,
    });
    return { delivered: res.ok, status: res.status };
  } catch {
    return { delivered: false, status: null };
  }
}

function runId(): string {
  return process.env.HONE_E2E_RUN_ID ?? "no-run";
}
function nextSeq(run: string): number {
  const n = (seqByRun.get(run) ?? 0) + 1;
  seqByRun.set(run, n);
  return n;
}
function record(run: string, call: FakeStripeCall): void {
  const list = callsByRun.get(run) ?? [];
  list.push(call);
  callsByRun.set(run, list);
  try {
    appendFakeCallToLedger(run, call);
  } catch {
  }
}

function outcomeFor(run: string, idempotencyKey: string | null): "success" | "decline" | "processing" {
  if (!idempotencyKey) return "success";
  try {
    return readFakeOutcome(run, idempotencyKey);
  } catch {
    return "success";
  }
}
function idempotentResult(
  run: string,
  key: string | null | undefined,
): string | null {
  if (!key) return null;
  return idempotentResultByRun.get(run)?.get(key) ?? null;
}
function rememberIdempotent(run: string, key: string | null | undefined, id: string): void {
  if (!key) return;
  const m = idempotentResultByRun.get(run) ?? new Map<string, string>();
  m.set(key, id);
  idempotentResultByRun.set(run, m);
}

export function getFakeStripeCalls(run: string = runId()): ReadonlyArray<FakeStripeCall> {
  return [...(callsByRun.get(run) ?? [])];
}
export function resetFakeStripeState(run: string = runId()): void {
  callsByRun.delete(run);
  idempotentResultByRun.delete(run);
  seqByRun.delete(run);
  moneyByIdByRun.delete(run);
  feeByChargeByRun.delete(run);
  piByIdByRun.delete(run);
  for (const t of timersByRun.get(run) ?? []) clearTimeout(t);
  timersByRun.delete(run);
}

type CreatePiParams = {
  amount?: number | null;
  currency?: string | null;
  metadata?: Record<string, string> | null;
  customer?: string | null;
  application_fee_amount?: number | null;
};
type RequestOpts = { stripeAccount?: string; idempotencyKey?: string } | undefined;

async function synthPaymentIntent(run: string, opts: RequestOpts, params?: CreatePiParams) {
  const key = opts?.idempotencyKey ?? null;
  const existing = idempotentResult(run, key);
  const replay = existing !== null;
  const seq = existing ? null : nextSeq(run);
  const id = existing ?? `pi_test_e2e_${run}_${processNonce}_${seq}`;
  const chargeId = `ch_test_e2e_${run}_${processNonce}_${(id.match(/_(\d+)$/)?.[1] ?? seq) ?? 1}`;
  const outcome = outcomeFor(run, key);
  if (!existing) {
    rememberIdempotent(run, key, id);
  }
  record(run, {
    method: "pi_create",
    idempotencyKey: key,
    stripeAccount: opts?.stripeAccount ?? null,
    amountCents: params?.amount ?? null,
    currency: params?.currency ?? null,
    resultId: id,
    replay,
  });
  const status =
    outcome === "decline"
      ? "requires_payment_method"
      : outcome === "processing"
        ? "processing"
        : "succeeded";
  const money: FakeMoney = existing
    ? recalledMoney(run, id)
    : { amount: params?.amount ?? null, currency: params?.currency ?? null };
  if (!existing) {
    rememberMoney(run, id, money);
    rememberMoney(run, chargeId, money);
    if (outcome === "success" && params?.application_fee_amount) feesOf(run).set(chargeId, { id: `fee_${chargeId}`, amount: params.application_fee_amount, currency: money.currency, refunds: [] });
  }
  if (!existing) {
    storePi(run, {
      id,
      status,
      amount: money.amount,
      currency: money.currency,
      metadata: { ...(params?.metadata ?? {}) },
      latestCharge: outcome === "success" ? chargeId : null,
      customer: params?.customer ?? null,
      lastPaymentError: outcome === "decline" ? { ...DECLINE_ERROR } : null,
    });
  }
  if (outcome === "decline") {
    const declined = storedPi(run, id);
    if (declined) {
      if (!existing) {
        if (readFakeWebhookTiming(run) === "before_return") {
          const first = await deliverFakePaymentFailedWebhook(run, id, opts?.stripeAccount ?? null);
          if (!first.delivered) redeliverLater(run, id, opts?.stripeAccount ?? null, 1);
        } else {
          schedule(run, () => {
            void redeliverFromFirstAttempt(run, id, opts?.stripeAccount ?? null);
          }, FAKE_WEBHOOK_DELAY_MS);
        }
      }
      throw new Stripe.errors.StripeCardError({
        type: "card_error",
        code: DECLINE_ERROR.code,
        decline_code: DECLINE_ERROR.decline_code,
        message: DECLINE_ERROR.message,
        statusCode: 402,
        payment_intent: piObject(declined),
      } as unknown as ConstructorParameters<typeof Stripe.errors.StripeCardError>[0]);
    }
  }
  const stored = storedPi(run, id);
  return {
    ...(stored ? piObject(stored) : {}),
    id,
    status: stored?.status ?? status,
    amount: money.amount,
    currency: money.currency,
    latest_charge: stored ? stored.latestCharge : outcome === "success" ? chargeId : null,
  };
}

export function createFakeStripe(): Stripe {
  const fake = {
    ...fakeDepositReads,
    paymentIntents: {
      create: async (params: CreatePiParams, opts?: RequestOpts) =>
        synthPaymentIntent(runId(), opts, params),
      retrieve: async (id: string, _p?: unknown, opts?: RequestOpts) => {
        record(runId(), {
          method: "pi_retrieve",
          idempotencyKey: null,
          stripeAccount: opts?.stripeAccount ?? null,
          amountCents: null,
          currency: null,
          resultId: id,
          replay: false,
        });
        const run = runId();
        const known = storedPi(run, id);
        if (known) {
          if (known.status === "processing") {
            known.status = "succeeded";
            known.latestCharge = known.latestCharge ?? `ch_test_e2e_${run}_${processNonce}_${(id.match(/_(\d+)$/)?.[1] ?? "r")}`;
            rememberMoney(run, known.latestCharge, { amount: known.amount, currency: known.currency });
            storePi(run, known);
          }
          return piObject(known);
        }
        const chargeId = `ch_test_e2e_${run}_${processNonce}_r`;
        const money = recalledMoney(run, id);
        rememberMoney(run, chargeId, money);
        return {
          id,
          status: "succeeded",
          amount: money.amount,
          currency: money.currency,
          latest_charge: chargeId,
        };
      },
      cancel: async (id: string, _p?: unknown, opts?: RequestOpts) => {
        record(runId(), {
          method: "pi_cancel",
          idempotencyKey: null,
          stripeAccount: opts?.stripeAccount ?? null,
          amountCents: null,
          currency: null,
          resultId: id,
          replay: false,
        });
        const known = storedPi(runId(), id);
        if (known) {
          if (known.status === "canceled") return piObject(known);
          if (!CANCELLABLE.has(known.status)) {
            const err = new Error(`This PaymentIntent (${id}) cannot be canceled because its status is ${known.status}.`) as Error & { type: string; code: string; statusCode: number };
            err.type = "invalid_request_error";
            err.code = "payment_intent_unexpected_state";
            err.statusCode = 400;
            throw err;
          }
          known.status = "canceled";
          storePi(runId(), known);
          return piObject(known);
        }
        return { id, status: "canceled" };
      },
    },
    refunds: {
      create: async (
        params: {
          charge?: string | null;
          amount?: number | null;
          currency?: string | null;
          metadata?: Record<string, string> | null;
          refund_application_fee?: boolean;
        },
        opts?: RequestOpts,
      ) => {
        const run = runId();
        const key = opts?.idempotencyKey ?? null;
        const existing = idempotentResult(run, key);
        const replay = existing !== null;
        const id = existing ?? `re_test_e2e_${run}_${processNonce}_${nextSeq(run)}`;
        const money: FakeMoney = existing
          ? recalledMoney(run, id)
          : {
              amount: params?.amount ?? null,
              currency: recalledMoney(run, params?.charge).currency,
            };
        if (!existing) {
          rememberIdempotent(run, key, id);
          rememberMoney(run, id, money);
          rememberRefundMeta(run, id, { charge: params?.charge ?? null, created: nowSeconds(), metadata: { ...(params?.metadata ?? {}) } });
          if (params?.refund_application_fee && params.charge) returnFeePart(run, params.charge, money.amount ?? recalledMoney(run, params.charge).amount ?? 0, id);
        }
        record(run, {
          method: "refund_create",
          idempotencyKey: key,
          stripeAccount: opts?.stripeAccount ?? null,
          amountCents: params?.amount ?? null,
          currency: params?.currency ?? null,
          resultId: id,
          replay,
        });
        return {
          id,
          status: "succeeded",
          amount: money.amount,
          currency: money.currency,
        };
      },
      retrieve: async (id: string, _params?: unknown, opts?: RequestOpts) => {
        const run = runId();
        const meta = recalledRefundMeta(run, id);
        record(run, { method: "refund_retrieve", idempotencyKey: null, stripeAccount: opts?.stripeAccount ?? null, amountCents: null, currency: null, resultId: id, replay: false });
        if (!meta) {
          const err = new Error(`No such refund: '${id}'`) as Error & { type: string; code: string; statusCode: number };
          err.type = "invalid_request_error";
          err.code = "resource_missing";
          err.statusCode = 404;
          throw err;
        }
        const money = recalledMoney(run, id);
        return { id, status: "succeeded", amount: money.amount, currency: money.currency, charge: meta.charge, metadata: meta.metadata };
      },
      list: async (params: { charge?: string | null }, opts?: RequestOpts) => {
        const run = runId();
        record(run, { method: "refund_list", idempotencyKey: null, stripeAccount: opts?.stripeAccount ?? null, amountCents: null, currency: null, resultId: "", replay: false });
        const data = [...(refundMetaByRun.get(run)?.entries() ?? [])]
          .filter(([, m]) => !params?.charge || m.charge === params.charge)
          .map(([id, m]) => ({ id, status: "succeeded", amount: recalledMoney(run, id).amount, currency: recalledMoney(run, id).currency, charge: m.charge, created: m.created, metadata: m.metadata }));
        return { data, has_more: false };
      },
    },
    charges: {
      retrieve: async (id: string) => {
        const fee = feesOf(runId()).get(id);
        return { id, disputed: false, application_fee_amount: fee?.amount ?? null, application_fee: fee ? { id: fee.id, amount: fee.amount, currency: fee.currency } : null };
      },
    },
    applicationFees: {
      listRefunds: async (id: string) => ({ data: [...([...feesOf(runId()).values()].find((f) => f.id === id)?.refunds ?? [])], has_more: false }),
    },
  };
  return fake as unknown as Stripe;
}

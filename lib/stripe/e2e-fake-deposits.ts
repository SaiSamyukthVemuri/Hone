const DAY = 86_400;
const ARRIVED = Date.UTC(2026, 11, 14) / 1000;

type FeeType = "stripe_fee" | "application_fee" | "tax";

function entry(id: string, type: string, amount: number, over: { fee?: number; fees?: Array<[FeeType, number]>; net?: number; category?: string; source?: string; day?: number } = {}) {
  const fee = over.fee ?? (over.fees ?? []).reduce((n, [, c]) => n + c, 0);
  const created = ARRIVED - (over.day ?? 3) * DAY + 54_000;
  return {
    id: `txn_synth_${id}`,
    object: "balance_transaction" as const,
    amount,
    available_on: ARRIVED - DAY,
    balance_type: "payments" as const,
    created,
    currency: "cad",
    description: null,
    exchange_rate: null,
    fee,
    fee_details: (over.fees ?? (fee === 0 ? [] : [["stripe_fee", fee] as [FeeType, number]])).map(([t, c]) => ({ amount: c, application: null, currency: "cad", description: null, type: t })),
    net: over.net ?? amount - fee,
    reporting_category: over.category ?? type,
    source: over.source ?? null,
    status: "available",
    type,
  };
}

function payout(id: string, amount: number, over: { status?: string; automatic?: boolean; reconciliation?: string; arrival?: number } = {}) {
  const automatic = over.automatic ?? true;
  return {
    id,
    object: "payout" as const,
    amount,
    application_fee: null,
    application_fee_amount: null,
    arrival_date: over.arrival ?? ARRIVED,
    automatic,
    balance_transaction: `txn_synth_${id}`,
    created: (over.arrival ?? ARRIVED) - 2 * DAY,
    currency: "cad",
    description: automatic ? "STRIPE PAYOUT" : null,
    destination: "ba_synth_bank",
    failure_balance_transaction: null,
    failure_code: over.status === "failed" ? "account_closed" : null,
    failure_message: null,
    livemode: false,
    metadata: {},
    method: "standard",
    original_payout: null,
    payout_method: null,
    reconciliation_status: over.reconciliation ?? "completed",
    reversed_by: null,
    source_type: "card",
    statement_descriptor: null,
    status: over.status ?? "paid",
    trace_id: null,
    type: "bank_account" as const,
  };
}

const own = (id: string, amount: number) => entry(id, "payout", -amount, { source: id, day: 2 });

export const FAKE_DEPOSITS = [
  payout("po_synth_waiting", 21_140, { status: "in_transit", reconciliation: "in_progress", arrival: ARRIVED + 3 * DAY }),
  payout("po_synth_everyday", 26_365),
  payout("po_synth_dispute", 5_231, { arrival: ARRIVED - 7 * DAY }),
  payout("po_synth_open", 14_000, { arrival: ARRIVED - 14 * DAY }),
  payout("po_synth_manual", 30_000, { automatic: false, reconciliation: "not_applicable", arrival: ARRIVED - 16 * DAY }),
  payout("po_synth_failed", 7_738, { status: "failed", arrival: ARRIVED - 21 * DAY }),
];

export const FAKE_DEPOSIT_ENTRIES: Readonly<Record<string, ReturnType<typeof entry>[]>> = {
  po_synth_everyday: [
    own("po_synth_everyday", 26_365),
    entry("e1", "charge", 11_300, { fee: 358, source: "ch_synth_e1", day: 3 }),
    entry("e2", "charge", 8_000, { fee: 262, source: "ch_synth_e2", day: 3 }),
    entry("e3", "charge", 14_125, { fee: 440, source: "ch_synth_e3", day: 4 }),
    entry("e4", "refund", -6_000, { source: "re_synth_e4", day: 3 }),
  ],
  po_synth_dispute: [
    own("po_synth_dispute", 5_231),
    entry("d1", "charge", 11_300, { fees: [["stripe_fee", 358], ["application_fee", 113], ["tax", 47]], source: "ch_synth_d1", day: 10 }),
    entry("d2", "charge", 9_000, { fee: 291, source: "ch_synth_d2", day: 11 }),
    entry("d3", "adjustment", -8_000, { fee: 1_500, category: "dispute", source: "dp_synth_d3", day: 10 }),
    entry("d4", "refund", -5_000, { source: "re_synth_d4", day: 10 }),
    entry("d5", "refund_failure", 5_000, { source: "re_synth_d4", day: 9 }),
    entry("d6", "stripe_fee", -4_760, { category: "fee", day: 9 }),
  ],
  po_synth_open: [
    own("po_synth_open", 14_000),
    entry("o1", "charge", 11_300, { fee: 358, source: "ch_synth_o1", day: 17 }),
    entry("o2", "charge", 5_000, { fee: 175, source: "ch_synth_o2", day: 17 }),
    entry("o3", "climate_order_purchase", -1_500, { day: 18 }),
  ],
  po_synth_failed: [own("po_synth_failed", 7_738), entry("f1", "charge", 8_000, { fee: 262, source: "ch_synth_f1", day: 24 })],
};

const FAKE_REFUNDS: Readonly<Record<string, { charge: string; status: string }>> = {
  re_synth_e4: { charge: "ch_synth_e2", status: "succeeded" },
  re_synth_d4: { charge: "ch_synth_d2", status: "failed" },
};

function expandSource(id: string | null) {
  if (id === null) return null;
  const refund = FAKE_REFUNDS[id];
  return refund ? { id, object: "refund" as const, ...refund } : { id, object: id.startsWith("ch_") ? ("charge" as const) : ("payout" as const) };
}

type ListParams = { limit?: number; starting_after?: string; payout?: string; expand?: string[] } | undefined;

function pageOf<T extends { id: string }>(all: readonly T[], params: ListParams) {
  const from = params?.starting_after ? all.findIndex((x) => x.id === params.starting_after) + 1 : 0;
  const data = all.slice(from, from + (params?.limit ?? 10));
  return { object: "list" as const, url: "", data, has_more: from + data.length < all.length };
}

export const fakeDepositReads = {
  payouts: {
    list: async (params?: ListParams) => pageOf(FAKE_DEPOSITS, params),
    retrieve: async (id: string) => {
      const hit = FAKE_DEPOSITS.find((p) => p.id === id);
      if (!hit) throw Object.assign(new Error(`No such payout: '${id}'`), { type: "StripeInvalidRequestError", code: "resource_missing", statusCode: 404 });
      return hit;
    },
  },
  balanceTransactions: {
    list: async (params?: ListParams) => {
      const page = pageOf(FAKE_DEPOSIT_ENTRIES[params?.payout ?? ""] ?? [], params);
      return params?.expand?.includes("data.source") ? { ...page, data: page.data.map((e) => ({ ...e, source: expandSource(e.source) })) } : page;
    },
  },
};

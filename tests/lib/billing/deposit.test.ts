import { describe, expect, it } from "vitest";

import {
  checkAgainstHone,
  depositGroup,
  depositHref,
  depositVerdict,
  explainDeposit,
  isDepositId,
  parseDepositEntry,
  parseDepositHead,
  type DepositEntry,
  type DepositHead,
  type HoneMoneyRecord,
} from "@/lib/billing/deposit";
import { FAKE_DEPOSIT_ENTRIES, FAKE_DEPOSITS } from "@/lib/stripe/e2e-fake-deposits";

const head = (id: string): DepositHead => parseDepositHead(FAKE_DEPOSITS.find((p) => p.id === id) as never)!;
const entries = (id: string): DepositEntry[] => FAKE_DEPOSIT_ENTRIES[id]!.map((e) => parseDepositEntry(e as never)!);
const cents = (x: ReturnType<typeof explainDeposit>) => Object.fromEntries(Object.values(x.lines).map((l) => [l.group, l.cents]));

describe("one deposit, explained", () => {
  it("payments, less refunds and fees, equal the deposit, and the deposit's own entry is not counted", () => {
    const x = explainDeposit(head("po_synth_everyday"), entries("po_synth_everyday"));
    expect(cents(x)).toEqual({ payments: 33_425, refunds: -6_000, fees: -1_060, adjustments: 0 });
    expect(33_425 - 6_000 - 1_060).toBe(26_365);
    expect(x.unresolvedCents).toBe(0);
    expect(x.gaps).toEqual([]);
    expect(x.lines.payments.count).toBe(3);
  });

  it("a dispute is an adjustment, its fee is a fee, and each kind of fee is named", () => {
    const x = explainDeposit(head("po_synth_dispute"), entries("po_synth_dispute"));
    expect(cents(x)).toEqual({ payments: 20_300, refunds: 0, fees: -7_069, adjustments: -8_000 });
    expect(x.unresolvedCents).toBe(0);
    expect(x.lines.adjustments.parts).toEqual([{ label: "Card dispute", cents: -8_000, count: 1 }]);
    expect(Object.fromEntries(x.lines.fees.parts.map((p) => [p.label, p.cents]))).toEqual({ "Stripe fees": -6_909, "Hone payment fee": -113, "Tax on fees": -47 });
    expect(x.lines.refunds.parts.map((p) => p.label)).toEqual(["Refund to a client", "Failed refund, money returned"]);
  });

  it("money Hone cannot place, and a missing amount, are both shown as unresolved", () => {
    const x = explainDeposit(head("po_synth_open"), entries("po_synth_open"));
    expect(x.gaps).toEqual([
      { kind: "unknown_entry", entryId: "txn_synth_o3", type: "climate_order_purchase", cents: -1_500 },
      { kind: "entries_do_not_match_deposit", entriesCents: 14_267, cents: -267 },
    ]);
    expect(x.unresolvedCents).toBe(-1_767);
    expect(depositVerdict(x, { matched: 2, issues: [], notes: [] })).toBe("unresolved");
  });

  it("a kind Stripe adds later is unresolved, and Hone's own earnings are never a studio's money", () => {
    for (const type of ["something_new", "toString", "application_fee", "transfer"]) expect(depositGroup(type), type).toBeNull();
  });

  it("an entry whose fee and net disagree is flagged, and gaps that cancel out are still flagged", () => {
    const [own, a, b, ...rest] = entries("po_synth_everyday");
    const x = explainDeposit(head("po_synth_everyday"), [own!, { ...a!, netCents: a!.netCents + 5 }, { ...b!, netCents: b!.netCents - 5 }, ...rest]);
    expect(x.unresolvedCents).toBe(0);
    expect(x.gaps.map((g) => g.kind)).toEqual(["entry_does_not_add_up", "entry_does_not_add_up"]);
    expect(depositVerdict(x, { matched: 4, issues: [], notes: [] })).toBe("unresolved");
  });

  it("an entry in another currency is never added in", () => {
    const [own, a, ...rest] = entries("po_synth_everyday");
    const x = explainDeposit(head("po_synth_everyday"), [own!, { ...a!, currency: "usd" }, ...rest]);
    expect(x.lines.payments.cents).toBe(22_125);
    expect(x.gaps.map((g) => g.kind)).toEqual(["other_currency", "entries_do_not_match_deposit"]);
    expect(x.unresolvedCents).toBe(a!.netCents);
  });

  it("the same entry read twice counts once, and a fee Stripe did not itemize still counts", () => {
    const list = entries("po_synth_everyday");
    expect(explainDeposit(head("po_synth_everyday"), [...list, list[1]!]).unresolvedCents).toBe(0);
    const bare = explainDeposit(head("po_synth_everyday"), list.map((e) => ({ ...e, fees: [] })));
    expect(bare.lines.fees.cents).toBe(-1_060);
    expect(bare.lines.fees.parts).toEqual([{ label: "Fees Stripe did not itemize", cents: -1_060, count: 3 }]);
  });

  it("for any mix of entries, the lines plus the unresolved amount equal the deposit to the cent", () => {
    let seed = 7;
    const next = (n: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed % n; };
    const types = ["charge", "refund", "adjustment", "stripe_fee", "refund_failure", "tax_fee", "mystery", "payout_failure", "reserve_hold"];
    for (let round = 0; round < 300; round++) {
      const list: DepositEntry[] = Array.from({ length: next(12) }, (_, i) => {
        const amountCents = next(40_000) - 20_000;
        const feeCents = next(900) - 100;
        const odd = next(6) === 0 ? next(50) : 0;
        return { id: `t${i}`, type: types[next(types.length)]!, category: "", sourceId: null, refundOf: null, refundStatus: null, amountCents, feeCents, netCents: amountCents - feeCents + odd, currency: next(9) === 0 ? "usd" : "cad", createdAt: "2026-12-01T00:00:00.000Z", fees: next(2) ? [{ type: "stripe_fee", cents: feeCents - next(3) }] : [] };
      });
      const deposit = { ...head("po_synth_everyday"), amountCents: next(60_000) - 10_000 };
      const x = explainDeposit(deposit, list);
      expect(Object.values(x.lines).reduce((n, l) => n + l.cents, 0) + x.unresolvedCents).toBe(deposit.amountCents);
      for (const l of Object.values(x.lines)) expect(l.parts.reduce((n, p) => n + p.cents, 0)).toBe(l.cents);
      expect(x.gaps.reduce((n, g) => n + (g.kind === "other_currency" ? 0 : g.cents), 0)).toBe(x.unresolvedCents);
      if (x.unresolvedCents !== 0) expect(x.gaps.length).toBeGreaterThan(0);
    }
  });
});

describe("the check against Hone's own records", () => {
  const rec = (sourceId: string, over: Partial<HoneMoneyRecord> = {}): [string, HoneMoneyRecord] => [sourceId, { sourceId, cents: 0, currency: "cad", state: "done", clientId: "c1", ...over }];
  const failed = { state: "failed" } as const;
  const all = new Map([rec("ch_synth_e1", { cents: 11_300 }), rec("ch_synth_e2", { cents: 8_000 }), rec("ch_synth_e3", { cents: 14_125 }), rec("re_synth_e4", { cents: 6_000 })]);
  const list = entries("po_synth_everyday").slice(1);

  it("every payment and refund matches", () => {
    const check = checkAgainstHone(list, all);
    expect(check).toEqual({ matched: 4, issues: [], notes: [] });
    expect(depositVerdict(explainDeposit(head("po_synth_everyday"), list), check)).toBe("adds_up");
  });

  it("names each payment that is missing, different, not paid, or cannot be compared", () => {
    const odd = new Map([rec("ch_synth_e1", { cents: 11_000 }), rec("ch_synth_e2", { cents: 8_000, state: "not_done" }), rec("re_synth_e4", { cents: 6_000, currency: "usd" })]);
    const check = checkAgainstHone(list, odd);
    expect(check.matched).toBe(0);
    expect(check.issues.map((i) => [i.entryId, i.kind, i.honeCents])).toEqual([
      ["txn_synth_e1", "amount_differs", 11_000],
      ["txn_synth_e2", "status_differs", 8_000],
      ["txn_synth_e3", "not_in_hone", null],
      ["txn_synth_e4", "cannot_compare", 6_000],
    ]);
    expect(depositVerdict(explainDeposit(head("po_synth_everyday"), list), check)).toBe("needs_a_look");
  });

  it("a check that could not run is not a pass", () => {
    expect(depositVerdict(explainDeposit(head("po_synth_everyday"), list), null)).toBe("needs_a_look");
  });

  it("a refund that failed in the same deposit matches a refund Hone marked as failed", () => {
    const dispute = entries("po_synth_dispute").slice(1);
    const base = [rec("ch_synth_d1", { cents: 11_300 }), rec("ch_synth_d2", { cents: 9_000 })];
    expect(checkAgainstHone(dispute, new Map([...base, rec("re_synth_d4", { cents: 5_000, ...failed })]))).toEqual({ matched: 4, issues: [], notes: [] });
    for (const state of ["done", "not_done", "to_confirm"] as const) {
      expect(checkAgainstHone(dispute, new Map([...base, rec("re_synth_d4", { cents: 5_000, state })])).issues.map((i) => [i.what, i.kind, i.honeState]), state).toEqual([["failed_refund", "status_differs", state]]);
    }
  });

  describe("a refund and its failure in different deposits", () => {
    const [out, back] = entries("po_synth_dispute").filter((e) => e.sourceId === "re_synth_d4");
    const records = (over: Partial<HoneMoneyRecord>) => new Map([rec("re_synth_d4", { cents: 5_000, ...over })]);

    it("both deposits match once Hone shows the refund as failed, and the first one says why", () => {
      const first = checkAgainstHone([out!], records(failed));
      expect(first).toMatchObject({ matched: 1, issues: [], notes: [{ entryId: "txn_synth_d4", kind: "failed_later" }] });
      expect(checkAgainstHone([back!], records(failed))).toEqual({ matched: 1, issues: [], notes: [] });
    });

    it("a refund Hone still shows as under way stays a problem", () => {
      expect(checkAgainstHone([out!], records({ state: "not_done" })).issues.map((i) => i.kind)).toEqual(["status_differs"]);
    });

    it("Hone saying failed while Stripe says the refund went through stays a problem", () => {
      expect(checkAgainstHone([{ ...out!, refundStatus: "succeeded" }], records(failed)).issues.map((i) => [i.kind, i.honeState])).toEqual([["status_differs", "failed"]]);
      expect(checkAgainstHone([{ ...out!, refundStatus: "canceled" }], records(failed)).issues).toEqual([]);
    });
  });

  it("a refund waiting for the owner is known to Hone, but is not a match yet", () => {
    const check = checkAgainstHone(list, new Map([...all, rec("re_synth_e4", { cents: 6_000, state: "to_confirm" })]));
    expect(check.matched).toBe(3);
    expect(check.issues.map((i) => i.kind)).toEqual(["to_confirm"]);
  });
});

describe("reading Stripe's shapes", () => {
  it("keeps Stripe's arrival day, and says when the contents are not listed or not ready", () => {
    expect(head("po_synth_everyday")).toMatchObject({ arrivesOn: "2026-12-14", status: "paid", breakdown: "ready" });
    expect(head("po_synth_manual").breakdown).toBe("not_listed");
    expect(head("po_synth_waiting")).toMatchObject({ status: "on_the_way", breakdown: "in_progress" });
  });

  it("refuses a value it cannot read instead of treating it as zero", () => {
    const p = FAKE_DEPOSITS[1]!;
    for (const over of [{ amount: null }, { amount: 1.5 }, { currency: "eur" }, { status: "new_status" }, { arrival_date: null }]) expect(parseDepositHead({ ...p, ...over } as never), JSON.stringify(over)).toBeNull();
    const e = FAKE_DEPOSIT_ENTRIES.po_synth_everyday![1]!;
    expect(parseDepositEntry({ ...e, type: "refund", source: { id: "re_1", object: "refund", charge: { id: "ch_1" }, status: "failed" } } as never)).toMatchObject({ sourceId: "re_1", refundOf: "ch_1", refundStatus: "failed" });
    expect(parseDepositEntry(e as never)).toMatchObject({ sourceId: "ch_synth_e1", refundOf: null, refundStatus: null });
    for (const over of [{ net: undefined }, { fee: "358" }, { fee_details: [{ type: "stripe_fee" }] }, { created: null }]) expect(parseDepositEntry({ ...e, ...over } as never), JSON.stringify(over)).toBeNull();
  });

  it("accepts only a Stripe payout id", () => {
    expect(isDepositId("po_1Abc")).toBe(true);
    for (const id of ["ch_1", "po_", "po_1/../x", "po_1?x=1", null, ["po_1"]]) expect(isDepositId(id)).toBe(false);
    expect(depositHref("po_1", "2026-10", 2)).toBe("/financials/statement/deposits/po_1?month=2026-10&page=2");
  });
});

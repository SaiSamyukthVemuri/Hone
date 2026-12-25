import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
import { clientParts } from "@/lib/insurance/client-part";
import { insuredCardRefusal, INSURANCE_UNREADABLE_ERROR, ONLY_WHAT_IS_OWED_ERROR, TAKE_CLIENT_PART_ERROR } from "@/lib/insurance/visit-insurance";
import { classifyVisit } from "@/lib/finance/statement-document";

type Row = Record<string, unknown>;
const S = { waiting: [] as string[], claims: [] as Row[], payments: [] as Row[], visits: [] as Row[], money: [] as Row[], fail: "" };
const db = {
  rpc: async (name: string) => (S.fail === name ? { data: null, error: { code: "57014" } } : { data: name === "insurance_waiting_visits" ? S.waiting : S.money, error: null }),
  from: (table: string) => {
    const q: Row = {};
    for (const k of ["select", "eq", "in"]) q[k] = () => q;
    q.limit = async () => (S.fail === table ? { data: null, error: { code: "57014" } } : { data: table === "insurance_claims" ? S.claims : table === "insurance_visits" ? S.visits : S.payments, error: null });
    return q;
  },
};
const read = () => clientParts(db as never, "s1", ["v1", "v2"]);
const claim = (status: string, client_minor: number | null) => ({ appointment_id: "v1", status, charge_minor: 20000, client_minor });
const money = (received: number) => [{ appointment_id: "v1", total: 20000, received, open: 20000 - received }];
beforeEach(() => { Object.assign(S, { waiting: [], claims: [], payments: [], visits: [], money: [], fail: "" }); vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("what may be asked of the client on an insured visit", () => {
  it("is nothing before the insurer has answered", async () => {
    S.waiting = ["v1"];
    expect(await read()).toEqual(new Map([["v1", "waiting"]]));
  });
  it("is nothing while a sent claim is open, even after insurance was turned off", async () => {
    S.claims = [claim("submitted", null)];
    expect(await read()).toEqual(new Map([["v1", "waiting"]]));
  });
  it("is nothing on a $200 visit whose $30 share is paid, although $170 is open", async () => {
    S.claims = [claim("denied", 3000)]; S.money = money(3000);
    expect(await read()).toEqual(new Map([["v1", 0]]));
  });
  it("is still nothing after the insurer's $100, although $70 is open", async () => {
    S.claims = [claim("answered", 3000)]; S.money = money(13000);
    S.payments = [{ appointment_id: "v1", posted_minor: 10000, credit_minor: 0, written_off_minor: 0, reversed_at: null, credit_reviewed_at: null }];
    expect(await read()).toEqual(new Map([["v1", 0]]));
  });
  it("is the unpaid rest of the client's share", async () => {
    S.claims = [claim("answered", 3000)]; S.money = money(11000);
    S.payments = [{ appointment_id: "v1", posted_minor: 10000, credit_minor: 0, written_off_minor: 0, reversed_at: null, credit_reviewed_at: null }];
    expect(await read()).toEqual(new Map([["v1", 2000]]));
  });
  it("is nothing while nobody has set the client's share", async () => {
    S.claims = [claim("answered", null)];
    expect(await read()).toEqual(new Map([["v1", "waiting"]]));
  });
  it("is the whole price of a denied claim that the client must pay, also before any payment", async () => {
    S.claims = [claim("denied", 20000)];
    expect(await read()).toEqual(new Map([["v1", 20000]]));
  });
  it("stays the client's share after the answered claim is closed", async () => {
    S.claims = [claim("closed", 3000)]; S.money = money(13000);
    S.payments = [{ appointment_id: "v1", posted_minor: 10000, credit_minor: 0, written_off_minor: 0, reversed_at: null, credit_reviewed_at: null }];
    expect(await read()).toEqual(new Map([["v1", 0]]));
  });
  it("is not limited once the visit is changed to self-pay", async () => {
    S.claims = [claim("closed", 3000)]; S.visits = [{ appointment_id: "v1", coverage: "self_pay" }];
    expect(await read()).toEqual(new Map());
  });
  it("is not limited once the claim is closed without a share, or without a claim", async () => {
    S.claims = [claim("closed", null)];
    expect(await read()).toEqual(new Map());
  });
  it.each(["insurance_waiting_visits", "insurance_claims", "insurance_payments", "insurance_visit_money"])("is unknown, never the whole amount, when %s cannot be read", async (fail) => {
    S.claims = [claim("answered", 3000)]; S.money = money(3000); S.fail = fail;
    expect(await read()).toBeNull();
  });
});

describe("a card charge outside the visit's bill", () => {
  const full = { cents: 20000, bookedCents: 20000, stillOwed: false };
  it("is refused for an insured visit, except a smaller amount that is recorded as still owed", () => {
    expect(insuredCardRefusal({ copayCents: 3000 }, full)).toBe(TAKE_CLIENT_PART_ERROR);
    expect(insuredCardRefusal({ copayCents: 3000 }, { ...full, cents: 3000 })).toBe(TAKE_CLIENT_PART_ERROR);
    expect(insuredCardRefusal({ copayCents: 3000 }, { ...full, stillOwed: true })).toBe(ONLY_WHAT_IS_OWED_ERROR);
    expect(insuredCardRefusal({ copayCents: 3000 }, { ...full, cents: 3000, stillOwed: true })).toBeNull();
  });
  it("may be the full price once the claim says that the client owes it", () => {
    expect(insuredCardRefusal({ copayCents: 3000 }, { ...full, stillOwed: true, clientOwes: 20000 })).toBeNull();
    expect(insuredCardRefusal({ copayCents: 3000 }, { ...full, stillOwed: true, clientOwes: 3000 })).toBe(ONLY_WHAT_IS_OWED_ERROR);
  });
  it("is refused when insurance could not be read, and untouched without insurance", () => {
    expect(insuredCardRefusal("unreadable", { ...full, cents: 1, stillOwed: true })).toBe(INSURANCE_UNREADABLE_ERROR);
    expect(insuredCardRefusal(null, full)).toBeNull();
  });
});

describe("a visit on the client's statement", () => {
  const visit = (clientPart?: number | "waiting" | "unreadable") => classifyVisit({
    appointmentId: "v1", clientId: "c1", localDate: "2026-12-01", localTime: "10:00", startsAt: "2026-12-01T15:00:00Z", serviceName: "Electrolysis", scheduledMinutes: 60, practitionerId: "p1", practitionerName: "P",
    feeCandidates: [{ source: "settlement_quote", cents: 20000 }], lines: [{ kind: "collected_cash", cents: 3000 }, { kind: "bill_note", cents: null }] as never, ...(clientPart === undefined ? {} : { clientPart }),
  });
  it("asks for the open amount without insurance, for the share only with it, and for nothing while it waits", () => {
    expect(visit()).toMatchObject({ state: "confirmed_unpaid", owedCents: 17000 });
    expect(visit(2000)).toMatchObject({ state: "confirmed_unpaid", owedCents: 2000 });
    expect(visit(0)).toMatchObject({ state: "paid", owedCents: null });
    expect(visit("waiting")).toMatchObject({ owedCents: null, insurerHold: "waiting" });
    expect(visit("unreadable")).toMatchObject({ owedCents: null, insurerHold: "unreadable" });
  });
});

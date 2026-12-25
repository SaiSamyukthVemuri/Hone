import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
import { clientParts, clientShare } from "@/lib/insurance/client-part";
import { clientLimit } from "@/lib/insurance/visit-insurance";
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
  // That the claim can still be read once insurance is off is proved in tests/db/insurance-open-claims.db.test.ts.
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
  it("is nothing once the claim is closed without a share, until the visit is changed to self-pay", async () => {
    S.claims = [claim("closed", null)]; S.money = money(13000);
    expect(await read()).toEqual(new Map([["v1", "waiting"]]));
    S.visits = [{ appointment_id: "v1", coverage: "self_pay" }];
    expect(await read()).toEqual(new Map());
  });
  it("is unknown when it can't be read whether a visit with a closed claim is self-pay", async () => {
    S.claims = [claim("closed", null)]; S.fail = "insurance_visits";
    expect(await read()).toBeNull();
  });
  it("is the first insurer's share when the second claim is closed without one", async () => {
    S.claims = [claim("answered", 3000), claim("closed", null)]; S.money = money(11000);
    S.payments = [{ appointment_id: "v1", posted_minor: 10000, credit_minor: 0, written_off_minor: 0, reversed_at: null, credit_reviewed_at: null }];
    expect(await read()).toEqual(new Map([["v1", 2000]]));
  });
  it("is not limited without a claim", async () => expect(await read()).toEqual(new Map()));
  it.each(["insurance_waiting_visits", "insurance_claims", "insurance_payments", "insurance_visit_money"])("is unknown, never the whole amount, when %s cannot be read", async (fail) => {
    S.claims = [claim("answered", 3000)]; S.money = money(3000); S.fail = fail;
    expect(await read()).toBeNull();
  });
});

describe("the whole share, before anything was paid", () => {
  const share = () => clientShare(db as never, "s1", "v1");
  it("is what the claim says, whatever is open or already paid", async () => {
    S.claims = [claim("answered", 3000)]; S.money = [{ appointment_id: "v1", total: 20000, received: 13000, open: 0 }];
    expect(await share()).toBe(3000);
    S.claims = [claim("closed", 3000)];
    expect(await share()).toBe(3000);
  });
  it("waits, is not set, or is unknown exactly as above", async () => {
    S.claims = [claim("answered", null)];
    expect(await share()).toBe("waiting");
    S.claims = [claim("closed", null)];
    expect(await share()).toBe("waiting");
    S.visits = [{ appointment_id: "v1", coverage: "self_pay" }];
    expect(await share()).toBe("none");
    S.fail = "insurance_claims";
    expect(await share()).toBeNull();
  });
});

describe("the most that may still be charged to the client of an insured visit", () => {
  const visit = { priceCents: 20000, paidCents: 1000 };
  it("is the share on the claim, or the copay on file, less what the client paid; with neither, never the whole price", () => {
    expect(clientLimit(3000, 4500, visit)).toBe(3500);
    expect(clientLimit(3000, "waiting", visit)).toBe(2000);
    expect(clientLimit(0, "waiting", visit)).toBe(0);
    expect(clientLimit(null, "waiting", visit)).toBe(18999);
  });
  it("is not set once the visit is the client's own", () => expect(clientLimit(3000, "none", visit)).toBeNull());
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

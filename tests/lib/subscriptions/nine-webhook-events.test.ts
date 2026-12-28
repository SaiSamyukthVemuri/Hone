import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "./rehearsal/memory-store";
import { loadShippedCode, Rehearsal } from "./rehearsal/rehearsal";
import { SCENARIOS } from "./rehearsal/scenarios";

// The live webhook endpoint is subscribed to fourteen event types. Five are only for the money figures of the Admin pages; nine carry a subscription. Seven of them are what the lifecycle rehearsal delivers once,
// twice at the same moment, late and newest first, over the shipped route. The other two are proved in tax-watch.test.ts.
const REHEARSED = [
  "checkout.session.completed", "customer.subscription.created", "customer.subscription.deleted", "customer.subscription.updated",
  "customer.updated", "invoice.paid", "invoice.payment_failed",
];
const MONEY_FIGURES = ["charge.dispute.funds_reinstated", "charge.dispute.funds_withdrawn", "refund.created", "refund.failed", "refund.updated"];
const IN_TAX_WATCH = ["invoice.finalization_failed", "invoice.upcoming"];

let store: MemoryStore;
beforeAll(async () => {
  vi.doMock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => store.admin }));
  await loadShippedCode();
}, 60_000);
beforeEach(() => {
  store = new MemoryStore();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("the events of the live endpoint", () => {
  it("seven are delivered by the rehearsal's stories, no more and no fewer", async () => {
    const seen = new Set<string>();
    for (const scenario of SCENARIOS) {
      const rehearsal = new Rehearsal(store, "solo", "in order");
      await rehearsal.run(scenario.steps);
      for (const event of rehearsal.history) seen.add(event.type);
    }
    expect([...seen].toSorted()).toEqual(REHEARSED);
  });

  it.each(REHEARSED)("%s alone, sent again three times after the story, changes nothing and is acknowledged", async (type) => {
    const story = SCENARIOS.find((s) => s.name === (type === "customer.updated" ? "Renewals paid from credit" : type === "customer.subscription.deleted" ? "Stripe gives up" : "Failed renewal"))!;
    const rehearsal = new Rehearsal(store, "solo", "in order");
    const before = await rehearsal.run(story.steps);
    const again = rehearsal.history.filter((event) => event.type === type);
    expect(again.length).toBeGreaterThan(0);
    for (let n = 0; n < 3; n++) await rehearsal.send(again);
    expect(await rehearsal.outcome()).toEqual(before);
  });

  it.each(MONEY_FIGURES)("%s changes no subscription and is acknowledged", async (type) => {
    const rehearsal = new Rehearsal(store, "solo", "in order");
    const before = await rehearsal.run(SCENARIOS.find((s) => s.name === "Failed renewal")!.steps);
    const [any] = rehearsal.history;
    await rehearsal.send([{ ...any, id: "evt_money", type, data: { object: { id: "re_1", object: type.startsWith("refund") ? "refund" : "dispute" } } } as typeof any]);
    expect(await rehearsal.outcome()).toEqual(before);
  });

  it("a studio that pays an earlier price renews when Hone sells another one, and only while that price is listed", async () => {
    const renewal = async (listed: string) => {
      store = new MemoryStore();
      const rehearsal = new Rehearsal(store, "solo", "in order");
      await rehearsal.run(["signs up and pays"]);
      const { ending, ownerEmails } = await rehearsal.renewAfterNewPrice(listed);
      return { alerts: ending.operatorAlerts, receipts: ownerEmails.filter((mail) => mail === "receipt").length };
    };
    expect(await renewal("PAID:solo:4900")).toEqual({ alerts: [], receipts: 2 });
    expect(await renewal("")).toEqual({ alerts: ["paid_invoice_unrecognized_for_operator"], receipts: 1 });
  });

  it("the activation runbook subscribes to exactly these fourteen", () => {
    const runbook = readFileSync("docs/billing/ACTIVATION-RUNBOOK.md", "utf8");
    const list = runbook.split("<!-- webhook-events -->")[1] ?? "";
    expect([...list.matchAll(/^\* `([a-z._]+)`/gm)].map((m) => m[1]).toSorted()).toEqual([...REHEARSED, ...IN_TAX_WATCH, ...MONEY_FIGURES].toSorted());
  });
});

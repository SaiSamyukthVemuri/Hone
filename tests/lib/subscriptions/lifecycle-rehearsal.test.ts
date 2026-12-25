// The subscription lifecycle rehearsal without a database: every row of the scenario table, on both plans, under every
// kind of delivery. Run it with: npx vitest run tests/lib/subscriptions/lifecycle-rehearsal.test.ts
// The same table runs on the real database commands in tests/db/subscription-lifecycle-rehearsal.db.test.ts.

import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "./rehearsal/memory-store";
import { expectNothingNew, expectOnce, expectOneStudioAfterStartingAgain, expectOneStudioAfterTheCorrection, loadShippedCode, Rehearsal } from "./rehearsal/rehearsal";
import { TAX_PLACES, type TaxPlace } from "./rehearsal/fake-stripe";
import { DELIVERIES, DELIVERY_NAMES, PLANS, SCENARIOS, scenarioTable } from "./rehearsal/scenarios";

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

const PLACES = Object.keys(TAX_PLACES) as TaxPlace[];
const RUNS = PLACES.flatMap((place) => PLANS.flatMap((plan) => DELIVERY_NAMES.map((delivery) => ({ place, plan, delivery }))));

describe.each(SCENARIOS)("$name", (scenario) => {
  it.each(RUNS)("$plan, $place, events $delivery", async ({ place, plan, delivery }) => {
    expectOnce(await new Rehearsal(store, plan, delivery, place).run(scenario.steps), scenario, plan, delivery, place);
  });

  it.each(PLANS)("%s: every old event sent once more changes no studio, charge, email or status", async (plan) => {
    const rehearsal = new Rehearsal(store, plan, "in order");
    const before = await rehearsal.run(scenario.steps);
    await rehearsal.send(rehearsal.history);
    expectNothingNew(await rehearsal.outcome(), before);
  });

  it.each(PLANS)("%s: every old event sent once more alarms no operator", async (plan) => {
    const rehearsal = new Rehearsal(store, plan, "in order");
    await rehearsal.run(scenario.steps);
    await rehearsal.send(rehearsal.history);
    expect((await rehearsal.outcome()).ending.operatorAlerts).toEqual([]);
  });
});

it.each(PLANS)("%s: a first payment that Hone refused, sent again from Stripe after the correction, opens exactly one studio", async (plan) => {
  await expectOneStudioAfterTheCorrection(new Rehearsal(store, plan, "repeated"), plan);
});

it.each(PLANS)("%s: a first payment that was refused, refunded and canceled in Stripe lets the same buyer start again, once", async (plan) => {
  await expectOneStudioAfterStartingAgain(new Rehearsal(store, plan, "repeated"), plan);
});

describe("the rehearsal notices when something happens twice or is lost", () => {
  const first = SCENARIOS[0];

  class StudioPerEvent extends MemoryStore {
    protected override command(fn: string, args: Record<string, unknown>): unknown {
      const result = super.command(fn, args);
      if (result === "duplicate") this.studios.set(randomUUID(), { owner: String(args.p_user), created: Date.now() });
      return result;
    }
  }
  class ReceiptPerEvent extends MemoryStore {
    protected override command(fn: string, args: Record<string, unknown>): unknown {
      const result = super.command(fn, args);
      const receipt = this.notices.find((n) => n.invoice === args.p_invoice && n.kind === "receipt");
      if (result === "duplicate" && receipt) this.notices.push({ ...receipt, id: randomUUID(), sentAt: null, hash: null, firstSendAt: null, retryAt: 0 });
      return result;
    }
  }
  class CheckoutPerPress extends MemoryStore {
    protected override command(fn: string, args: Record<string, unknown>): unknown {
      if (fn === "claim_hone_checkout_generation") return ++this.attempts.get(String(args.p_attempt))!.generation;
      return fn === "bind_hone_checkout" ? true : super.command(fn, args);
    }
  }

  it.each([
    ["a second studio", StudioPerEvent, "studios"],
    ["a second receipt", ReceiptPerEvent, "one receipt for each charge"],
    ["a second charge", CheckoutPerPress, "charges"],
  ] as const)("%s", async (_, Broken, says) => {
    store = new Broken();
    const outcome = await new Rehearsal(store, "solo", "repeated").run(first.steps);
    expect(() => expectOnce(outcome, first, "solo", "repeated")).toThrow(says);
  });

  class OldEventRefused extends MemoryStore {
    protected override command(fn: string, args: Record<string, unknown>): unknown {
      const result = super.command(fn, args);
      if (fn === "hone_billing_invoice_known") return false;
      return result === "duplicate" ? "refused" : result;
    }
  }
  it("a false operator alert when an old event is sent again", async () => {
    store = new OldEventRefused();
    const scenario = SCENARIOS.find((s) => s.name === "Renewal")!;
    const rehearsal = new Rehearsal(store, "solo", "in order");
    const before = await rehearsal.run(scenario.steps);
    await rehearsal.send(rehearsal.history);
    const after = await rehearsal.outcome();
    expect(() => expectNothingNew(after, before)).toThrow("operator alerts after old events");
  });

  class EarlyNewsLost extends MemoryStore {
    protected override command(fn: string, args: Record<string, unknown>): unknown {
      const result = super.command(fn, args);
      return result === "retry_after_initial" ? "duplicate" : result;
    }
  }
  it.each([
    ["Renewal", "one receipt for each charge"],
    ["Failed renewal", "owner emails"],
  ])("%s: news that reaches Hone before the first payment, and is not asked for again", async (name, says) => {
    store = new EarlyNewsLost();
    const scenario = SCENARIOS.find((s) => s.name === name)!;
    const outcome = await new Rehearsal(store, "solo", "out of order").run(scenario.steps);
    expect(() => expectOnce(outcome, scenario, "solo", "out of order")).toThrow(says);
  });
});

describe("the owner does not wait for the scheduled job", () => {
  class WithoutTheJob extends Rehearsal {
    job = false;
    protected override async runJobs(): Promise<void> {
      if (this.job) await super.runJobs();
    }
    async runTheJob(): Promise<void> {
      this.job = true;
      await this.runJobs();
    }
  }
  // The email about the pause is due when the week is over, not when Stripe says something, so only the job sends it.
  const atOnce = SCENARIOS.filter((s) => !s.steps.includes("seven days pass"));

  it.each(atOnce.flatMap((s) => PLANS.map((plan) => [s.name, plan, s] as const)))("%s, %s: every email leaves with Stripe's message", async (_name, plan, scenario) => {
    expectOnce(await new WithoutTheJob(store, plan, "repeated").run(scenario.steps), scenario, plan, "repeated");
  });

  it("a receipt the mail service refused stays waiting, does not trouble Stripe, and the job sends it once", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    try {
      const buyer = new WithoutTheJob(store, "solo", "in order");
      const { emails } = buyer.mailbox.transport as unknown as { emails: { send: (mail: { subject: string }, options?: unknown) => Promise<unknown> } };
      const send = emails.send;
      let tries = 0;
      emails.send = async (mail, options) => {
        if (!/is active$/.test(mail.subject) || tries++ > 0) return send(mail, options);
        return { data: null, error: { name: "rate_limit_exceeded", statusCode: 429 } };
      };
      expect((await buyer.run(["signs up and pays"])).receiptsFor).toEqual([]);
      await buyer.runTheJob();
      expect((await buyer.outcome()).receiptsFor).toEqual([]);
      vi.setSystemTime(Date.now() + 5 * 60_000 + 1000);
      await buyer.runTheJob();
      await buyer.runTheJob();
      expect((await buyer.outcome()).receiptsFor).toHaveLength(1);
      expect(tries).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("the document prints the table that runs", () => {
  const doc = readFileSync("docs/billing/SUBSCRIPTION-REHEARSAL.md", "utf8");
  expect(doc).toContain(scenarioTable());
  for (const [name, meaning] of Object.entries(DELIVERIES)) expect(doc).toContain("- **" + name + "**: " + meaning);
});

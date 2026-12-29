import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import net from "node:net";
import { MemoryStore } from "../lib/subscriptions/rehearsal/memory-store";
import { expectOnce, loadShippedCode, Rehearsal } from "../lib/subscriptions/rehearsal/rehearsal";
import { SCENARIOS } from "../lib/subscriptions/rehearsal/scenarios";
import { replay, type Step } from "./ops-fault";

class CheckoutStore extends MemoryStore {
  readonly welcomeResults: unknown[] = [];

  protected override command(fn: string, args: Record<string, unknown>): unknown {
    if (fn === "claim_studio_message") return null;
    if (fn === "claim_welcome_email_attempt") return "attempt";
    if (fn === "record_welcome_email_result") {
      this.welcomeResults.push(args.p_status);
      return true;
    }
    return super.command(fn, args);
  }
}

let store: CheckoutStore;
const connect = net.Socket.prototype.connect;
beforeAll(async () => {
  vi.doMock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => store.admin }));
  await loadShippedCode();
}, 60_000);
afterAll(() => {
  net.Socket.prototype.connect = connect;
});
beforeEach(() => {
  store = new CheckoutStore();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function checkout() {
  const run = new Rehearsal(store, "solo", "in order");
  await run.meet();
  run.stripe.payCheckout(await run.pressOnce());
  const events = run.stripe.takeEvents();
  expect(events.map(e => e.type)).toEqual([
    "checkout.session.completed", "customer.subscription.created", "invoice.paid",
  ]);
  return { run, events };
}

it("loses the first paid reply and replays that invoice 20 times around delayed events", async () => {
  const { run, events } = await checkout();
  const retries = Array.from({ length: 10 }, (): Step => ({ event: 2, delivery: "deliver" }));
  const trace = await replay(events, [
    { event: 0, delivery: "drop-request" },
    { event: 2, delivery: "lose-reply" },
    ...retries,
    { event: 1, delivery: "deliver" },
    { event: 0, delivery: "deliver" },
    ...retries,
  ], event => run.send([event]));
  expect(trace.unacknowledged).toEqual([]);
  expectOnce(await run.outcome(), SCENARIOS[0], "solo", "in order");
  expect(store.welcomeResults).toEqual(["sent"]);
});

it("withholding the paid invoice leaves the fake charge without a studio or receipt", async () => {
  const { run, events } = await checkout();
  const trace = await replay(events, [
    { event: 0, delivery: "deliver" },
    { event: 1, delivery: "deliver" },
    { event: 2, delivery: "drop-request" },
  ], event => run.send([event]));
  expect(trace.unacknowledged).toEqual([2]);
  expect(run.stripe.charges).toHaveLength(1);
  expect(store.studios.size).toBe(0);
  expect(run.mailbox.delivered).toHaveLength(0);
  await replay(events, [{ event: 2, delivery: "deliver" }], event => run.send([event]));
  expectOnce(await run.outcome(), SCENARIOS[0], "solo", "in order");
  expect(store.welcomeResults).toEqual(["sent"]);
});

// Two presses, a payment and Stripe's events at the same moment, in every possible order, on the real database commands.
// Whatever the order, the buyer ends with one subscription, one charge and one open studio.
// HONE_ALL_ORDERS=1 plays every order. Without it each case plays its first ones and stays short.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminQuery, closePool } from "./helpers/harness";
import { databaseSavesPolicyOf } from "./helpers/launch-day-policy";
import { databaseStore, leaveNoFrontDeskListing, putOffOtherEmails } from "./helpers/rehearsal-store";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { loadShippedCode, Rehearsal } from "../lib/subscriptions/rehearsal/rehearsal";
import { everyOrder, inTurns, step, stopWatching, watchSteps } from "../lib/subscriptions/rehearsal/turns";

const ALL = process.env.HONE_ALL_ORDERS === "1";
const atStripe = (page: string) => page.startsWith("https://checkout.stripe.com/");
type Act = (rehearsal: Rehearsal, opened: string) => Promise<string>;

const press: Act = (r) => r.pressOnce();
const pressOther: Act = (r) => r.pressOnce("studio");
const restart: Act = (r) => r.pressRestart();
const pays: Act = async (r, opened) => {
  await step("the buyer pays the page they have");
  await r.payAndTell(opened);
  return "paid";
};

const nothing = async () => "";
const onePage = async (r: Rehearsal) => r.pressOnce();
const refusedAndCanceled = async (r: Rehearsal) => {
  await r.payWhilePriceSettingIsWrong();
  r.correctPriceSetting();
  await r.cancelInStripe();
  return "";
};
const paidAndCanceled = async (r: Rehearsal) => {
  await r.payAndTell(await r.pressOnce());
  await r.endsAtOnce();
  return "";
};

const CASES: { name: string; before: (r: Rehearsal) => Promise<string>; acts: Record<string, Act>; again: Act; old: number }[] = [
  { name: "two first presses", before: nothing, acts: { a: press, b: press }, again: press, old: 0 },
  { name: "two presses after a refunded and canceled first payment", before: refusedAndCanceled, acts: { a: press, b: press }, again: press, old: 1 },
  { name: "a press while the open page is paid", before: onePage, acts: { a: press, pay: pays }, again: press, old: 0 },
  { name: "a press for the other plan while the open page is paid", before: onePage, acts: { a: pressOther, pay: pays }, again: press, old: 0 },
  { name: "presses for both plans with a page open", before: onePage, acts: { a: press, b: pressOther }, again: press, old: 0 },
  { name: "two presses to start again after the end", before: paidAndCanceled, acts: { a: restart, b: restart }, again: restart, old: 1 },
];

/** Plays one order, then lets the buyer pay everything that Stripe still takes, and press until they have paid. */
async function play(one: (typeof CASES)[number], choose: (ready: string[]) => string, answer?: (step: string) => unknown): Promise<string[]> {
  const r = new Rehearsal(databaseStore, "solo", "in order");
  if (one.before !== refusedAndCanceled) await r.meet();
  const opened = await one.before(r);
  watchSteps(r.stripe, answer);
  const { answers, steps } = await inTurns(Object.fromEntries(Object.entries(one.acts).map(([name, act]) => [name, () => act(r, opened)])), choose);
  const order = steps.join(" | ") + " => " + JSON.stringify(answers);
  const open = () => [...r.stripe.sessions.values()].filter((s) => s.status === "open");
  const running = () => [...r.stripe.subscriptions.values()].filter((s) => s.status !== "canceled");
  expect(open().length + running().length, "open pages and running subscriptions, " + order).toBeLessThanOrEqual(1);
  for (let again = 0; running().length === 0; again++) {
    expect(again, "the buyer gets to pay, " + order).toBeLessThan(4);
    const pages = open().map((s) => s.url);
    const page = pages[0] ?? await one.again(r, opened);
    if (atStripe(page)) await r.payAndTell(page);
  }
  for (const page of open()) await r.payAndTell(page.url);
  await r.send(r.history);
  const after = await r.outcome();
  expect({ running: running().length, charges: after.charges.length, studios: after.ending.studios.length, status: after.ending.status, works: after.ending.newBookings }, order)
    .toEqual({ running: 1, charges: one.old + 1, studios: 1, status: "active", works: true });
  return steps;
}

describe("every order of two requests for one purchase", () => {
  afterAll(closePool);
  databaseSavesPolicyOf();
  beforeAll(async () => {
    await putOffOtherEmails();
    await loadShippedCode();
  }, 60_000);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", E2E_SUPABASE_URL);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", E2E_SERVICE_ROLE_KEY);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(async () => {
    stopWatching();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await leaveNoFrontDeskListing();
  });

  it.each(CASES)("$name: one subscription, one charge, one studio", async (one) => {
    const seen = new Set<string>();
    const played = await everyOrder(async (choose) => {
      const steps = await play(one, choose);
      if (seen.size === 0) process.stdout.write("FIRST ORDER " + one.name + ": " + steps.join(" | ") + "\n");
      seen.add(steps.join());
      return steps;
    }, ALL ? undefined : 12);
    expect(seen.size, "each order was a new one").toBe(played);
    process.stdout.write("ORDERS " + one.name + ": " + played + "\n");
    if (ALL) expect((await adminQuery("select user_id from public.hone_signup_attempts where state='open' group by 1 having count(*)>1")).rows).toEqual([]);
  }, ALL ? 5_400_000 : 60_000);

  it("notices a second Checkout when the database hands the permission out twice", async () => {
    let handed = 0;
    const broken = (step: string) => (step.includes("claim_hone_checkout_generation") ? ++handed : step.includes("bind_hone_checkout") ? true : undefined);
    await expect(everyOrder((choose) => play(CASES[0], choose, broken))).rejects.toThrow(/open pages and running subscriptions/);
  }, 60_000);
});

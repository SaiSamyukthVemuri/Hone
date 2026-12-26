#!/usr/bin/env node
// Constraint: Stripe's test mode only, one marked test customer on a test clock; dry run unless --apply.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openStripeTestClient } from "./lib/stripe-test-client.mjs";

export const STRIPE_API_VERSION = "2026-04-22.dahlia";
const HOUR = 3600;
const DAY = 24 * HOUR;
export const STEPS = {
  show: "changes nothing: the plan, the next renewal, the test clock and the open invoice",
  "renewal-notice": "moves the clock to just after 7 days before the renewal, so Stripe announces it",
  renew: "moves the clock past the renewal with the card it has",
  "fail-renewal": "puts in a card that Stripe declines, then moves the clock past the renewal",
  recover: "puts in a good card and pays the open invoice",
  end: "after a cancellation in Hone: moves the clock past the last paid day, so the subscription ends",
};
const USAGE = [
  "usage: test-subscription.mjs <step> --subscription sub_... [--apply]",
  ...Object.entries(STEPS).map(([name, what]) => `  ${name}: ${what}`),
  "Without --apply nothing changes. env: HONE_BILLING_STRIPE_SECRET_KEY, a Stripe test key.",
  "exit: 0 dry run or done; 1 Stripe did not finish; 2 bad input or refused, nothing changed",
].join("\n");

export function parseArgs(argv) {
  const [step, ...rest] = argv;
  if (!Object.hasOwn(STEPS, step ?? "")) throw new Error("the first word must be one of: " + Object.keys(STEPS).join(", "));
  const opts = { step, subscription: null, apply: false };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--apply") opts.apply = true;
    else if (rest[i] === "--subscription" && rest[i + 1]) opts.subscription = rest[++i];
    else throw new Error("unexpected argument " + rest[i]);
  }
  if (!/^sub_\w+$/.test(opts.subscription ?? "")) throw new Error("--subscription must be a Stripe subscription id");
  return opts;
}

const id = (value) => (typeof value === "string" ? value : value?.id ?? null);

export async function readTestSubscription(stripe, subscription) {
  const sub = await stripe.subscriptions.retrieve(subscription, { expand: ["customer", "latest_invoice"] });
  const customer = sub.customer;
  if (sub.livemode !== false || customer?.livemode !== false) return { refused: "not Stripe's test mode" };
  if (customer.metadata?.hone_test_customer !== "1") return { refused: "the customer is not marked as a test customer" };
  if (!customer.test_clock) return { refused: "the customer has no test clock" };
  const clock = await stripe.testHelpers.testClocks.retrieve(id(customer.test_clock));
  const invoice = sub.latest_invoice;
  return {
    sub: sub.id, status: sub.status, ending: Boolean(sub.cancel_at_period_end || sub.cancel_at), customer: customer.id, clock: clock.id, clockStatus: clock.status, now: clock.frozen_time,
    renewsAt: sub.items.data[0].current_period_end, openInvoice: invoice?.status === "open" ? invoice.id : null,
  };
}

export function planStep(step, state) {
  if (state.refused) return state;
  if (step === "show") return { actions: [] };
  if (state.clockStatus !== "ready") return { refused: "the test clock is still moving" };
  if (step === "recover") {
    return state.openInvoice ? { actions: [["card", "pm_card_visa"], ["pay", state.openInvoice]] } : { refused: "no invoice is open" };
  }
  if (step === "end") return state.ending ? { actions: [["clock", state.renewsAt + 2 * HOUR]] } : { refused: "no cancellation is planned; cancel in Hone first" };
  if (state.status !== "active" || state.ending) return { refused: "the subscription does not renew" };
  if (step === "renewal-notice") {
    const to = state.renewsAt - 7 * DAY + HOUR;
    return to > state.now ? { actions: [["clock", to]] } : { refused: "the clock is already past that day" };
  }
  // Stripe leaves a renewal invoice open for about one hour before it charges the card.
  const past = ["clock", state.renewsAt + 2 * HOUR];
  return { actions: step === "fail-renewal" ? [["card", "pm_card_chargeCustomerFail"], past] : [past] };
}

export async function carryOut(stripe, state, actions, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  for (const [what, value] of actions) {
    if (what === "card") {
      const card = await stripe.paymentMethods.attach(value, { customer: state.customer });
      await stripe.customers.update(state.customer, { invoice_settings: { default_payment_method: card.id } });
      await stripe.subscriptions.update(state.sub, { default_payment_method: card.id });
    } else if (what === "pay") {
      const paid = await stripe.invoices.pay(value);
      if (paid.status !== "paid") return "the invoice is still open";
    } else {
      await stripe.testHelpers.testClocks.advance(state.clock, { frozen_time: value });
      let clock;
      for (let i = 0; i < 120; i++) {
        clock = await stripe.testHelpers.testClocks.retrieve(state.clock);
        if (clock.status !== "advancing") break;
        await sleep(3000);
      }
      if (clock.status !== "ready") return "the test clock is " + clock.status;
    }
  }
  return null;
}

const day = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";

export async function run(argv, env, say = console.log, open = openStripeTestClient) {
  let opts;
  let stripe;
  try {
    opts = parseArgs(argv);
    stripe = open(env.HONE_BILLING_STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION });
  } catch (error) {
    say(error.message + "\n" + USAGE);
    return 2;
  }
  const state = await readTestSubscription(stripe, opts.subscription);
  const plan = planStep(opts.step, state);
  if (plan.refused) {
    say("REFUSED: " + plan.refused);
    return 2;
  }
  say(`${state.sub}: ${state.status}${state.ending ? ", set to end" : ""}, renews ${day(state.renewsAt)}, clock ${day(state.now)}, open invoice ${state.openInvoice ?? "none"}`);
  for (const [what, value] of plan.actions) say((opts.apply ? "DOING " : "WOULD ") + what + " " + (what === "clock" ? day(value) : value));
  if (!opts.apply || !plan.actions.length) return 0;
  const problem = await carryOut(stripe, state, plan.actions);
  say(problem ? "NOT DONE: " + problem : "DONE. Stripe sends its events to Hone's webhook now.");
  return problem ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2), process.env).then((code) => { process.exitCode = code; }, (error) => {
    console.error("Stripe refused: " + (error?.code ?? error?.type ?? "unknown"));
    process.exitCode = 1;
  });
}

#!/usr/bin/env node
// Constraint: this changes no price, and without --owe it only reads.
import { pathToFileURL } from "node:url";

const STRIPE_API_VERSION = "2026-04-22.dahlia";
const USAGE = [
  "usage: price-change-notice.mjs --database <host of the Supabase address> --price price_... --new-amount <cents> --from YYYY-MM-DD [--owe --expect <number of owners> | --told]",
  "--price is the price these owners pay now. --from is the first day of the new price, at least 32 days from now.",
  "--told, on the day: which subscriptions were told in time and may be moved in Stripe. It only reads.",
  "env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, HONE_BILLING_STRIPE_SECRET_KEY",
  "exit: 0 done; 1 some were not written, run it again; 2 bad input, nothing written",
].join("\n");
const REASONS = {
  ending: "the subscription ends or has ended", discount: "it has a discount or an agreed price: write to the owner by hand",
  unusual: "it has more than one item, or no Hone purchase", other: "the owner was already told another price: decide by hand", not_renewing: "it ended in the meantime",
};
const DAY = 86_400_000;

export function parseArgs(argv, now = Date.now()) {
  const opts = { owe: false, told: false };
  const named = { "--database": "database", "--price": "price", "--new-amount": "amount", "--from": "from", "--expect": "expect" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--owe") opts.owe = true;
    else if (argv[i] === "--told") opts.told = true;
    else if (named[argv[i]] && argv[i + 1] !== undefined) opts[named[argv[i]]] = argv[++i];
    else throw new Error("unknown or incomplete argument " + argv[i]);
  }
  if (!opts.database) throw new Error("--database names the database, so that the wrong one is never used");
  if (!/^price_[A-Za-z0-9]+$/.test(opts.price ?? "")) throw new Error("--price must be a price_ id");
  if (!/^[1-9]\d{2,6}$/.test(opts.amount ?? "")) throw new Error("--new-amount is in cents, such as 5900");
  const from = /^\d{4}-\d{2}-\d{2}$/.test(opts.from ?? "") ? Date.parse(opts.from + "T00:00:00Z") : NaN;
  if (Number.isNaN(from) || new Date(from).toISOString().slice(0, 10) !== opts.from) throw new Error("--from must be a day, YYYY-MM-DD");
  if (opts.told && (opts.owe || opts.expect !== undefined)) throw new Error("--told only reads: leave out --owe and --expect");
  if (!opts.told && from < now + 31 * DAY || from > now + 366 * DAY) throw new Error("--from must be 32 to 365 days from now: the Terms promise 30 days");
  if (opts.owe !== (opts.expect !== undefined) || (opts.owe && !/^\d+$/.test(opts.expect))) throw new Error("--owe needs --expect with the number of the dry run, and only then");
  return { ...opts, amount: Number(opts.amount), expect: opts.owe ? Number(opts.expect) : null };
}

const ended = (sub) => sub.cancel_at || sub.cancel_at_period_end || !["active", "trialing", "past_due", "unpaid"].includes(sub.status);

export function whyNot(sub) {
  if (ended(sub)) return "ending";
  if (sub.items.data.length !== 1 || sub.items.has_more || sub.items.data[0].quantity !== 1 || !sub.metadata.hone_attempt_id) return "unusual";
  return sub.discounts?.length ? "discount" : null;
}

export async function run(opts, { price, subscriptions, owe, told, say }) {
  const old = await price(opts.price);
  if (old.currency !== "usd" || !(old.unit_amount > 0) || old.unit_amount === opts.amount) throw new Error("the new amount must differ from a price in USD");
  const get = [];
  const left = {};
  for await (const sub of subscriptions(opts.price)) {
    const reason = whyNot(sub);
    if (reason) left[reason] = (left[reason] ?? 0) + 1;
    else get.push(sub);
  }
  say(`From ${old.unit_amount} to ${opts.amount} cents a month, from the first renewal on or after ${opts.from}. ${old.livemode ? "LIVE money" : "Stripe test mode"}.`);
  if (opts.told) return whoWasTold(opts, old, get, left, { told, say });
  say(get.length + " owners get the email.");
  const leftOut = () => Object.entries(left).forEach(([reason, count]) => say(`${count} do not: ${REASONS[reason]}.`));
  if (!opts.owe) {
    leftOut();
    say("Nothing was written. To write them: the same line with --owe --expect " + get.length);
    return 0;
  }
  if (get.length !== opts.expect) {
    leftOut();
    say("The number is not " + opts.expect + " any more. Nothing was written.");
    return 2;
  }
  const done = { owed: 0, already: 0 };
  let failed = 0;
  for (const sub of get) {
    const answer = await owe({ p_attempt: sub.metadata.hone_attempt_id, p_subscription: sub.id, p_old_minor: old.unit_amount, p_new_minor: opts.amount, p_from: opts.from }).catch(() => null);
    if (answer === "owed" || answer === "already") done[answer]++;
    else if (REASONS[answer]) left[answer] = (left[answer] ?? 0) + 1;
    else failed++;
  }
  say(`${done.owed} written now, ${done.already} written before.`);
  leftOut();
  if (failed) say(failed + " could not be written. Run the same line again: nobody gets it twice.");
  say("The email job sends them within minutes. No price was changed. An email can stay unsent, such as for a studio Hone suspended: on the day, the same line with --told instead of --owe says who was told.");
  return failed ? 1 : 0;
}

// Security: only subscription ids are shown; the person who moves the price needs them.
async function whoWasTold(opts, old, renewing, left, { told, say }) {
  const sent = new Map((await told({ p_old_minor: old.unit_amount, p_new_minor: opts.amount, p_from: opts.from })).map((row) => [row.subscription_id, row.told_at]));
  const limit = Date.parse(opts.from + "T00:00:00Z") - 30 * DAY;
  const inTime = (sub) => Boolean(sent.get(sub.id)) && Date.parse(sent.get(sub.id)) <= limit;
  const [move, wait] = [renewing.filter(inTime), renewing.filter((sub) => !inTime(sub))];
  say(move.length + " were told 30 days before. Only these may be moved to the new price:");
  move.forEach((sub) => say("  " + sub.id));
  say(wait.length + " were not told in time. Leave them at the old price and write to them with a later day:");
  wait.forEach((sub) => say("  " + sub.id));
  Object.entries(left).forEach(([reason, count]) => say(`${count} are not in either list: ${REASONS[reason]}.`));
  return 0;
}

async function connect(env, database) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url || !env.SUPABASE_SERVICE_ROLE_KEY || !env.HONE_BILLING_STRIPE_SECRET_KEY) throw new Error("a setting is missing");
  if (new URL(url).host !== database) throw new Error("--database is not the host in NEXT_PUBLIC_SUPABASE_URL");
  const { createClient } = await import("@supabase/supabase-js");
  const { default: Stripe } = await import("stripe");
  const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const stripe = new Stripe(env.HONE_BILLING_STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION });
  return {
    price: (id) => stripe.prices.retrieve(id),
    subscriptions: (price) => stripe.subscriptions.list({ price, status: "all", limit: 100 }),
    owe: async (command) => {
      const { data, error } = await db.rpc("owe_hone_price_change", command);
      if (error) throw new Error("refused");
      return data;
    },
    told: async (change) => {
      const { data, error } = await db.rpc("hone_price_change_told", change);
      // Constraint: a list the server cut short would show a told owner as not told, never the other way round.
      if (error || !Array.isArray(data)) throw new Error("the list of sent emails could not be read");
      return data;
    },
    say: console.log,
  };
}

async function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    return await run(opts, await connect(process.env, opts.database));
  } catch (error) {
    // Security: an error of Stripe can hold ids, so only messages written here are shown.
    console.error((error?.type ? "Stripe refused the request" : error instanceof Error ? error.message : "failed") + "\n" + USAGE);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();

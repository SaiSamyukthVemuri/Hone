#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readReleasePayments, resolveHeldSignup, scheduledEnd } from "../../lib/subscriptions/held-purchase.mjs";

export { readReleasePayments, resolveHeldSignup, scheduledEnd };
export const STRIPE_API_VERSION = "2026-04-22.dahlia";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE = [
  "usage: resolve-held-signup.mjs --attempt <uuid> --action bind --studio <uuid> --actor <name> [--subscription sub_...]",
  "       resolve-held-signup.mjs --attempt <uuid> --action new_studio --actor <name> [--subscription sub_...]",
  "       resolve-held-signup.mjs --attempt <uuid> --action release --actor <name>",
  "       resolve-held-signup.mjs --attempt <uuid> --reconcile-only [--subscription sub_...]",
  "env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, HONE_BILLING_STRIPE_SECRET_KEY (sk_test_ for test mode, sk_live_ for live mode)",
  "exit: 0 resolved and replayed or released; 1 refused or replay not recorded (rerun --reconcile-only); 2 bad input or foreign subscription, nothing written",
].join("\n");

export function parseArgs(argv) {
  const opts = { attempt: null, action: null, studio: null, actor: null, subscription: undefined, reconcileOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--reconcile-only") { opts.reconcileOnly = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === "--attempt") opts.attempt = value;
    else if (flag === "--action") opts.action = value;
    else if (flag === "--studio") opts.studio = value;
    else if (flag === "--actor") opts.actor = value;
    else if (flag === "--subscription") opts.subscription = value;
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!UUID.test(opts.attempt ?? "")) throw new Error("--attempt must be the attempt uuid");
  if (opts.subscription !== undefined && !/^sub_\w+$/.test(opts.subscription)) throw new Error("--subscription must be a sub_ id");
  if (opts.action === "release" && opts.subscription !== undefined)
    throw new Error("--subscription is refused for release: it checks the attempt's only subscription at Stripe");
  if (opts.reconcileOnly) {
    if (opts.action || opts.studio || opts.actor) throw new Error("--reconcile-only takes only --attempt and --subscription");
    return opts;
  }
  if (!["bind", "new_studio", "release"].includes(opts.action)) throw new Error("--action must be bind, new_studio or release");
  if ((opts.action === "bind") !== (opts.studio !== null) || (opts.studio !== null && !UUID.test(opts.studio)))
    throw new Error("--studio (a uuid) is required for bind and refused otherwise");
  if (!opts.actor || opts.actor.trim().length === 0 || opts.actor.length > 200) throw new Error("--actor is required");
  return opts;
}

export function billingLivemodeFromKey(key) {
  if (typeof key === "string" && key.startsWith("sk_test_")) return false;
  if (typeof key === "string" && key.startsWith("sk_live_")) return true;
  throw new Error("HONE_BILLING_STRIPE_SECRET_KEY must be a Stripe secret key (sk_test_ or sk_live_).");
}

function normalise(s) {
  return {
    id: s.id, status: s.status, customer: typeof s.customer === "string" ? s.customer : s.customer?.id ?? "",
    livemode: s.livemode, cancel_at: s.cancel_at ?? null, cancel_at_period_end: s.cancel_at_period_end,
    metadata: { ...(s.metadata ?? {}) },
    items: (s.items?.data ?? []).map((item) => ({ current_period_end: item.current_period_end ?? null })),
  };
}

async function liveDeps(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const stripeKey = env.HONE_BILLING_STRIPE_SECRET_KEY ?? "";
  if (!url || !serviceKey) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  const live = billingLivemodeFromKey(stripeKey);
  const { createClient } = await import("@supabase/supabase-js");
  const { default: Stripe } = await import("stripe");
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const stripe = new Stripe(stripeKey, { apiVersion: STRIPE_API_VERSION });
  const rpc = async (name, args) => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error(`${name} failed: ${error.message}`);
    return data;
  };
  return {
    live,
    resolve: (args) => rpc("resolve_held_hone_signup", args),
    readReleasePayments: (binding) => readReleasePayments(stripe, binding),
    recordCancellation: async (args) => (await rpc("record_hone_subscription_canceled", args)) === true,
    recordSchedule: async (args) => (await rpc("record_hone_cancel_schedule", args)) === true,
    retrieveSubscription: async (id) => normalise(await stripe.subscriptions.retrieve(id)),
    findSubscription: async (attempt) => {
      const res = await stripe.subscriptions.search({ query: `metadata['hone_attempt_id']:'${attempt}'`, limit: 2 });
      return res.data.map(normalise);
    },
    now: () => new Date().toISOString(),
  };
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    console.error(USAGE);
    return 2;
  }
  const result = await resolveHeldSignup(opts, await liveDeps(process.env));
  console.log(JSON.stringify({ attempt_id: opts.attempt, ...result }));
  return result.exitCode;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(await main(process.argv.slice(2)));

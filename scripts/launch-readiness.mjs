#!/usr/bin/env node
// Security: reads only (GET requests), and prints setting names and verdicts, never a value.
import { readdirSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { HONE_SETTINGS, olderIdMissing, readiness as newStudioTexting, REPLACED, sameAccount } from "./sms-hone-account-readiness.mjs";

export const EVENTS = [
  "checkout.session.completed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted", "customer.updated",
  "invoice.paid", "invoice.payment_failed", "invoice.finalization_failed", "invoice.upcoming",
  "refund.created", "refund.updated", "refund.failed", "charge.dispute.funds_withdrawn", "charge.dispute.funds_reinstated",
];
export const STRIPE_VERSION = "2026-04-22.dahlia";
export const TAX_CODE = "txcd_10103001";
export const PRICES = { HONE_STRIPE_PRICE_SOLO: 4900, HONE_STRIPE_PRICE_STUDIO: 9900 };
const READ_RIGHTS = ["checkout/sessions", "subscriptions", "invoices", "customers", "tax_rates", "payment_intents", "refunds"];
const ADMIN_READ_RIGHTS = ["coupons", "disputes"];
const COMMANDS = {
  "0597": "accept_studio_platform_fee", "0599": "accept_studio_offer", "0601": "claim_hone_studio_plan", "0602": "owe_hone_tax_notice", "0604": "owe_hone_tax_start",
  "0605": "hone_admin_subscriptions", "0606": "answer_support_request", "0607": "queue_terms_notices", "0652": "claim_hone_purchase_notice",
  "0630": "record_hone_money", "0633": "hone_accepted_offer", "0650": "studio_sms_sender_account", "0656": "owe_hone_price_change", "0660": "reserve_studio_texts", "0661": "claim_studio_texting_email", "0662": "choose_studio_texts", "0663": "set_shared_texting_open", "0666": "open_studio_platform_fee", "0669": "queue_platform_fee_notice",
};
// Constraint: only the files of this checkout; the test site's code needs some that production's does not.
const FILES = readdirSync(new URL("../supabase/migrations/", import.meta.url)).map((file) => file.slice(0, 4));
export const APPLIED_BY = Object.fromEntries(Object.entries(COMMANDS).filter(([file]) => FILES.includes(file)));
// Constraint: 0654, 0658 and 0668 change only the inside of commands, so nothing outside the database can tell them apart.
const INSIDE = ["0654", "0658", "0668"].filter((file) => FILES.includes(file));
const UNSEEN = INSIDE.length ? `. ${INSIDE.join(" and ")} cannot be seen from outside: look in docs/production/migration-ledger.md` : "";
// Security: nothing is asked before the command line names the site; the database needs its own name too.
export const TARGETS = { production: { origin: "https://hone.care", mode: "live" }, kappa: { origin: "https://hone-staging-kappa.vercel.app", mode: "test" } };
const USAGE = "usage: launch-readiness.mjs --target production|kappa [--database <host of the Supabase address>] [--ask]";
const SECRETS = ["HONE_BILLING_STRIPE_SECRET_KEY", "HONE_BILLING_WEBHOOK_SECRET", "SUPABASE_SERVICE_ROLE_KEY", "TWILIO_AUTH_TOKEN", "TWILIO_HONE_AUTH_TOKEN"];

const pass = (why) => ({ verdict: "PASS", why });
const fail = (why) => ({ verdict: "FAIL", why });
const none = (why) => ({ verdict: "NOT CONFIGURED", why });
const list = (names) => names.join(", ");
const missing = (env, names) => names.filter((name) => !env[name]);

const dates = () => readFileSync(new URL("../lib/legal/policy-dates.ts", import.meta.url), "utf8");
export const policyVersion = () => /POLICY_PUBLISHED_ON: string = "([^"]+)"/.exec(dates())[1];
export const privacyVersion = () => /PRIVACY_PUBLISHED_ON: string = "([^"]+)"/.exec(dates())[1];
export const PRIVACY_HEADER = "x-hone-privacy-version";

const hostOf = (address) => {
  try { return new URL(address).host; } catch { return null; }
};

export function chosen(argv, env) {
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] ?? "" : null);
  const known = argv.every((arg, i) => ["--target", "--database", "--ask"].includes(arg) || ["--target", "--database"].includes(argv[i - 1]));
  const target = Object.hasOwn(TARGETS, value("--target") ?? "") ? TARGETS[value("--target")] : null;
  if (!known || !target) return { stop: "Name the site. Nothing was asked.\n" + USAGE };
  if (appOrigin(env) !== target.origin) return { stop: "NEXT_PUBLIC_APP_ORIGIN is not " + target.origin + ". Nothing was asked." };
  if (env[KEY] && keyMode(env) !== target.mode) return { stop: `${KEY} is not a ${target.mode} key. Nothing was asked.` };
  const database = value("--database");
  if (database !== null && database !== hostOf(env.NEXT_PUBLIC_SUPABASE_URL)) return { stop: "--database is not the host in NEXT_PUBLIC_SUPABASE_URL. Nothing was asked." };
  return { database: database !== null };
}

function tools(env, fetchImpl) {
  const get = async (url, headers) => {
    const res = await fetchImpl(url, { method: "GET", headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
    return { status: res.status, text: await res.text() };
  };
  const json = ({ status, text }) => {
    try { return { status, body: JSON.parse(text) }; } catch { return { status, body: null }; }
  };
  const basic = (sid, token) => "Basic " + Buffer.from(sid + ":" + token).toString("base64");
  const supabase = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  return {
    page: get,
    stripe: async (path) => json(await get("https://api.stripe.com/v1/" + path, { authorization: "Bearer " + env.HONE_BILLING_STRIPE_SECRET_KEY, "stripe-version": STRIPE_VERSION })),
    twilio: async (sid, token) => json(await get(`https://api.twilio.com/2010-04-01/Accounts/${sid}.json`, { authorization: basic(sid, token) })),
    auth: async () => json(await get(supabase + "/auth/v1/settings", { apikey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY })),
    commands: async () => json(await get(supabase + "/rest/v1/", { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY })),
    policy: async (name, headers = {}) => json(await get(`${supabase}/rest/v1/rpc/${name}`, { ...headers, apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY })),
  };
}

const KEY = "HONE_BILLING_STRIPE_SECRET_KEY";
const keyMode = (env) => /^(?:sk|rk)_(test|live)_/.exec(env[KEY] ?? "")?.[1] ?? null;
const refused = (status) => status === 401 || status === 403;

async function fromStripe(env, call, path, judge) {
  if (!env[KEY]) return none(KEY + " is not set");
  if (!keyMode(env)) return fail(KEY + " is not a Stripe server key");
  const { status, body } = await call.stripe(path);
  if (status === 401) return fail("Stripe refuses the key");
  if (refused(status)) return none("the key may not read this. Add the right from docs/billing/STRIPE-KEY-PERMISSIONS.md, or look in Stripe");
  if (status !== 200 || !body) return fail("Stripe answered " + status);
  return judge(body);
}

async function account(env, call) {
  if (!env.HONE_BILLING_ACCOUNT_ID) return none("HONE_BILLING_ACCOUNT_ID is not set");
  return fromStripe(env, call, "account", (a) =>
    a.id !== env.HONE_BILLING_ACCOUNT_ID ? fail("the key belongs to another account than HONE_BILLING_ACCOUNT_ID")
      : a.country !== "US" || !a.charges_enabled || !a.payouts_enabled ? fail("the account is not a US account that can take payments and pay out")
        : pass("the key's account is HONE_BILLING_ACCOUNT_ID, US, can take payments"));
}

async function keyRights(env, call) {
  if (!env[KEY]) return none(KEY + " is not set");
  if (!keyMode(env)) return fail(KEY + " is not a Stripe server key");
  if (env[KEY] === env.STRIPE_SECRET_KEY) return fail("client payments use the same key; Hone's subscriptions need their own");
  if (env[KEY].startsWith("sk_")) return pass("a full key: it has every right, a restricted key is safer");
  const no = [];
  for (const path of [...READ_RIGHTS, ...(APPLIED_BY["0630"] ? ADMIN_READ_RIGHTS : [])]) {
    const { status } = await call.stripe(path + "?limit=1");
    if (status === 401) return fail("Stripe refuses the key");
    if (status !== 200) no.push(path);
  }
  return no.length ? fail("the restricted key may not read: " + list(no)) : pass("the restricted key reads what Hone reads. Its write rights cannot be proven by reading");
}

const readPrice = (env, call, name, judge) =>
  !env[name] ? none(name + " is not set")
    : fromStripe(env, call, `prices/${encodeURIComponent(env[name])}?expand[]=product&expand[]=currency_options`, judge);

async function bothPrices(env, call, judge) {
  for (const [name, cents] of Object.entries(PRICES)) {
    const found = await readPrice(env, call, name, (p) => judge(p, name, cents));
    if (found.verdict !== "PASS") return { ...found, why: found.why.startsWith("HONE_") ? found.why : name + ": " + found.why };
  }
  return null;
}

function earlierPrices(env) {
  const wrong = (env.HONE_STRIPE_EARLIER_PRICES ?? "").split(",").filter((entry) => entry.trim() && !/^price_[A-Za-z0-9]+:(solo|studio):[1-9]\d{2,6}$/.test(entry.trim()));
  return wrong.length ? fail("HONE_STRIPE_EARLIER_PRICES has " + wrong.length + " wrong entries, so renewals at those prices are refused. Each is price_id:solo or studio:cents") : null;
}

async function prices(env, call) {
  return (await bothPrices(env, call, (p, name, cents) =>
    p.active && p.product?.active && p.type === "recurring" && p.recurring?.interval === "month" && p.recurring.interval_count === 1 && p.currency === "usd" && p.unit_amount === cents &&
    p.livemode === (keyMode(env) === "live") && Object.keys(p.currency_options ?? {}).every((c) => c === "usd")
      ? pass("") : fail(`it is not an active price of $${cents / 100} USD each month in this mode`))) ?? earlierPrices(env) ?? pass("Solo $49 and Studio $99 USD each month");
}

const onTop = (behavior) => behavior === "exclusive" || behavior === "inferred_by_currency";

async function taxOnPrices(env, call) {
  const settings = await fromStripe(env, call, "tax/settings", (t) => ({ verdict: "PASS", behavior: t.defaults?.tax_behavior }));
  if (settings.verdict !== "PASS") return settings;
  return (await bothPrices(env, call, (p) =>
    p.product?.tax_code !== TAX_CODE ? fail("its product does not have the tax code " + TAX_CODE)
      : p.tax_behavior === "exclusive" || (p.tax_behavior === "unspecified" && onTop(settings.behavior)) ? pass("") : fail("tax would be inside the price and not on top"))) ??
    pass("tax is added on top of both prices");
}

async function taxSettings(env, call) {
  const settings = await fromStripe(env, call, "tax/settings", (t) =>
    t.status !== "active" ? fail("Stripe Tax is not active") : !t.head_office?.address ? fail("Stripe Tax has no head office")
      : !onTop(t.defaults?.tax_behavior) || t.defaults?.tax_code !== TAX_CODE ? fail("the default tax behaviour or tax code changed") : pass(""));
  if (settings.verdict !== "PASS") return settings;
  return fromStripe(env, call, "tax/registrations?status=active&limit=100", ({ data }) =>
    pass(`Stripe Tax is active. ${data.length} active registration(s)${data.length ? "" : ", so Stripe adds no tax anywhere"}`));
}

function appOrigin(env) {
  try {
    const url = new URL(env.NEXT_PUBLIC_APP_ORIGIN ?? "");
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

async function webhook(env, call) {
  if (!env.HONE_BILLING_WEBHOOK_SECRET) return none("HONE_BILLING_WEBHOOK_SECRET is not set");
  if (!/^whsec_\S+$/.test(env.HONE_BILLING_WEBHOOK_SECRET)) return fail("HONE_BILLING_WEBHOOK_SECRET has the wrong form");
  const origin = appOrigin(env);
  if (!origin) return none("NEXT_PUBLIC_APP_ORIGIN is not an https address");
  return fromStripe(env, call, "webhook_endpoints?limit=100", ({ data }) => {
    const ours = data.filter((w) => w.url === origin + "/api/billing/webhook");
    if (!ours.length) return none("Stripe has no webhook to this site's /api/billing/webhook");
    if (ours.length > 1) return fail(ours.length + " webhooks go to the same address");
    const [w] = ours;
    const absent = EVENTS.filter((e) => !w.enabled_events.includes(e));
    if (w.status !== "enabled") return fail("the webhook is disabled");
    if (w.api_version !== STRIPE_VERSION) return fail("the webhook does not use API version " + STRIPE_VERSION);
    if (absent.length || w.enabled_events.length !== EVENTS.length) return fail(absent.length ? "events missing: " + list(absent) : "it sends more than these " + EVENTS.length + " events");
    return pass("one webhook, enabled, " + EVENTS.length + " events. That the signing secret is this webhook's shows only at the first event");
  });
}

async function portal(env, call) {
  const id = env.HONE_BILLING_PORTAL_CONFIGURATION;
  if (!id) return none("HONE_BILLING_PORTAL_CONFIGURATION is not set");
  return fromStripe(env, call, "billing_portal/configurations/" + encodeURIComponent(id), (c) => {
    const f = c.features;
    const wrong = [
      [c.active, "it is not active"], [f.payment_method_update.enabled, "card update is off"], [f.invoice_history.enabled, "invoices are off"],
      [f.customer_update.enabled && ["address", "tax_id"].every((x) => f.customer_update.allowed_updates.includes(x)), "address or tax ID update is off"],
      [!f.subscription_cancel.enabled, "cancelling in Stripe is on, Hone does it"], [!f.subscription_update.enabled, "plan change in Stripe is on, Hone does it"],
    ].filter(([ok]) => !ok).map(([, why]) => why);
    return wrong.length ? fail(list(wrong)) : pass("card, invoices, address and tax ID on; cancel and plan change off");
  });
}

const DATABASE = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"];
const UNNAMED = "the database was not asked. Name its host with --database";

async function agreement(env, call, version, privacy) {
  const draft = [version, privacy].some((day) => day.startsWith("draft-"));
  if (draft && keyMode(env) === "live") return none("the Terms in this code are a draft. Set the publish day with scripts/set-policy-publish-day.mjs");
  const absent = missing(env, DATABASE);
  if (absent.length) return none(list(absent) + " not set");
  if (!call.database) return none(UNNAMED);
  // Constraint: without the header, the older application still saves the day of the Terms.
  for (const [name, headers, day, file] of [
    ["current_terms_version", {}, version, "0596"], ["current_privacy_version", {}, version, "0596"],
    ["current_privacy_version", { [PRIVACY_HEADER]: privacy }, privacy, "0664"],
  ]) {
    const { status, body } = await call.policy(name, headers);
    if (status !== 200) return fail("the database did not give its version, answer " + status);
    if (body !== day) return fail("the database saves another version than this code, see migration " + file);
  }
  const origin = appOrigin(env);
  if (!origin) return none("NEXT_PUBLIC_APP_ORIGIN is not an https address");
  for (const path of ["/terms", "/privacy"]) {
    const page = await call.page(origin + path, {});
    if (page.status !== 200) return fail(`${path} answered ${page.status}`);
    if (/Draft, not published/.test(page.text) !== draft) return fail(path + " on the site is not the version of this code");
  }
  return pass(draft ? "the same draft in code, database and pages; a draft is for the test site only" : "the same published version in code, database and pages");
}

async function applied(env, call) {
  const absent = missing(env, DATABASE);
  if (absent.length) return { wrong: none(list(absent) + " not set") };
  if (!call.database) return { wrong: none(UNNAMED) };
  const { status, body } = await call.commands();
  if (status !== 200 || !body?.paths) return { wrong: fail("the database did not list its commands, answer " + status) };
  return { has: (command) => Object.hasOwn(body.paths, "/rpc/" + command) };
}

async function database(env, call) {
  const { wrong, has } = await applied(env, call);
  if (wrong) return wrong;
  const not = Object.keys(APPLIED_BY).filter((file) => !has(APPLIED_BY[file]));
  return not.length ? fail("not applied: " + list(not)) : pass("the files that sales, texting and fees need are applied: " + list(Object.keys(APPLIED_BY)) + UNSEEN);
}

async function authentication(env, call) {
  const absent = missing(env, ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"]);
  if (absent.length) return none(list(absent) + " not set");
  if (!call.database) return none(UNNAMED);
  const { status, body } = await call.auth();
  if (status !== 200 || !body) return fail("Supabase sign-in answered " + status);
  if (body.disable_signup) return fail("Supabase allows no new accounts, so a buyer gets no code");
  if (!body.external?.email) return fail("sign-in by email is off");
  if (body.mailer_autoconfirm) return fail("Supabase confirms addresses without a code");
  return pass("email sign-in on, new accounts allowed, addresses are confirmed. The hook, the email text and the limits show only in Supabase");
}

async function twilioAccount(call, sid, token) {
  const { status, body } = await call.twilio(sid, token);
  return status === 200 && body?.status === "active" ? null : fail(status === 200 ? "the Twilio account is not active" : "Twilio refuses the account, answer " + status);
}

async function olderTexting(env, call) {
  const absent = missing(env, ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"]);
  if (absent.length) return none(list(absent) + " not set");
  if (olderIdMissing(env)) return fail("TWILIO_ACCOUNT_SID has the wrong form");
  if (!env.TWILIO_FROM_NUMBER && !env.TWILIO_MESSAGING_SERVICE_SID) return none("no sender: TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID");
  return (await twilioAccount(call, env.TWILIO_ACCOUNT_SID.trim(), env.TWILIO_AUTH_TOKEN)) ?? pass("the account is active and has a sender");
}

async function newTexting(env, call) {
  const old = Object.keys(REPLACED).filter((name) => env[name]);
  if (old.length) return fail("old names open nothing, remove them: " + list(old));
  const absent = missing(env, HONE_SETTINGS.map(({ name }) => name));
  if (absent.length) return none(list(absent) + " not set");
  if (sameAccount(env)) return fail("Hone's commercial account is the older account");
  if (!newStudioTexting(env).ok) return fail("a TWILIO_HONE_ setting has the wrong form, or TWILIO_ACCOUNT_SID is missing");
  return (await twilioAccount(call, env.TWILIO_HONE_ACCOUNT_SID, env.TWILIO_HONE_AUTH_TOKEN)) ?? pass("its own account, active, all four settings present");
}

async function applicationFees(env, call) {
  const value = env.HONE_PLATFORM_FEE;
  if (value && value !== "on" && value !== "off") return fail("HONE_PLATFORM_FEE is neither on nor off, so no fee is taken");
  const { wrong, has } = await applied(env, call);
  if (wrong) return wrong;
  if (!has(APPLIED_BY["0597"])) return value === "on" ? fail("the switch is on and 0597 is not applied") : none("0597 is not applied");
  if (value === "on" && APPLIED_BY["0666"] && !has(APPLIED_BY["0666"])) return fail("the switch is on and 0666 is not applied, so no owner can accept the fee");
  return pass("0597 is applied. New fees are " + (value === "on" ? "ON" : "off"));
}

async function signupProtection(env) {
  const key = env.HONE_TURNSTILE_SITE_KEY;
  if (!key) return none("HONE_TURNSTILE_SITE_KEY is not set, so public sign-up stays closed with a live key");
  if (!/^\dx[A-Za-z0-9_-]{20,60}$/.test(key)) return fail("HONE_TURNSTILE_SITE_KEY has the wrong form");
  if (/^\dx0{16,}/.test(key)) return keyMode(env) === "live" ? fail("HONE_TURNSTILE_SITE_KEY is Cloudflare's test key, which lets everybody pass") : pass("Cloudflare's test key, for a test site only");
  const absent = missing(env, ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]);
  if (absent.length) return none(list(absent) + " not set, so attempts are not counted");
  return pass("bot check and attempt limits are set. That Supabase also demands the check shows only in Supabase, Attack Protection");
}

export const CHECKS = [
  ["Stripe account", account], ["Billing key permissions", keyRights], ["Prices", prices], ["Tax on the prices", taxOnPrices], ["Tax settings", taxSettings],
  ["Webhook", webhook], ["Customer portal", portal], ["Published agreement", agreement], ["Database", database], ["Sign-in", authentication],
  ["Texting, older account", olderTexting], ["Texting, new studios", newTexting], ["Application fees", applicationFees], ["Public sign-up protection", signupProtection],
];

export function switches(env) {
  const exact = (name, on = "true") => [name, env[name] === on ? "ON" : "off"];
  const buyers = (env.HONE_BILLING_ACCEPTANCE_EMAILS ?? "").split(",").filter((x) => x.trim()).length;
  return [
    exact("HONE_BILLING_RUNTIME_ENABLED"), ["HONE_BILLING_ACCEPTANCE_EMAILS", buyers ? "ON, " + buyers + " invited" : "off"], exact("HONE_SELF_SERVE_CHECKOUT_ENABLED"),
    exact("TWILIO_HONE_REGISTRATION_ENABLED"), exact("TWILIO_HONE_SENDING_ENABLED"), exact("HONE_PLATFORM_FEE", "on"),
  ];
}

export async function check(env, { fetchImpl = fetch, version = policyVersion(), privacy = privacyVersion(), database = false } = {}) {
  const call = { ...tools(env, fetchImpl), database };
  const results = [];
  for (const [name, run] of CHECKS) {
    let result;
    try {
      result = await run(env, call, version, privacy);
    } catch {
      result = fail("no answer. Nothing was changed, try again");
    }
    results.push({ name, ...result });
  }
  return results;
}

export function report(env, results) {
  const mode = { live: "LIVE money", test: "Stripe test mode" }[keyMode(env)] ?? "no billing key";
  return [
    "Launch readiness: " + mode + ". Reads only, changes nothing.",
    ...results.map(({ verdict, name, why }) => `${verdict.padEnd(14)}  ${name}: ${why}`),
    "", "Switches. A key alone opens nothing; each of these is separate:",
    ...switches(env).map(([name, state]) => `  ${state.padEnd(4)}  ${name}`),
  ].join("\n");
}

async function ask(env) {
  const names = SECRETS.filter((name) => !env[name]);
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const answers = {};
  let quiet = false;
  const write = input._writeToOutput?.bind(input);
  input._writeToOutput = (text) => { if (!quiet) write(text); };
  for (const name of names) {
    answers[name] = await new Promise((done) => {
      input.question(name + " (stays hidden, Enter to leave it out): ", (value) => { quiet = false; process.stdout.write("\n"); done(value.trim()); });
      quiet = true;
    });
  }
  input.close();
  return { ...env, ...Object.fromEntries(Object.entries(answers).filter(([, value]) => value)) };
}

export async function main(argv, given, { say = console.log, fetchImpl = fetch, version, privacy, askFor = ask } = {}) {
  const early = chosen(argv, given);
  const env = !early.stop && argv.includes("--ask") ? await askFor(given) : given;
  const choice = chosen(argv, env);
  if (choice.stop) {
    say(choice.stop);
    return 2;
  }
  const results = await check(env, { fetchImpl, version, privacy, database: choice.database });
  say(report(env, results));
  return results.some((r) => r.verdict === "FAIL") ? 1 : results.some((r) => r.verdict === "NOT CONFIGURED") ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2), process.env);

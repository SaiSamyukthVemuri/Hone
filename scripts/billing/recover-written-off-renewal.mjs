#!/usr/bin/env node
// Constraint: operator-only; dry run unless --apply; the audit alert is stored before any write.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { billingLivemodeFromKey } from "./resolve-held-signup.mjs";

export const STRIPE_API_VERSION = "2026-04-22.dahlia";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USAGE = [
  "usage: recover-written-off-renewal.mjs --attempt <uuid> --invoice in_... --operator <name> --reason <text> [--apply]",
  "Stripe must show the invoice void (with a paid renewal created after it) or paid in full. Without --apply nothing is written.",
  "env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, HONE_BILLING_STRIPE_SECRET_KEY (a Stripe test or live key, secret or restricted; the key decides the mode)",
  "exit: 0 dry run or recovered; 1 refused or not recorded; 2 bad input or an invoice of another attempt, nothing written",
].join("\n");

export function parseArgs(argv) {
  const opts = { attempt: null, invoice: null, operator: null, reason: null, apply: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--apply") {
      opts.apply = true;
      continue;
    }
    const key = { "--attempt": "attempt", "--invoice": "invoice", "--operator": "operator", "--reason": "reason" }[flag];
    const value = argv[i + 1];
    if (!key || value === undefined || value.startsWith("--")) throw new Error(`unexpected argument ${flag}`);
    opts[key] = value;
    i++;
  }
  if (!UUID.test(opts.attempt ?? "")) throw new Error("--attempt must be a uuid");
  if (!/^in_\w+$/.test(opts.invoice ?? "")) throw new Error("--invoice must be a Stripe invoice id");
  if (!opts.operator?.trim() || !opts.reason?.trim()) throw new Error("--operator and --reason are required");
  return opts;
}

function ownRenewal(invoice, id, sub, live) {
  return Boolean(invoice) && invoice.id === id && invoice.live === live && invoice.reason === "subscription_cycle" &&
    invoice.subscription === sub.id && invoice.customer === sub.customer;
}

export async function recoverWrittenOffRenewal(opts, deps) {
  const rows = await deps.readRenewals(opts.attempt);
  if (!rows.some((row) => row.invoice_id === opts.invoice && !row.paid)) return { outcome: "not_owed", exitCode: 1 };
  const invoice = await deps.readInvoice(opts.invoice);
  const sub = invoice?.subscription ? await deps.retrieveSubscription(invoice.subscription) : null;
  if (!sub || sub.livemode !== deps.live || sub.metadata?.hone_attempt_id !== opts.attempt || !ownRenewal(invoice, opts.invoice, sub, deps.live)) {
    return { outcome: "foreign_invoice", exitCode: 2 };
  }
  const event = `operator:${opts.operator}:${opts.invoice}`;
  let action;
  let paidInvoice = null;
  if (invoice.status === "void") {
    let later = null;
    for (const row of rows.filter((r) => r.paid)) {
      const candidate = await deps.readInvoice(row.invoice_id);
      if (ownRenewal(candidate, row.invoice_id, sub, deps.live) && candidate.status === "paid" && candidate.created > invoice.created &&
          (!later || candidate.created > later.created)) later = candidate;
    }
    if (!later) return { outcome: "no_later_paid_renewal", exitCode: 1 };
    action = "record_void";
    paidInvoice = later.id;
  } else if (invoice.status === "paid" && invoice.amountPaid + invoice.credit >= invoice.total) {
    action = "record_paid";
  } else {
    return { outcome: "refused_status", status: invoice.status, exitCode: 1 };
  }
  if (!opts.apply) return { outcome: "dry_run", action, paid_invoice: paidInvoice, exitCode: 0 };
  const audited = await deps.alert({
    severity: "critical",
    event: "renewal_written_off_recovered",
    message: "An operator recovered a written-off Hone renewal invoice.",
    stripe_event_id: null,
    route: "scripts/billing/recover-written-off-renewal",
    safe_details: { attempt_id: opts.attempt, invoice_id: opts.invoice, action, operator: opts.operator, reason: opts.reason, paid_invoice: paidInvoice },
  });
  if (!audited) return { outcome: "audit_unavailable", exitCode: 1 };
  if (action === "record_void") {
    const result = await deps.recordVoided({ p_attempt: opts.attempt, p_invoice: opts.invoice, p_paid_invoice: paidInvoice, p_event: event });
    return { outcome: result, exitCode: result === "voided" || result === "already_voided" ? 0 : 1 };
  }
  const result = await deps.applyPaid({
    p_event: event, p_attempt: opts.attempt, p_user: sub.metadata.hone_user_id, p_plan: sub.metadata.hone_plan, p_customer: sub.customer,
    p_subscription: sub.id, p_invoice: opts.invoice, p_kind: "renewal_paid", p_event_at: deps.now(),
  });
  return { outcome: result, exitCode: result === "recorded" || result === "duplicate" ? 0 : 1 };
}

function normaliseInvoice(inv) {
  const sub = inv.parent?.subscription_details?.subscription;
  return {
    id: inv.id, live: inv.livemode, status: inv.status, reason: inv.billing_reason, created: inv.created,
    customer: typeof inv.customer === "string" ? inv.customer : inv.customer?.id ?? null,
    subscription: typeof sub === "string" ? sub : sub?.id ?? null,
    total: inv.total, amountPaid: inv.amount_paid,
    credit: (inv.ending_balance ?? inv.starting_balance) - inv.starting_balance + inv.pre_payment_credit_notes_amount,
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
    readRenewals: (attempt) => rpc("read_hone_renewal_invoices_to_reconcile", { p_attempt: attempt }),
    readInvoice: async (id) => normaliseInvoice(await stripe.invoices.retrieve(id)),
    retrieveSubscription: async (id) => {
      const sub = await stripe.subscriptions.retrieve(id);
      return { id: sub.id, customer: typeof sub.customer === "string" ? sub.customer : sub.customer.id, livemode: sub.livemode, status: sub.status, metadata: sub.metadata };
    },
    recordVoided: (args) => rpc("record_hone_renewal_invoice_voided", args),
    applyPaid: (args) => rpc("apply_hone_billing_invoice", args),
    alert: async (row) => !(await db.from("ops_alerts").insert(row)).error,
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
  const result = await recoverWrittenOffRenewal(opts, await liveDeps(process.env));
  console.log(JSON.stringify({ attempt_id: opts.attempt, invoice_id: opts.invoice, ...result }));
  return result.exitCode;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(await main(process.argv.slice(2)));

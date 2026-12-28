import { createHash } from "node:crypto";
import { openStudioPath } from "@/lib/auth/return-to";
import { escapeHtml } from "@/lib/email/escape-html";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import type { createBillingStripeClient } from "./billing-client";
import { isBillingLive } from "./billing-mode";
import { formatBillingDeadline } from "./billing-deadline";
import { RECORDS_KEPT } from "./lock-message";
import { hostedInvoiceUrl, withoutReadTime } from "./hosted-invoice-url";
import { announcedIn, chargedTaxes, taxName, type TaxAmount } from "./invoice-taxes";
import { parsePlanKey, planForPriceId, PLANS, subscriptionMoney, type SubscriptionEnv } from "./plans";

export type Notice = {
  id: string;
  lease: string;
  kind: "receipt" | "warning" | "paused" | "cancel_scheduled" | "payment_canceled" | "tax_start" | "tax_address" | "renewal" | "price_change";
  invoice_id: string;
  customer_id: string;
  subscription_id: string;
  recipient: string;
  timezone: string | null;
  deadline: string | null;
  cancel_at?: string | null;
  plan?: string | null;
  studio_id?: string | null;
};

export function noticeBillingUrl(origin: string, studioId: unknown): string {
  return origin + (typeof studioId === "string" && STUDIO_ID_SHAPE.test(studioId)
    ? openStudioPath(studioId.toLowerCase(), "/settings/subscription")
    : "/settings/subscription");
}
type BillingClient = ReturnType<typeof createBillingStripeClient>;
type Invoice = Awaited<ReturnType<BillingClient["readNoticeInvoice"]>>;
type NextInvoice = Omit<Awaited<ReturnType<BillingClient["readRenewalPreview"]>>, "taxes"> & { taxes: TaxAmount[] };
export type SavedCard = { last4: string; expires: string } | null;
type Mail = {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
};

function date(value: Date, zone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(value);
}

export function subscriptionEmail(
  notice: Notice,
  invoice: Invoice | null,
  env: SubscriptionEnv,
  billingUrl: string,
  from: string,
): Mail | null {
  const live = isBillingLive(env);
  if (notice.kind === "cancel_scheduled") return cancellationEmail(notice, billingUrl, from, live);
  if (notice.kind === "payment_canceled") return paymentCancellationEmail(notice, billingUrl, from, live);
  if (notice.kind === "tax_address") return taxAddressEmail(notice, billingUrl, from, live);
  if (
    !invoice ||
    invoice.live !== live ||
    notice.invoice_id !== invoice.id ||
    invoice.customer !== notice.customer_id ||
    invoice.subscription !== notice.subscription_id
  )
    throw new Error("Unexpected billing invoice");
  const zone = notice.timezone || "UTC";
  const money = (cents: number) => subscriptionMoney(cents, invoice.currency);
  const hosted = hostedInvoiceUrl(invoice.hostedUrl);
  let subject: string;
  let intro: string;
  let action: string;
  let details: string[];
  if (notice.kind === "receipt") {
    if (invoice.status !== "paid" || invoice.amountPaid + invoice.credit <= 0 || !invoice.paidAt)
      throw new Error("Paid invoice unavailable");
    const plan = planForPriceId(invoice.price ?? "", env);
    if (!plan || !invoice.period || !invoice.number)
      throw new Error("Invoice details unavailable");
    const failedBefore = notice.deadline !== null;
    subject = invoice.first
      ? "Your Hone subscription is active" + (invoice.restart ? " again" : "")
      : failedBefore ? "Your Hone payment went through" : "Your Hone subscription receipt";
    intro = invoice.amountPaid > 0
      ? "We received your payment of " + money(invoice.amountPaid) + " for Hone " + PLANS[plan].label + "."
      : "Your credit with Hone paid for Hone " + PLANS[plan].label + ". Your card was not charged.";
    details = [
      "Invoice " + invoice.number,
      "Paid on " + date(new Date(invoice.paidAt * 1000), zone),
      "Billing period: " +
        date(new Date(invoice.period.start * 1000), zone) +
        " – " +
        date(new Date(invoice.period.end * 1000), zone),
      "Subtotal: " + money(invoice.subtotal),
      "Tax: " + money(invoice.tax),
      "Total: " + money(invoice.total),
      ...(invoice.credit === 0 ? [] : [(invoice.credit > 0 ? "Credit used: " : "Earlier balance: ") + money(Math.abs(invoice.credit))]),
      "Amount paid: " + money(invoice.amountPaid),
    ];
    if (failedBefore) {
      details.push("This pays the invoice that could not be collected before." +
        (invoice.paidAt * 1000 >= Date.parse(notice.deadline!) ? " New bookings and chart entries open again, unless another invoice is still unpaid." : ""));
    }
    if (!notice.cancel_at)
      details.push("Your plan renews automatically every month until you cancel. You can cancel at any time in Settings, Subscription.");
    action = hosted
      ? "View receipt and download PDFs"
      : "View billing and invoices";
  } else {
    if (invoice.status === "paid" || invoice.status === "void") return null;
    if (
      !["open", "uncollectible"].includes(invoice.status ?? "") ||
      !notice.deadline
    )
      throw new Error("Unpaid invoice unavailable");
    const deadline = formatBillingDeadline(notice.deadline, zone);
    if (notice.kind === "warning") {
      subject = "Your Hone subscription payment failed";
      intro =
        "We couldn’t collect your monthly subscription payment. Your seven-day grace period ends on " +
        deadline +
        ".";
      details = [
        "You can keep using Hone until then. Pay the outstanding balance before the deadline to keep new bookings and chart entries available.",
      ];
    } else {
      subject = "New bookings and chart entries are paused in Hone";
      intro =
        "Your seven-day grace period ended on " +
        deadline +
        " with an unpaid subscription invoice.";
      details = [
        RECORDS_KEPT + " Pay your outstanding subscription invoices to resume new bookings and chart entries in the same studio.",
      ];
    }
    details.push(
      "Outstanding on this invoice: " + money(invoice.amountRemaining),
    );
    if (notice.cancel_at)
      details.push("Your subscription is still scheduled to end on " + date(new Date(notice.cancel_at), zone) + ".");
    action = hosted ? "Pay invoice" : "Manage billing and invoices";
  }
  return render(notice.recipient, subject, intro, details, action, hosted ?? billingUrl, billingUrl, from, live);
}

function cancellationEmail(notice: Notice, billingUrl: string, from: string, live: boolean): Mail {
  if (!notice.deadline) throw new Error("Cancellation date unavailable");
  const zone = notice.timezone || "UTC";
  const ends = date(new Date(notice.deadline), zone);
  const plan = parsePlanKey(notice.plan);
  const subject = "Your Hone subscription ends on " + ends;
  const intro = "You canceled your Hone " + (plan ? PLANS[plan].label + " " : "") + "subscription. It stays active until " + ends +
    ", and your whole team keeps access until then.";
  const details = [
    "No further renewals will be charged.",
    "Changed your mind? You can undo the cancellation in Settings → Subscription before " + ends + ".",
    "After " + ends + ", new bookings and new charts stop. You can still view, edit and export your records, chart visits booked before then, and download your invoices.",
  ];
  return render(notice.recipient, subject, intro, details, "Manage subscription", billingUrl, billingUrl, from, live);
}

function requireOwnNext(notice: Notice, next: NextInvoice, env: SubscriptionEnv): { live: boolean; day: string } {
  const live = isBillingLive(env);
  if (next.live !== live || next.customer !== notice.customer_id || next.subscription !== notice.subscription_id || !notice.deadline) {
    throw new Error("Unexpected next invoice");
  }
  return { live, day: date(new Date(notice.deadline), notice.timezone || "UTC") };
}

// Constraint: a card is good until the end of its month, so it fails a renewal only in a later month.
function endsBefore(card: SavedCard, renewal: string): boolean {
  const [month, year] = (card?.expires ?? "").split("/").map(Number);
  return Boolean(month && year) && Date.UTC(year, month, 1) <= Date.parse(renewal);
}

function beforePayment(notice: Notice, card: SavedCard, day: string): string[] {
  return [
    ...(endsBefore(card, notice.deadline!) ? ["Your saved card ending in " + card!.last4 + " expires before this payment. Please update it before " + day + "."] : []),
    "Your plan renews automatically every month until you cancel. To stop this payment, cancel before " + day + " in Settings, Subscription. You keep access until that day.",
  ];
}

export function renewalEmail(notice: Notice, next: NextInvoice, card: SavedCard, env: SubscriptionEnv, billingUrl: string, from: string): Mail {
  const { live, day } = requireOwnNext(notice, next, env);
  const plan = parsePlanKey(notice.plan);
  const money = (cents: number) => subscriptionMoney(cents, next.currency);
  const replace = endsBefore(card, notice.deadline!);
  const details = [
    "Subtotal: " + money(next.subtotal),
    "Expected tax: " + money(next.taxes.reduce((sum, line) => sum + line.amount, 0)),
    "Expected total: " + money(next.total),
    ...(next.due === next.total ? [] : ["Expected payment after your balance with Hone: " + money(next.due)]),
    ...beforePayment(notice, card, day),
  ];
  return render(notice.recipient, replace ? "Please update your card before " + day : "Your Hone subscription renews on " + day,
    "Your Hone " + (plan ? PLANS[plan].label + " " : "") + "subscription renews on " + day + ". The payment is taken from your saved payment method.",
    details, replace ? "Update card" : "Manage subscription", billingUrl, billingUrl, from, live);
}

// Constraint: the amounts are Stripe's own, read when the email is sent, never worked out here.
export function firstTaxEmail(notice: Notice, next: NextInvoice, card: SavedCard, env: SubscriptionEnv, billingUrl: string, from: string): Mail | null {
  const { live, day } = requireOwnNext(notice, next, env);
  const announced = announcedIn(notice.invoice_id);
  const taxes = chargedTaxes(next.taxes);
  const names = taxes.filter((tax) => announced.includes(tax)).map(taxName);
  if (names.length === 0) return null;
  const added = new Intl.ListFormat("en").format(names);
  const amountOf = (tax: string) => next.taxes.reduce((sum, line) => (line.tax === tax ? sum + line.amount : sum), 0);
  const plan = parsePlanKey(notice.plan);
  const money = (cents: number) => subscriptionMoney(cents, next.currency);
  const intro = "From your next payment on " + day + ", " + added + (names.length > 1 ? " are" : " is") + " added to your Hone " + (plan ? PLANS[plan].label + " " : "") + "subscription.";
  const details = [
    "The price of your plan stays the same. The tax comes from the billing address on your account.",
    "Subtotal: " + money(next.subtotal),
    ...taxes.map((tax) => "Expected " + taxName(tax) + ": " + money(amountOf(tax))),
    "Expected total: " + money(next.total),
    "Your receipt will show the final amounts. If your billing address is wrong or you have a tax ID, please correct it before " + day + ".",
    ...beforePayment(notice, card, day),
  ];
  return render(notice.recipient, "Your next Hone payment will include " + added, intro, details, "Check billing details", billingUrl, billingUrl, from, live);
}

export type PriceChange = { from: string; old: number; next: number };

// Constraint: the database writes this text and checks its amounts, so the email says exactly what was owed.
export function priceChangeIn(text: string): PriceChange {
  const [, from, old, next] = /^price:(\d{4}-\d{2}-\d{2}):(\d+):(\d+)$/.exec(text) ?? [];
  if (!from) throw new Error("Price change unavailable");
  return { from, old: Number(old), next: Number(next) };
}

export function priceChangeEmail(notice: Notice, next: NextInvoice, env: SubscriptionEnv, billingUrl: string, from: string): Mail {
  const { live } = requireOwnNext(notice, next, env);
  const change = priceChangeIn(notice.invoice_id);
  // Constraint: an owner with another price or a discount must not be told a price that is not theirs.
  if (next.subtotal !== change.old || next.total - next.taxes.reduce((sum, line) => sum + line.amount, 0) !== change.old) {
    throw new Error("The studio does not pay the old price");
  }
  const plan = parsePlanKey(notice.plan);
  const name = "Hone " + (plan ? PLANS[plan].label + " " : "") + "subscription";
  const day = date(new Date(change.from + "T00:00:00Z"), "UTC");
  const money = (cents: number) => subscriptionMoney(cents, next.currency) + " a month";
  const details = [
    "Price now: " + money(change.old) + ", plus applicable taxes.",
    "Price from your first renewal on or after " + day + ": " + money(change.next) + ", plus applicable taxes.",
    "Every renewal before " + day + " stays at the price you pay now.",
    "You do not need to do anything to keep your subscription. It renews automatically every month until you cancel.",
    "If you do not agree to the new price, cancel before that renewal in Settings, Subscription. You keep access until the end of the month you paid for.",
  ];
  return render(notice.recipient, "The price of your " + name + " changes on " + day,
    "We are changing the price of your " + name + ". The new price applies from your first renewal on or after " + day + ".",
    details, "Manage subscription", billingUrl, billingUrl, from, live);
}

function taxAddressEmail(notice: Notice, billingUrl: string, from: string, live: boolean): Mail {
  if (!notice.deadline) throw new Error("Renewal date unavailable");
  const intro = "The billing address for your Hone subscription is missing or incomplete, so we can’t work out the tax on your payments.";
  const details = [
    "Please correct it before your next payment on " + date(new Date(notice.deadline), notice.timezone || "UTC") + ".",
    "Your studio stays open. Nothing is paused.",
  ];
  return render(notice.recipient, "Please check your Hone billing address", intro, details, "Correct billing address", billingUrl, billingUrl, from, live);
}

function paymentCancellationEmail(notice: Notice, billingUrl: string, from: string, live: boolean): Mail {
  if (!notice.deadline) throw new Error("Cancellation date unavailable");
  const ended = date(new Date(notice.deadline), notice.timezone || "UTC");
  const plan = parsePlanKey(notice.plan);
  const subject = "Your Hone subscription was canceled";
  const intro = "Your Hone " + (plan ? PLANS[plan].label + " " : "") + "subscription was canceled on " + ended +
    " because we couldn’t collect your subscription payment after several attempts.";
  const details = [
    "New bookings and new charts are paused. You can still finish charts you already started, and chart visits booked before the pause.",
    "Your existing records stay in Hone: you can still view, edit and export them, and Settings → Subscription stays available.",
    "To reactivate, open Settings → Subscription and choose Restart. Your studio, team, appointments and records are kept.",
  ];
  return render(notice.recipient, subject, intro, details, "Restart subscription", billingUrl, billingUrl, from, live);
}

function render(to: string, subject: string, intro: string, details: string[], action: string, target: string,
  billingUrl: string, from: string, live: boolean): Mail {
  const lines = [intro, ...details];
  const text = [
    subject,
    "",
    ...lines,
    "",
    action + ": " + target,
    "Billing settings: " + billingUrl,
  ].join("\n");
  const html = `<!doctype html><html lang="en"><body style="margin:0;background:#fafaf7;color:#161615;font-family:Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #e5e2da;border-radius:12px">
<tr><td style="padding:28px">
<strong style="font-size:20px">Hone</strong>
<h1 style="margin:28px 0 12px;font-size:24px;line-height:1.25">${escapeHtml(subject)}</h1>
<p style="line-height:1.5">${escapeHtml(intro)}</p>
<div style="padding:8px 0;border-top:1px solid #e5e2da;border-bottom:1px solid #e5e2da">
${details.map((line) => '<p style="margin:8px 0;line-height:1.5">' + escapeHtml(line) + "</p>").join("")}
</div>
<p style="margin:24px 0 16px"><a style="display:inline-block;padding:12px 16px;border-radius:6px;background:#181816;color:white;text-decoration:none;font-weight:bold" href="${escapeHtml(target)}">${action}</a></p>
<a style="color:#454542" href="${escapeHtml(billingUrl)}">Billing settings</a>
${live ? "" : '<p style="margin:24px 0 0;color:#62625f;font-size:12px">Sandbox billing email. No real payment was taken.</p>\n'}</td></tr></table></td></tr></table></body></html>`;
  return {
    from,
    to,
    subject: live ? subject : "[Test] " + subject,
    html,
    text: live ? text : text + "\n\nSandbox billing email. No real payment was taken.",
  };
}

const WITHOUT_INVOICE: ReadonlySet<Notice["kind"]> = new Set(["cancel_scheduled", "payment_canceled", "tax_address"]);

export async function deliverSubscriptionNotice(
  notice: Notice,
  input: {
    readInvoice: (id: string) => Promise<Invoice>;
    readNext: (subscription: string) => Promise<NextInvoice>;
    readCard: (customer: string, subscription: string) => Promise<SavedCard>;
    hasTaxPlace: (customer: string) => Promise<boolean>;
    authorize: (hash: string) => Promise<boolean>;
    finish: () => Promise<boolean>;
    send: (
      mail: Mail,
      key: string,
    ) => Promise<{ data?: { id?: string } | null; error: unknown }>;
    env: SubscriptionEnv;
    billingUrl: string;
    from: string;
  },
) {
  // Constraint: the owner may have corrected the address after this email was owed.
  if (notice.kind === "tax_address" && (await input.hasTaxPlace(notice.customer_id))) return "skipped";
  let mail: Mail | null;
  let compared: Mail | null;
  if (notice.kind === "price_change") {
    mail = compared = priceChangeEmail(notice, await input.readNext(notice.subscription_id), input.env, input.billingUrl, input.from);
  } else if (notice.kind === "tax_start" || notice.kind === "renewal") {
    const [next, card] = await Promise.all([input.readNext(notice.subscription_id), input.readCard(notice.customer_id, notice.subscription_id)]);
    const renewal = (value: NextInvoice, saved: SavedCard) => renewalEmail(notice, value, saved, input.env, input.billingUrl, input.from);
    // Constraint: a tax_start stands in for the renewal email, so without its tax it becomes that email.
    const email = (value: NextInvoice, saved: SavedCard) => notice.kind === "renewal" ? renewal(value, saved)
      : firstTaxEmail(notice, value, saved, input.env, input.billingUrl, input.from) ?? renewal(value, saved);
    mail = email(next, card);
    // Constraint: Stripe works the amounts out again for a second try, so the hash leaves them out as well.
    compared = email({ ...next, subtotal: 0, total: 1, due: 1, taxes: announcedIn(notice.invoice_id).map((tax) => ({ amount: 1, tax })) }, null);
  } else {
    const invoice = WITHOUT_INVOICE.has(notice.kind) ? null : await input.readInvoice(notice.invoice_id);
    const email = (value: Invoice | null, of = notice) => subscriptionEmail(of, value, input.env, input.billingUrl, input.from);
    mail = email(invoice);
    // Constraint: a second try is allowed only for the same email, so the hash leaves out the link's read time.
    compared = email(invoice && { ...invoice, hostedUrl: withoutReadTime(hostedInvoiceUrl(invoice.hostedUrl)) },
      notice.kind === "receipt" ? { ...notice, deadline: null } : notice);
  }
  if (!mail) return "skipped";
  const hash = createHash("sha256").update(JSON.stringify(compared)).digest("hex");
  if (!(await input.authorize(hash))) return "skipped";
  const result = await input.send(mail, "hone-subscription/" + notice.id);
  if ((result.error as { name?: unknown } | null)?.name === "invalid_idempotent_request") return "unclear";
  if (result.error || !result.data?.id || !(await input.finish()))
    throw new Error("Billing mail unconfirmed");
  return "accepted";
}

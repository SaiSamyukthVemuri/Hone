import { createHash } from "node:crypto";
import { openStudioPath } from "@/lib/auth/return-to";
import { escapeHtml } from "@/lib/email/escape-html";
import { STUDIO_ID_SHAPE } from "@/lib/studio/owned-studio";
import type { createBillingStripeClient } from "./billing-client";
import { isBillingLive } from "./billing-mode";
import { formatBillingDeadline } from "./billing-deadline";
import { hostedInvoiceUrl, withoutReadTime } from "./hosted-invoice-url";
import { parsePlanKey, planForPriceId, PLANS, subscriptionMoney, type SubscriptionEnv } from "./plans";

export type Notice = {
  id: string;
  lease: string;
  kind: "receipt" | "warning" | "paused" | "cancel_scheduled" | "payment_canceled";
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
type Invoice = Awaited<
  ReturnType<ReturnType<typeof createBillingStripeClient>["readNoticeInvoice"]>
>;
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
    if (invoice.status !== "paid" || invoice.amountPaid <= 0 || !invoice.paidAt)
      throw new Error("Paid invoice unavailable");
    const plan = planForPriceId(invoice.price ?? "", env);
    if (!plan || !invoice.period || !invoice.number)
      throw new Error("Invoice details unavailable");
    subject = "Your Hone subscription receipt";
    intro =
      "We received your payment of " +
      money(invoice.amountPaid) +
      " for Hone " +
      PLANS[plan].label +
      ".";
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
      "Amount paid: " + money(invoice.amountPaid),
    ];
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
        "You can still view your records and manage billing. Pay your outstanding subscription invoices to resume new bookings and chart entries in the same studio.",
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
    "Your records stay in Hone after the subscription ends, and you can still download your invoices.",
  ];
  return render(notice.recipient, subject, intro, details, "Manage subscription", billingUrl, billingUrl, from, live);
}

function paymentCancellationEmail(notice: Notice, billingUrl: string, from: string, live: boolean): Mail {
  if (!notice.deadline) throw new Error("Cancellation date unavailable");
  const ended = date(new Date(notice.deadline), notice.timezone || "UTC");
  const plan = parsePlanKey(notice.plan);
  const subject = "Your Hone subscription was canceled";
  const intro = "Your Hone " + (plan ? PLANS[plan].label + " " : "") + "subscription was canceled on " + ended +
    " because we couldn’t collect your subscription payment after several attempts.";
  const details = [
    "New bookings and new unscheduled sessions are no longer accepted. Sessions already under way can still be finished.",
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

export async function deliverSubscriptionNotice(
  notice: Notice,
  input: {
    readInvoice: (id: string) => Promise<Invoice>;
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
  const invoice = notice.kind === "cancel_scheduled" || notice.kind === "payment_canceled" ? null : await input.readInvoice(notice.invoice_id);
  const email = (value: Invoice | null) => subscriptionEmail(notice, value, input.env, input.billingUrl, input.from);
  const mail = email(invoice);
  if (!mail) return "skipped";
  // Constraint: a second try is allowed only for the same email, so the hash leaves out the link's read time.
  const compared = email(invoice && { ...invoice, hostedUrl: withoutReadTime(hostedInvoiceUrl(invoice.hostedUrl)) });
  const hash = createHash("sha256").update(JSON.stringify(compared)).digest("hex");
  if (!(await input.authorize(hash))) return "skipped";
  const result = await input.send(mail, "hone-subscription/" + notice.id);
  if ((result.error as { name?: unknown } | null)?.name === "invalid_idempotent_request") return "unclear";
  if (result.error || !result.data?.id || !(await input.finish()))
    throw new Error("Billing mail unconfirmed");
  return "accepted";
}

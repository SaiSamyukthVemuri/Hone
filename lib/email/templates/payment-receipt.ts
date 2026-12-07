import {
  buildReceiptDocument,
  type ReceiptDocument,
  type ReceiptFacts,
} from "@/lib/billing/receipt-document";

export type PaymentReceiptEmailInput = {
  studioName: string;
  studioContactEmail: string | null;
  clientName: string;
  chargeReasonLabel: string;
  amountCents: number;
  currencyCode: string;
  chargedAt: Date;
  stripePaymentIntentId: string;
  stripeChargeId: string | null;
  last4?: string | null;
  livemode?: boolean;
};

export type PaymentReceiptEmail = {
  subject: string;
  html: string;
  text: string;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatAmount(cents: number, currencyCode: string): string {
  const dollars = cents / 100;
  return `$${dollars.toFixed(2)} ${currencyCode.toUpperCase()}`;
}

function formatChargedAt(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi} UTC`;
}

export function buildPaymentReceiptEmail(
  input: PaymentReceiptEmailInput,
): PaymentReceiptEmail {
  return renderReceiptEmail(buildReceiptDocument(toReceiptFacts(input)));
}

export function toReceiptFacts(input: PaymentReceiptEmailInput): ReceiptFacts {
  return {
    studioName: input.studioName,
    studioContactEmail: input.studioContactEmail,
    clientName: input.clientName,
    reasonLabel: input.chargeReasonLabel,
    amountCents: input.amountCents,
    currencyCode: input.currencyCode,
    paidAt: input.chargedAt,
    livemode: input.livemode === true,
    settlement: {
      kind: "card",
      last4: input.last4 ?? null,
      stripePaymentIntentId: input.stripePaymentIntentId,
      stripeChargeId: input.stripeChargeId,
    },
  };
}

export function renderReceiptEmail(doc: ReceiptDocument): PaymentReceiptEmail {
  const subject = doc.subject;

  const lines: string[] = [
    doc.greeting,
    "",
    doc.lead,
    "",
    ...doc.detailRows.map((r) => `${r.label}: ${r.value}`),
  ];
  if (doc.contact) {
    lines.push("", doc.contact.line);
  }
  lines.push("", doc.taxDisclaimer, doc.supportLine);
  if (doc.platformNote) {
    lines.push("", doc.platformNote);
  }
  lines.push("", doc.footer);
  const text = lines.join("\n") + "\n";

  const contactH = doc.contact ? escapeHtml(doc.contact.email) : null;
  const detailRowsHtml = doc.detailRows
    .map((r) => {
      const value = r.monospace
        ? `<span style="font-family:monospace; word-break:break-all;">${escapeHtml(r.value)}</span>`
        : escapeHtml(r.value);
      return `<strong>${escapeHtml(r.label)}:</strong> ${value}`;
    })
    .join("<br/>\n          ");

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>${escapeHtml(doc.subject)}</title></head>
<body style="margin:0; padding:0; background:#FAFAF7; color:#0A0A0A;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAFAF7; padding:40px 20px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
        <tr><td style="padding-bottom:24px; font-family:Georgia, serif; font-weight:700; font-size:18px; letter-spacing:-0.02em;">Hone</td></tr>
        <tr><td style="padding-bottom:16px; font-family:Georgia, serif; font-weight:700; font-size:28px; letter-spacing:-0.02em; line-height:1.15;">
          ${escapeHtml(doc.headline)}
        </td></tr>
        <tr><td style="padding-bottom:16px; font-family:-apple-system, system-ui, sans-serif; font-size:16px; line-height:1.6;">
          ${escapeHtml(doc.greeting)}
        </td></tr>
        <tr><td style="padding-bottom:16px; font-family:-apple-system, system-ui, sans-serif; font-size:14px; line-height:1.6; color:#6B6B6B;">
          ${escapeHtml(doc.lead)}
        </td></tr>
        <tr><td style="padding:16px 0; border-top:1px solid #E5E2DA; border-bottom:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:14px; line-height:1.8;">
          ${detailRowsHtml}
        </td></tr>
        ${
          contactH
            ? `<tr><td style="padding-top:20px; font-family:-apple-system, system-ui, sans-serif; font-size:14px; line-height:1.6;">
              Questions? Contact ${escapeHtml(doc.contact?.studioName ?? "")} at <a href="mailto:${contactH}" style="color:#0A0A0A;">${contactH}</a>.
            </td></tr>`
            : ""
        }
        <tr><td style="padding-top:20px; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.6; color:#6B6B6B;">
          ${escapeHtml(doc.taxDisclaimer)}
        </td></tr>
        <tr><td style="padding-top:8px; font-family:-apple-system, system-ui, sans-serif; font-size:13px; line-height:1.6; color:#6B6B6B;">
          ${escapeHtml(doc.supportLine)}
        </td></tr>
        ${
          doc.platformNote
            ? `<tr><td style="padding-top:8px; font-family:-apple-system, system-ui, sans-serif; font-size:12px; line-height:1.6; color:#9A9A9A;">
          ${escapeHtml(doc.platformNote)}
        </td></tr>`
            : ""
        }
        <tr><td style="padding-top:24px; border-top:1px solid #E5E2DA; font-family:-apple-system, system-ui, sans-serif; font-size:11px; letter-spacing:0.15em; text-transform:uppercase; color:#6B6B6B;">
          ${escapeHtml(doc.footer)}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  return { subject, html, text };
}

const CHARGE_REASON_LABELS: Record<string, string> = {
  session_payment: "Session payment",
  late_cancellation_fee: "Late cancellation fee",
  no_show_fee: "No-show fee",
};

export function chargeReasonLabel(reason: string | null | undefined): string {
  if (!reason) return "Payment";
  return CHARGE_REASON_LABELS[reason] ?? "Payment";
}

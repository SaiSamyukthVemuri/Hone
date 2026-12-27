import { localDateString } from "@/lib/booking/tz";
import {
  EXTERNALLY_COLLECTED_METHODS,
  SETTLEMENT_BADGE_LABEL,
} from "@/lib/billing/settlement-types";

export type ExternallyCollectedMethod =
  (typeof EXTERNALLY_COLLECTED_METHODS)[number];

export type ReceiptSettlement =
  | {
      kind: "card";
      last4: string | null;
      stripePaymentIntentId: string;
      stripeChargeId: string | null;
    }
  | { kind: "external"; method: ExternallyCollectedMethod };

export type ReceiptFacts = {
  studioName: string;
  studioContactEmail: string | null;
  clientName: string;
  documentClientName?: string | null;
  reasonLabel: string;
  amountCents: number;
  currencyCode: string;
  paidAt: Date;
  timezone?: string | null;
  livemode: boolean;
  settlement: ReceiptSettlement;
};

export type ReceiptDetailRow = {
  label: string;
  value: string;
  monospace: boolean;
};

export type ReceiptDocument = {
  subject: string;
  headline: string;
  greeting: string;
  lead: string;
  detailRows: ReceiptDetailRow[];
  contact: { studioName: string; email: string; line: string } | null;
  taxDisclaimer: string;
  supportLine: string;
  platformNote: string | null;
  footer: string;
  studioDisplayName: string;
  pdfHeading: string;
  pdfFooter: string;
  issuedAt: Date;
  pdfTitle: string;
  pdfFileName: string;
};

const TEST_MODE_BODY_DISCLAIMER =
  "This is a Stripe test-mode receipt. No live card was charged.";
const NO_TAX_BODY_DISCLAIMER =
  "No tax calculation is included on this receipt.";
const REFUND_AVAILABLE_BODY_DISCLAIMER =
  "If this test payment needs to be refunded, the practitioner can issue a test-mode refund in Hone.";

const LIVE_BODY_LEAD = (studio: string) =>
  `This receipt confirms that a card payment was processed by ${studio}.`;
const LIVE_TAX_DISCLAIMER = (studio: string) =>
  `This receipt confirms payment only. It is not a tax invoice unless ${studio} separately states that tax is included or provides a separate tax invoice.`;
const LIVE_SUPPORT_BODY_LINE = (studio: string) =>
  `For questions about this payment, refund eligibility, cancellation fees, no-show fees, or services provided, please contact ${studio} directly.`;
export const LIVE_PLATFORM_NOTE =
  "Hone is the software platform used by the studio and is not the treatment provider or merchant of record.";

export function formatReceiptAmount(cents: number, currencyCode: string): string {
  const dollars = cents / 100;
  return `$${dollars.toFixed(2)} ${currencyCode.toUpperCase()}`;
}

export function formatReceiptTimestamp(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi} UTC`;
}

function formatStudioTimestamp(d: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { dateStyle: "long", timeStyle: "short", timeZone: timezone }).format(d).replace(/\s/g, " ");
}

function isoDate(d: Date): string {
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export class UnapprovedReceiptCopyError extends Error {
  constructor(method: string) {
    super(
      `No approved live receipt copy exists for settlement method "${method}". ` +
        "The 2026-07-04 sign-off covers CARD payments only.",
    );
    this.name = "UnapprovedReceiptCopyError";
  }
}

export function buildReceiptDocument(facts: ReceiptFacts): ReceiptDocument {
  const livemode = facts.livemode === true;

  // Constraint: refuse a live receipt for a method with no approved wording.
  if (livemode && facts.settlement.kind === "external") {
    throw new UnapprovedReceiptCopyError(facts.settlement.method);
  }

  const studio = facts.studioName.trim() || "your studio";
  const client = facts.clientName.trim() || "there";
  const documentClient = facts.documentClientName?.replace(/\s+/g, " ").trim() || null;
  const amount = formatReceiptAmount(facts.amountCents, facts.currencyCode);
  const reason = facts.reasonLabel.trim() || "Payment";
  const timezone = facts.timezone?.trim() || null;
  const when = timezone ? formatStudioTimestamp(facts.paidAt, timezone) : formatReceiptTimestamp(facts.paidAt);
  const contact = facts.studioContactEmail?.trim() || null;

  const detailRows: ReceiptDetailRow[] = [];
  if (livemode) {
    const paymentMethod =
      facts.settlement.kind === "card"
        ? facts.settlement.last4
          ? `Card ending in ${facts.settlement.last4}`
          :
            "Card on file"
        : SETTLEMENT_BADGE_LABEL[facts.settlement.method];
    detailRows.push({ label: "Studio", value: studio, monospace: false });
    if (documentClient) detailRows.push({ label: "Client", value: documentClient, monospace: false });
    detailRows.push(
      { label: "Amount", value: amount, monospace: false },
      { label: "Reason", value: reason, monospace: false },
      { label: "Date", value: when, monospace: false },
      { label: "Payment method", value: paymentMethod, monospace: false },
    );
  } else {
    detailRows.push({ label: "Studio", value: studio, monospace: false });
    if (documentClient) detailRows.push({ label: "Client", value: documentClient, monospace: false });
    detailRows.push(
      { label: "Reason", value: reason, monospace: false },
      { label: "Amount", value: amount, monospace: false },
      { label: "Charged", value: when, monospace: false },
    );
    if (facts.settlement.kind === "card") {
      detailRows.push({
        label: "PaymentIntent",
        value: facts.settlement.stripePaymentIntentId,
        monospace: true,
      });
      if (facts.settlement.stripeChargeId) {
        detailRows.push({
          label: "Charge",
          value: facts.settlement.stripeChargeId,
          monospace: true,
        });
      }
    } else {
      detailRows.push({
        label: "Payment method",
        value: SETTLEMENT_BADGE_LABEL[facts.settlement.method],
        monospace: false,
      });
    }
  }

  return {
    subject: livemode
      ? `Receipt from ${studio}: ${reason} ${amount}`
      : `TEST MODE receipt from ${studio}: ${reason} ${amount}`,
    headline: livemode ? "Receipt" : `Receipt from ${studio}.`,
    greeting: `Hi ${client},`,
    lead: livemode ? LIVE_BODY_LEAD(studio) : TEST_MODE_BODY_DISCLAIMER,
    detailRows,
    contact: contact
      ? {
          studioName: studio,
          email: contact,
          line: `Questions? Contact ${studio} at ${contact}.`,
        }
      : null,
    taxDisclaimer: livemode
      ? LIVE_TAX_DISCLAIMER(studio)
      : NO_TAX_BODY_DISCLAIMER,
    supportLine: livemode
      ? LIVE_SUPPORT_BODY_LINE(studio)
      : REFUND_AVAILABLE_BODY_DISCLAIMER,
    platformNote: livemode ? LIVE_PLATFORM_NOTE : null,
    footer: `${studio} via Hone`,
    studioDisplayName: studio,
    pdfHeading: "Payment Receipt",
    pdfFooter: "Powered by Hone",
    issuedAt: facts.paidAt,
    pdfTitle: livemode ? "Receipt" : "TEST MODE receipt",
    pdfFileName: `receipt-${timezone ? localDateString(facts.paidAt, timezone) : isoDate(facts.paidAt)}.pdf`,
  };
}

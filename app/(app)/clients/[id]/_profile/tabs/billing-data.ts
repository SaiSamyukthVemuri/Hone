import { canViewClientBilling, type ProfileTab } from "@/lib/clients/profile-tabs";
import { loadOwnerClientStatement } from "@/lib/finance/owner-client-statement";
import { COLLECTED_KINDS } from "@/lib/finance/statement";
import {
  FEE_REASON_COPY,
  formatLocalDate,
  partialRefundedCents,
  refundPendingCents,
  type StatementDocument,
} from "@/lib/finance/statement-document";
import { documentVisitTone, SHORT_METHOD_LABEL, type PillTone } from "@/lib/finance/statement-methods";
import { formatStatementMoney } from "@/lib/finance/statement-money";
import { latestFirst } from "@/lib/finance/statement-paging";
import { balanceTaxText, FEE_ITEM_STATE_LABEL, STATEMENT_READ_UNAVAILABLE, visitOwedText, visitStateLabel } from "@/lib/finance/statement-screen";
import { statementMoneySummary } from "@/lib/billing/visit-money";
import { loadOwnerVisitReceiptLinks, type VisitReceiptLinks } from "@/lib/billing/owner-visit-receipt-links";

type StatementArgs = Parameters<typeof loadOwnerClientStatement>[0];

export type BillingRow = {
  key: string;
  appointmentId: string;
  title: string;
  localDate: string;
  dateLabel: string;
  method: string;
  status: string;
  tone: PillTone;
  amount: string | null;
  balance: string | null;
};

export type BillingView =
  | {
      ok: true;
      netCollected: string;
      grossCollected: string;
      refunded: string;
      outstanding: string;
      outstandingEstablished: boolean;
      outstandingTax: string | null;
      paymentsRecorded: number;
      offDocumentNotice: string | null;
      rows: BillingRow[];
      receiptLinks: VisitReceiptLinks | null;
    }
  | { ok: false; message: string };

const FEE_TONE: Record<keyof typeof FEE_ITEM_STATE_LABEL, PillTone> = {
  paid: "success",
  settled: "neutral",
  unconfirmed: "warning",
};

const FULL_REFUND_METHOD: Record<string, string> = {
  refunded_card_session: "collected_card_session",
  refunded_card_fee: "collected_card_fee",
};

function recordedKind(kind: string): string | null {
  if ((COLLECTED_KINDS as readonly string[]).includes(kind)) return kind;
  return FULL_REFUND_METHOD[kind] ?? null;
}

function recordedCents(lines: readonly { kind: string; cents: number | null }[]): number | null {
  let sum = 0;
  let any = false;
  for (const l of lines) {
    if (l.cents === null || recordedKind(l.kind) === null) continue;
    sum += l.cents;
    any = true;
  }
  return any ? sum : null;
}

function methodText(lines: readonly { kind: string; cents: number | null }[]): string {
  const labels = [
    ...new Set(
      lines
        .filter((l) => l.cents !== null && recordedKind(l.kind) !== null)
        .map((l) => (SHORT_METHOD_LABEL as Record<string, string | undefined>)[recordedKind(l.kind)!] ?? "Other"),
    ),
  ];
  return labels.length > 0 ? labels.join(", ") : "None";
}

function offDocumentNotice(count: number): string | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  return count === 1
    ? "1 upcoming booking has a payment recorded. It joins these totals after the visit."
    : `${count} upcoming bookings have payments recorded. They join these totals after the visits.`;
}

export function billingViewFromStatement(
  doc: StatementDocument,
  format: (cents: number) => string,
  offDocumentWithMoney = 0,
): Extract<BillingView, { ok: true }> {
  const money = statementMoneySummary(doc.totals, partialRefundedCents(doc), doc.awaiting.length, refundPendingCents(doc));
  const visitRows = doc.visits.map((v) => {
    const recorded = recordedCents(v.lines);
    return {
      sort: { startsAt: v.startsAt, appointmentId: v.appointmentId },
      recorded,
      row: {
        key: `v:${v.appointmentId}`,
        appointmentId: v.appointmentId,
        title: [v.serviceName ?? "Service not recorded", v.serviceName && v.scheduledMinutes ? `${v.scheduledMinutes} min` : null]
          .filter(Boolean)
          .join(" · "),
        localDate: v.localDate,
        dateLabel: formatLocalDate(v.localDate),
        method: methodText(v.lines),
        status: visitStateLabel(v),
        tone: documentVisitTone(v.state),
        amount: recorded === null ? null : format(recorded),
        balance: visitOwedText(v, format),
      } satisfies BillingRow,
    };
  });
  const feeRows = doc.feeItems.map((f) => {
    const recorded = recordedCents(f.lines);
    return {
      sort: { startsAt: f.startsAt, appointmentId: f.appointmentId },
      recorded,
      row: {
        key: `f:${f.appointmentId}:${f.reason}`,
        appointmentId: f.appointmentId,
        title: FEE_REASON_COPY[f.reason],
        localDate: f.localDate,
        dateLabel: formatLocalDate(f.localDate),
        method: methodText(f.lines),
        status: FEE_ITEM_STATE_LABEL[f.state],
        tone: FEE_TONE[f.state],
        amount: recorded === null ? null : format(recorded),
        balance: null,
      } satisfies BillingRow,
    };
  });
  const all = [...visitRows, ...feeRows].sort((a, b) => latestFirst(a.sort, b.sort));
  const balance = doc.balanceDue;
  return {
    ok: true,
    netCollected: format(money.netCents),
    grossCollected: format(money.collectedCents),
    refunded: format(money.refundedCents),
    outstanding: balance.kind === "established" ? format(balance.cents) : "Not established",
    outstandingEstablished: balance.kind === "established",
    outstandingTax: balanceTaxText(doc, format),
    paymentsRecorded: all.filter((r) => r.recorded !== null).length,
    offDocumentNotice: offDocumentNotice(offDocumentWithMoney),
    rows: all.map((r) => r.row),
    receiptLinks: null,
  };
}

export async function loadBillingTabView(args: {
  activeTab: ProfileTab;
  practitioner: StatementArgs["practitioner"];
  studio: StatementArgs["studio"];
  clientId: string;
  now: Date;
}): Promise<BillingView | null> {
  if (args.activeTab !== "billing" || !canViewClientBilling(args.practitioner.role)) return null;
  const result = await loadOwnerClientStatement({
    practitioner: args.practitioner,
    studio: args.studio,
    clientId: args.clientId,
    monthParam: undefined,
    viewParam: "history",
    now: args.now,
  });
  if (!result.ok) {
    return { ok: false, message: STATEMENT_READ_UNAVAILABLE[result.reason] ?? STATEMENT_READ_UNAVAILABLE.read_failed };
  }
  const currency = result.currency;
  const view = billingViewFromStatement(result.document, (c) => formatStatementMoney(c, currency), result.offDocumentWithMoney);
  const receiptLinks = await loadOwnerVisitReceiptLinks({
    viewer: { role: args.practitioner.role },
    studioId: args.studio.id,
    clientId: args.clientId,
    studioTimezone: args.studio.timezone,
    appointmentIds: view.rows.map((row) => row.appointmentId),
  });
  return { ...view, receiptLinks };
}

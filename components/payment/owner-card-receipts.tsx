import { ProfilePanel, PROFILE_TEXT_ACTION } from "@/components/profile-panel";
import { buttonClasses } from "@/components/ui/button";
import { loadOwnerCardReceipts } from "@/lib/billing/owner-card-receipts";
import { formatReceiptAmount } from "@/lib/billing/receipt-document";
import { receiptDownloadHref, selectedReceiptDownloadHref } from "@/lib/billing/receipt-view-href";
import { chargeReasonLabel } from "@/lib/email/templates/payment-receipt";

export async function OwnerCardReceipts({ studioTimezone, ...scope }: Parameters<typeof loadOwnerCardReceipts>[0] & {
  studioTimezone: string;
}) {
  if (scope.viewer.role !== "owner") return null;

  const rows = await loadOwnerCardReceipts(scope);
  const dateFormat = new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeZone: studioTimezone });

  return (
    <ProfilePanel title="Recent card receipts" description="Original card payments, newest first." testId="owner-card-receipts">
      {rows === null ? (
        <p role="status" className="text-sm text-fg-muted">Receipts are temporarily unavailable.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-fg-muted">No card receipts yet.</p>
      ) : (
        <form method="post" action={selectedReceiptDownloadHref(scope.clientId, scope.studioId)}>
          <ul className="divide-y divide-line">
            {rows.map((row) => {
              const date = dateFormat.format(new Date(row.charged_at));
              const amount = formatReceiptAmount(row.amount_cents, row.currency);
              const reason = chargeReasonLabel(row.charge_reason);
              return (
                <li key={row.id} className="flex min-w-0 items-center justify-between gap-3 py-1 text-sm">
                  <label className="flex min-h-[44px] min-w-0 items-center gap-3">
                    <input type="checkbox" name="attempt" value={row.id} aria-label={`Select ${reason}, ${amount}, ${date}`} />
                    <span className="min-w-0">
                      <span className="block font-medium text-fg">{reason}</span>
                      <span className="block text-xs text-fg-muted"><time dateTime={row.charged_at}>{date}</time> · {amount}</span>
                    </span>
                  </label>
                  <a
                    download
                    href={receiptDownloadHref(scope.clientId, row.id, scope.studioId)}
                    aria-label={`Download PDF for ${reason}, ${amount}, ${date}`}
                    className={`${PROFILE_TEXT_ACTION} shrink-0`}
                  >
                    Download PDF
                  </a>
                </li>
              );
            })}
          </ul>
          <button type="submit" className={buttonClasses({ variant: "secondary", className: "mt-3" })}>
            Download selected receipts
          </button>
        </form>
      )}
    </ProfilePanel>
  );
}

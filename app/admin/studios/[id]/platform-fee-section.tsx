import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadStudioPlatformFee, type FeeTotals, type StudioFeeState } from "@/lib/admin/platform-fee";
import { loadFeeNotice } from "@/lib/admin/platform-fee-notice";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { StatusPill } from "@/components/ui/status-pill";
import { PlatformFeeNotice } from "./platform-fee-notice";
import { PlatformFeeExemptionControl } from "./platform-fee-exemption-control";

function feeText(fee: StudioFeeState): string {
  if (fee.kind === "not_set_up") return "The fee is not set up for this studio.";
  const rate = `${fee.bps / 100}%`;
  if (fee.kind === "waiting") return `The fee is set up at ${rate} and not switched on for this studio.`;
  if (fee.kind === "not_charged") return `The fee is set up at ${rate} and not charged: Hone's own switch for the fee is off.`;
  return `The fee is on: ${rate} of each treatment payment by card.`;
}

const money = (cents: number, currency: string) => new Intl.NumberFormat("en-CA", { style: "currency", currency: currency.toUpperCase(), currencyDisplay: "code" }).format(cents / 100);

export async function PlatformFeeSection({ studioId }: { studioId: string }) {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const [fee, notice] = await Promise.all([loadStudioPlatformFee(admin, studioId), loadFeeNotice(admin, studioId)]);
  if (fee.state === "not_installed") return null;
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-medium">Hone platform fee</h2>
        {fee.state === "ok" && fee.exemption ? <StatusPill>Exempt</StatusPill> : null}
      </div>
      {fee.state === "unreadable" ? (
        <p role="alert" className="text-sm text-warning-fg">The fee and any exemption could not be read. Reload the page before you decide anything.</p>
      ) : (
        <div className="flex flex-col gap-4 text-sm">
          {fee.exemption ? (
            <div className="flex flex-col gap-1">
              <p>This studio takes card payments without Hone&apos;s fee and is not shown it.</p>
              <p className="break-words text-fg-muted">
                Recorded by {fee.exemption.actor} on <FormattedDateTime iso={fee.exemption.recordedAt} />. Reason: {fee.exemption.reason}
              </p>
            </div>
          ) : (
            <p>{feeText(fee.fee)}</p>
          )}
          {notice.state === "ok" ? <PlatformFeeNotice studioId={studioId} notice={notice.notice} /> : null}
          {notice.state === "unreadable" && !fee.exemption ? <p className="text-warning-fg">Whether the owners need 30 days&apos; notice could not be read. The database file 0669 may be missing here.</p> : null}
          {fee.totals.map((t) => <Totals key={t.currency} totals={t} />)}
          <PlatformFeeExemptionControl studioId={studioId} exempt={fee.exemption !== null} />
          {fee.history.length > 1 || (fee.history.length === 1 && !fee.exemption) ? (
            <details>
              <summary className="flex min-h-[44px] cursor-pointer items-center text-fg-muted hover:text-fg pointer-fine:min-h-8">Exemption history ({fee.history.length})</summary>
              <ul className="mt-1 divide-y divide-line border-y border-line">
                {fee.history.map((entry) => (
                  <li key={entry.id} className="flex flex-col gap-0.5 py-2">
                    <span>{entry.exempt ? "Exemption recorded" : "Exemption ended"} by {entry.actor} on <FormattedDateTime iso={entry.recordedAt} /></span>
                    <span className="break-words text-fg-muted">{entry.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      )}
    </section>
  );
}

function Totals({ totals: t }: { totals: FeeTotals }) {
  const open = t.uncheckedPayments;
  // Constraint: a payment whose returns are unknown is named and stays out of "kept".
  const rows: Array<[string, number]> = [["Fees taken", t.feeCents]];
  if (open > 0) rows.push([`On ${open} payment${open === 1 ? "" : "s"} whose returns are not known yet`, t.uncheckedFeeCents]);
  if (open < t.payments) {
    rows.push(
      ["Returned after refunds", t.returnedCents - t.returnedForDisputesCents],
      ["Returned after lost disputes", t.returnedForDisputesCents],
      [open > 0 ? "Fees kept on the other payments" : "Fees kept", t.feeCents - t.uncheckedFeeCents - t.returnedCents],
    );
  }
  return (
    <dl className="max-w-sm">
      {rows.map(([label, cents]) => (
        <div key={label} className="flex justify-between gap-4 py-0.5">
          <dt className="text-fg-muted">{label}</dt>
          <dd className="tabular-nums">{money(cents, t.currency)}</dd>
        </div>
      ))}
    </dl>
  );
}

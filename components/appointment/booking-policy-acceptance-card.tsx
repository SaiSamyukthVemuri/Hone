import { FormattedDateTime } from "@/components/formatted-date-time";
import { SectionLabel } from "@/components/ui/section-label";
import type { BookingPolicyAcceptanceView } from "@/lib/booking/policy-acceptance-view";

export function BookingPolicyAcceptanceCard({ acceptance }: { acceptance: BookingPolicyAcceptanceView }) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
      <SectionLabel as="h2">Booking policy accepted</SectionLabel>
      <p>
        Accepted <FormattedDateTime iso={acceptance.acceptedAt} />
        {acceptance.typedName ? <> · Typed name: {acceptance.typedName}</> : null}
      </p>
      <ul className="list-disc pl-5 text-neutral-700 dark:text-neutral-300">
        {acceptance.feeLines.map((line) => <li key={line}>{line}</li>)}
      </ul>
      <details>
        <summary className="cursor-pointer font-medium">Policy wording the client accepted</summary>
        {acceptance.cancellationText.trim() ? (
          <p className="mt-2 whitespace-pre-wrap">{acceptance.cancellationText}</p>
        ) : null}
        {acceptance.noShowText.trim() ? <p className="mt-2 whitespace-pre-wrap">{acceptance.noShowText}</p> : null}
      </details>
      <p className="text-xs text-neutral-500">
        {acceptance.policyVersion ? <>Policy version {acceptance.policyVersion} · </> : null}
        Fingerprint {acceptance.policySha256.slice(0, 12)}
        {acceptance.deviceEvidence ? " · Device details recorded as a one-way hash" : null}
        . This record cannot be edited.
      </p>
    </section>
  );
}

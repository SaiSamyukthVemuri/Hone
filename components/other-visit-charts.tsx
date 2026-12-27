import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { chartName, type VisitChart } from "@/lib/sessions/visit-charts";
import type { Modality } from "@/lib/types/database";

export function OtherVisitCharts({ clientId, appointmentId, others, missing }: {
  clientId: string;
  appointmentId: string;
  others: ReadonlyArray<Pick<VisitChart, "id" | "started_at" | "modality">>;
  missing: ReadonlyArray<Modality>;
}) {
  if (others.length === 0 && missing.length === 0) return null;
  const link = cx("inline-flex min-h-[44px] items-center font-medium", TEXT_LINK_FEEDBACK);
  return (
    <ul data-testid="other-visit-charts" className="flex flex-col text-sm">
      {others.map((chart) => (
        <li key={chart.id} className="flex flex-wrap items-center gap-x-2">
          <span className="text-fg-muted">This visit also has {chartName(chart.modality)}, started <FormattedDateTime iso={chart.started_at} />.</span>
          <Link href={`/clients/${encodeURIComponent(clientId)}/sessions/${encodeURIComponent(chart.id)}`} className={link}>
            Open the {chart.modality} chart
          </Link>
        </li>
      ))}
      {missing.map((modality) => (
        <li key={modality}>
          <Link href={`/clients/${encodeURIComponent(clientId)}/sessions/new?appointment_id=${encodeURIComponent(appointmentId)}`} className={link}>
            Start {chartName(modality)} for this visit
          </Link>
        </li>
      ))}
    </ul>
  );
}

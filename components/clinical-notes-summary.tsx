import { displayArea } from "@/lib/sessions/display-area";
import type { ReactNode } from "react";
import { PROFILE_SIDE_PANEL, PROFILE_TEXT_ACTION, ProfilePanelHeading } from "@/components/profile-panel";
import Link from "next/link";
import type {
  ClinicalNoteKind,
  ClinicalNoteWithAuthor,
} from "@/lib/types/database";
import { authorLabel } from "@/lib/attribution";

type KindSummary = { latest: ClinicalNoteWithAuthor | null; total: number };

const KIND_LABEL: Record<ClinicalNoteKind, string> = {
  consultation: "Consultation notes",
  skin_hair_analysis: "Skin & hair analysis",
};

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function ClinicalNotesSummary({
  clientId,
  consultation,
  skinHair,
  footer,
}: {
  clientId: string;
  consultation: KindSummary;
  skinHair: KindSummary;
  footer?: ReactNode;
}) {
  const rows: Array<{ kind: ClinicalNoteKind; data: KindSummary }> = [
    { kind: "consultation", data: consultation },
    { kind: "skin_hair_analysis", data: skinHair },
  ];

  return (
    <section data-testid="profile-consultation-summary" className={`${PROFILE_SIDE_PANEL} flex flex-col`}>
      <ProfilePanelHeading
        side
        title="Consultation & skin/hair"
        action={
          <Link href={`/clients/${clientId}?tab=notes`} className={PROFILE_TEXT_ACTION}>
            View / edit
          </Link>
        }
      />
      <div className="flex flex-col divide-y divide-line">
        {rows.map(({ kind, data }) => (
          <div key={kind} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                {KIND_LABEL[kind]}
              </span>
              {data.latest && (
                <span className="text-[11px] text-neutral-500">
                  {formatDate(data.latest.occurred_at)}
                  {` · ${authorLabel(data.latest.author_name)}`}
                </span>
              )}
            </div>
            {data.latest ? (
              <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-neutral-800 dark:text-neutral-200">
                {data.latest.body}
              </p>
            ) : (
              <p className="text-sm text-neutral-400">None recorded yet.</p>
            )}
            {kind === "skin_hair_analysis" &&
              data.latest &&
              data.latest.areas.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {data.latest.areas.map((area) => (
                    <span
                      key={area}
                      className="rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                    >
                      {displayArea(area)}
                    </span>
                  ))}
                </div>
              )}
            {data.total > 1 && (
              <span className="text-[11px] text-neutral-500">
                {data.total} entries
              </span>
            )}
          </div>
        ))}
      </div>
      {footer && <div className="mt-3 border-t border-line pt-3">{footer}</div>}
    </section>
  );
}

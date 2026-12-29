import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { COVER_LINK, INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import type { ExemptStudios as Exempt } from "@/lib/admin/platform-fee";
import { LIST } from "../studio-parts";

export function ExemptStudios({ exempt }: { exempt: Exempt }) {
  if (exempt.state === "not_installed") return null;
  return (
    <section aria-label="Exempt from the fee">
      <h2 className="mb-2 text-lg font-semibold">Exempt from the fee</h2>
      {exempt.state === "unreadable" ? <p role="alert" className="text-sm text-danger-fg">The exemptions couldn&apos;t be read. Reload to try again.</p>
        : exempt.studios.length === 0 ? <p className="text-sm text-fg-muted">No studio is exempt.</p> : (
          <ul className={LIST}>
            {exempt.studios.map((s) => (
              <li key={s.studioId} className={cx("relative flex flex-col gap-1 px-4 py-3 text-sm", INTERACTIVE_ROW)}>
                <Link href={`/admin/studios/${s.studioId}`} className={cx("font-medium", COVER_LINK)}>{s.name}</Link>
                <span className="text-fg-muted [overflow-wrap:anywhere]">Since <FormattedDateTime iso={s.since} format="date" />, by {s.actor}. {s.reason}</span>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

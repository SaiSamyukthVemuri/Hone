import Link from "next/link";
import { Notice, SectionHead, StatStrip, TABLE, Tag, TD, TH } from "@/components/admin/kit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { countText } from "@/lib/admin/business/format";
import { TONES, type TextingRow } from "@/lib/admin/texting-list";
import type { TextingRecords } from "@/lib/admin/texting-reads";
import { PauseStudio } from "./texting-controls";

const StudioLink = ({ id, name }: { id: string; name: string }) => <Link href={`/admin/studios/${id}`} className={cx("rounded-sm font-bold hover:underline", FOCUS_RING)}>{name}</Link>;

function countryStat(label: string, rows: TextingRow[]) {
  const ready = rows.filter((row) => row.group === "ready").length;
  return { label, value: String(ready), note: rows.length === 0 ? "No studio has started" : `Of ${countText(rows.length, "studio")} that started` };
}

export function TextingRecordsView({ records }: { records: TextingRecords | null }) {
  if (!records) return <Notice tone="danger" title="The texting state of the studios could not be read.">Nothing is known about it right now. Reload the page to try again.</Notice>;
  const { rows, left } = records;
  const of = (group: TextingRow["group"]) => rows.filter((row) => row.group === group).length;
  return (
    <>
      <StatStrip stats={[
        countryStat("Ready in Canada", rows.filter((row) => row.country === "CA")),
        countryStat("Ready in the United States", rows.filter((row) => row.country === "US")),
        { label: "Waiting", value: String(of("waiting")), note: "For the owner or a carrier", tone: of("waiting") > 0 ? "warn" : "muted" },
        { label: "Problems", value: String(of("trouble")), note: "Stopped, paused or unread", tone: of("trouble") > 0 ? "bad" : "muted" },
      ]} />
      <section aria-label="Studios that started texting" className="mt-8">
        <SectionHead title="Studios that started texting" />
        {left > 0 ? <Notice title={`Only the first ${rows.length} are checked here. ${countText(left, "studio")} more started.`} /> : null}
        {rows.length === 0 ? <EmptyState title="No studio has started texting" description="A studio shows here once it can text from the shared number or its owner sets up its own." /> : (
          <div className="overflow-x-auto">
            <table className={cx(TABLE, "min-w-[60rem]")}>
              <thead><tr>{["Studio", "State", "Number", "Country", "This month", "Failed", "Texts"].map((name) => <th key={name} scope="col" className={TH}>{name}</th>)}</tr></thead>
              <tbody>{rows.map((row) => (
                <tr key={row.studioId} className="align-top">
                  <th scope="row" className={cx(TD, "text-left font-normal")}><StudioLink id={row.studioId} name={row.studio} /></th>
                  <td className={cx(TD, "max-w-xs")}><Tag tone={TONES[row.group]}>{row.label}</Tag>{row.reason ? <span className="block break-words pt-1 text-sm text-fg-muted">{row.reason}</span> : null}</td>
                  <td className={TD}>{row.number ? <>{row.number}<span className="block text-sm text-fg-muted">{row.own ? "Its own number" : "Hone's shared number"}</span></> : <span className="text-fg-muted">None yet</span>}</td>
                  <td className={TD}>{row.place}</td>
                  <td className={TD}>{row.listed ? <span className="text-fg-muted">Not counted</span> : <>{countText(row.use.month, "part")}<span className="block text-sm text-fg-muted">{row.use.today} today, about ${row.use.usd.toFixed(2)} USD</span></>}</td>
                  <td className={TD}>{row.use.failed > 0 ? <span className="font-bold text-danger-fg">{row.use.failed}</span> : 0}</td>
                  <td className={TD}>{row.listed ? <span className="text-fg-muted">With the runbook</span> : <PauseStudio key={String(row.paused)} studioId={row.studioId} studio={row.studio} paused={row.paused} />}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
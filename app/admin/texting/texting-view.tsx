import Link from "next/link";
import type { ReactNode } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import type { SharedTextingOverview, TextingRow } from "@/lib/admin/texting-reads";
import { CanadaSwitch, PauseStudio } from "./texting-controls";

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const CELL = "border-b border-line py-2.5 pr-4 text-left align-top";
const Unread = ({ children }: { children: ReactNode }) => <p role="alert" className="text-sm font-medium text-danger-fg">{children}</p>;

export function TextingView({ canada, rows }: { canada: SharedTextingOverview | null; rows: TextingRow[] | null }) {
  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-3xl font-semibold tracking-tight">Texting</h1>
      <section data-testid="canada-switch" className="flex max-w-prose flex-col gap-3 text-sm">
        <h2 className="text-lg font-medium">{canada ? `Canada is ${canada.isOpen ? "open" : "closed"}` : "Canada"}</h2>
        {canada ? <Canada canada={canada} /> : <Unread>Whether Canada is open could not be read. Reload to try again.</Unread>}
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">Use this month</h2>
        {rows ? <Rows rows={rows} /> : <Unread>The use of the studios could not be read. Reload to try again.</Unread>}
      </section>
    </div>
  );
}

function Canada({ canada: { isOpen, changedAt, studiosIfOpen } }: { canada: SharedTextingOverview }) {
  const studios = count(studiosIfOpen, "studio");
  return (
    <>
      {isOpen ? (
        <>
          <p>New Canadian studios text from Hone&apos;s shared number by themselves once their plan runs. Nobody approves them. A studio that was here before turns its texts on in Settings.</p>
          <p className="font-medium">Stopping ends the texts of {studios} at once. Their emails go on.</p>
        </>
      ) : (
        <>
          <p>No Canadian studio texts from Hone&apos;s shared number, except the one that did before. When you open it, new Canadian studios start by themselves, and studios that are here today stay silent until their owner turns texts on.</p>
          <p className="font-medium">{studiosIfOpen === 0 ? "No studio starts texting when you open it." : `${studios} ${studiosIfOpen === 1 ? "starts" : "start"} texting again when you open it.`}</p>
        </>
      )}
      <CanadaSwitch key={String(isOpen)} open={isOpen} studios={studiosIfOpen} />
      {changedAt ? <p className="text-fg-muted">Last changed <FormattedDateTime iso={changedAt} /></p> : null}
    </>
  );
}

function Rows({ rows }: { rows: TextingRow[] }) {
  if (rows.length === 0) return <p className="text-sm text-fg-muted">No studio texts by itself yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[48rem] border-collapse text-sm">
        <thead><tr>{["Studio", "State", "This month", "Today", "Failed", "Texts"].map((name) => <th key={name} scope="col" className={cx(CELL, "text-xs font-medium text-fg-muted")}>{name}</th>)}</tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.studioId}>
            <th scope="row" className={cx(CELL, "font-medium")}><Link href={`/admin/studios/${row.studioId}`} className={cx("rounded-sm underline underline-offset-2", FOCUS_RING)}>{row.studio}</Link></th>
            <td className={CELL}>{row.listed ? "On Hone's own list" : row.state || "Not texting"}</td>
            <td className={CELL}>{row.listed ? "Not counted" : `${count(row.month, "part")}, about $${row.usd.toFixed(2)} USD`}</td>
            <td className={CELL}>{row.listed ? "Not counted" : row.today}</td>
            <td className={cx(CELL, row.failed > 0 && "font-medium text-danger-fg")}>{row.failed}</td>
            <td className={CELL}>{row.listed ? "With the runbook" : <PauseStudio key={String(row.paused)} studioId={row.studioId} studio={row.studio} paused={row.paused} />}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

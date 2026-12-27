import Link from "next/link";
import type { ReactNode } from "react";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import type { PaidNumberRow, SharedTextingOverview, TextingRow } from "@/lib/admin/texting-reads";
import type { NumberStanding } from "@/lib/sms/paid-numbers";
import { displayTextNumber } from "@/lib/sms/texting-overview";
import { CanadaSwitch, PauseStudio } from "./texting-controls";

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const CELL = "border-b border-line py-2.5 pr-4 text-left align-top";
const Unread = ({ children }: { children: ReactNode }) => <p role="alert" className="text-sm font-medium text-danger-fg">{children}</p>;

const STANDING: Record<NumberStanding, string> = {
  approved: "Approved", waiting: "Waiting for approval", request_not_sent: "Approval form not sent yet", changes_needed: "Changes needed", refused: "Refused",
  suspended: "Suspended", being_given_back: "Being given back", setup_unfinished: "Setup not finished, a number may be bought already",
  no_record: "Billed by Twilio this month, Hone has no number on record. Look in Twilio's Console",
  studio_deleted: "Studio deleted, look in Twilio's Console", unreadable: "Could not be read",
};
const dollars = (usd: number) => `$${usd.toFixed(2)} USD`;

export function TextingView({ canada, rows, numbers }: { canada: SharedTextingOverview | null; rows: TextingRow[] | null; numbers: PaidNumberRow[] | null }) {
  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-3xl font-semibold tracking-tight">Texting</h1>
      <section data-testid="canada-switch" className="flex max-w-prose flex-col gap-3 text-sm">
        <h2 className="text-lg font-medium">{canada ? `Canada is ${canada.isOpen ? "open" : "closed"}` : "Canada"}</h2>
        {canada ? <Canada canada={canada} /> : <Unread>Whether Canada is open could not be read. Reload to try again.</Unread>}
      </section>
      <section data-testid="paid-numbers" className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">Numbers Hone pays for</h2>
        {numbers ? <Numbers numbers={numbers} /> : <Unread>The numbers could not be read. They go on costing money. Reload to try again.</Unread>}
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

function Numbers({ numbers }: { numbers: PaidNumberRow[] }) {
  const unknown = numbers.filter((n) => n.monthUsd === null).length;
  const total = numbers.reduce((sum, n) => sum + (n.monthUsd ?? 0), 0);
  return (
    <>
      <p className="max-w-prose text-sm">
        <span className="font-medium">{count(numbers.length, "studio number")}, about {dollars(total)} a month.</span>
        {unknown > 0 ? ` The price of ${unknown} of them is not known and not in this sum.` : ""} Hone&apos;s shared numbers are not in this list. A number is given back only by hand.
      </p>
      {numbers.length === 0 ? null : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[48rem] border-collapse text-sm">
            <thead><tr>{["Studio", "Number", "Bought", "State", "Price a month"].map((name) => <th key={name} scope="col" className={cx(CELL, "text-xs font-medium text-fg-muted")}>{name}</th>)}</tr></thead>
            <tbody>{numbers.map((n) => (
              <tr key={n.account}>
                <th scope="row" className={cx(CELL, "font-medium")}>{n.studioId ? <Link href={`/admin/studios/${n.studioId}`} className={cx("rounded-sm underline underline-offset-2", FOCUS_RING)}>{n.studio ?? "Studio"}</Link> : `Deleted studio, account ${n.account}`}</th>
                <td className={cx(CELL, "whitespace-nowrap")}>{n.phone ? displayTextNumber(n.phone) : "Not known"}</td>
                <td className={CELL}>{n.boughtAt ? <FormattedDateTime iso={n.boughtAt} /> : "Not known"}</td>
                <td className={CELL}>{n.studioId && n.plan === "no_plan" ? <span className="font-medium text-danger-fg">No plan, still costs money. </span> : null}{n.studioId && n.plan === "unreadable" ? "Plan could not be read. " : null}{STANDING[n.standing]}</td>
                <td className={CELL}>{n.monthUsd === null ? "Not known" : `about ${dollars(n.monthUsd)}`}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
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

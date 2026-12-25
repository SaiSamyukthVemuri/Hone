import type { ReactNode } from "react";
import Link from "next/link";
import { AdminHeader, actionClass, Card, Notice, StatStrip, Tag } from "@/components/admin/kit";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { CONTROLS, seatNote, type ControlKey, type Seats, type StudioPage } from "@/lib/admin/studio-page";
import { ControlPanel } from "./control-panel";
import { PriceWaiting, WaitingOffer } from "./waiting-offer";

const seatStat = (label: string, seats: Seats, note?: string) => ({
  label, value: seats.limit === null ? String(seats.used) : `${seats.used} of ${seats.limit}`, note: note ?? seatNote(seats),
  ...(seats.limit ? { seats: { used: seats.used, limit: seats.limit } } : {}), ...(seats.limit !== null && seats.used > seats.limit ? { tone: "bad" as const } : {}),
});

function wording(page: StudioPage, key: ControlKey) {
  const base = CONTROLS[key];
  if (key === "suspend" && page.closure) return { title: "Give access back", text: "Open sign-ins, booking and reminders again.", action: "Review" };
  if (key === "archive" && page.closure?.kind === "archived") return { title: "Open the archived studio", text: "Its records were kept.", action: "Review" };
  if (key === "pause" && page.pause) return { title: "Resume billing", text: page.pause.state === "paused" ? "Billing is paused now." : "Stripe has not confirmed the last change.", action: "Review" };
  if (key === "delete" && page.deletion) return { title: "Deletion request", text: page.deletion.state === "approved" ? "Approved. Nothing is deleted." : "Waiting for a second approval.", action: "Open" };
  return base;
}

export function StudioView({ page, control, children }: { page: StudioPage; control: ControlKey | null; children?: ReactNode }) {
  const here = "/admin/studios/" + page.id;
  const open = control === "offer" ? null : control;
  const owner = page.practitioners.used > 0 && (page.practitioners.limit === null || page.practitioners.used < page.practitioners.limit) ? "Owner included" : undefined;
  return (
    <>
      <AdminHeader title={page.name} facts={page.facts} actions={<><Tag tone={page.access.tone}>{page.access.label}</Tag><Tag tone={page.billing.tone}>{page.billing.label}</Tag></>} />
      {page.unread.length > 0 ? <Notice tone="danger" title={`Could not read: ${page.unread.join(", ")}`}>These facts show as unknown. Load the page again.</Notice> : null}
      {page.offer ? <WaitingOffer studioId={page.id} offer={page.offer} /> : null}
      {page.priceWaiting ? <PriceWaiting studioId={page.id} /> : null}
      <StatStrip stats={[
        { label: "Current rate", ...page.rate }, { label: "Next renewal", ...page.renewal },
        seatStat("Practitioners", page.practitioners, owner), seatStat("Receptionists", page.receptionists),
      ]} />
      <div className="mt-[1.4375rem] grid items-start gap-[1.3125rem] xl:grid-cols-[minmax(0,623fr)_minmax(0,431fr)]">
        <section aria-label="Studio controls" className="min-w-0 rounded-lg border border-line bg-surface px-4 pb-[1.375rem] pt-[1.1875rem] sm:px-6 xl:h-full">
          <h2 className="pb-[0.8125rem] text-[1.3125rem] font-bold leading-8 tracking-[-0.01em]">Studio controls</h2>
          <ul>
            {(Object.keys(CONTROLS) as ControlKey[]).map((key) => {
              const { title, text, action } = wording(page, key);
              const chosen = open === key;
              return (
                <li key={key} className="flex min-h-[4.8125rem] items-center justify-between gap-4 border-t-2 border-line/70 py-2">
                  <div className="min-w-0"><h3 className="text-base font-bold leading-6">{title}</h3><p className="text-sm leading-6 text-fg-muted">{text}</p></div>
                  <Link href={key === "offer" ? here + "/offer" : `${here}?do=${key}`} scroll={false} prefetch={false} aria-current={chosen ? "true" : undefined}
                    className={cx(actionClass(chosen ? "dark" : "light", "px-3"), "w-[8.125rem] shrink-0", key === "delete" && !chosen && "border-danger-fg/40 text-danger-fg")}>
                    {action}<span className="sr-only">: {title}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
        <section id="review" aria-label={open ? CONTROLS[open].title : "About this studio"} className="min-w-0 rounded-lg border border-line bg-surface px-4 pb-[1.375rem] pt-[1.4375rem] sm:px-6 xl:h-full">
          {open ? <ControlPanel key={open + (page.closure?.id ?? "") + (page.pause?.state ?? "") + (page.deletion?.state ?? "")} page={page} control={open} closeHref={here} /> : <About page={page} />}
        </section>
      </div>
      <div className="mt-[1.375rem] grid gap-4 xl:grid-cols-2">
        <Card title="Payments to Hone">
          {page.payments === null ? <p className="pt-3 text-sm text-danger-fg">Stripe did not answer. Load the page again.</p> : page.payments.length === 0 ? <p className="pt-3 text-sm text-fg-muted">No payment yet.</p> : (
            <ul className="pt-2">{page.payments.map((p) => <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 border-t border-line py-2.5 text-[0.9375rem]"><FormattedDateTime iso={p.at} format="date" /><span className="flex gap-4"><span className="text-sm text-fg-muted">{p.status}</span><span className="admin-mono">{p.text}</span></span></li>)}</ul>
          )}
        </Card>
        <Card title="Needs attention">
          {page.issues.length === 0 ? <p className="pt-3 text-sm text-fg-muted">Nothing is open for this studio.</p> : (
            <ul className="pt-2">{page.issues.map((issue) => <li key={issue.key} className="flex items-center justify-between gap-4 border-t border-line py-2.5"><span className="min-w-0"><span className="block text-[0.9375rem] font-bold leading-6">{issue.title}</span><span className="block text-sm text-fg-muted">{issue.detail}</span></span><Link href={issue.href} className={cx("inline-flex min-h-[44px] items-center rounded-sm text-sm font-bold text-success-fg hover:underline", FOCUS_RING)}>Review<span className="sr-only">: {issue.title}</span></Link></li>)}</ul>
          )}
        </Card>
      </div>
      {children}
    </>
  );
}

function About({ page }: { page: StudioPage }) {
  const rows: [string, ReactNode][] = [
    ["Owner", <>{page.owner.name ?? "Has not joined yet"}<span className="block break-words text-sm font-normal text-fg-muted">{page.owner.email}</span></>],
    ["Last activity", page.lastActivityAt === "unknown" ? "Unknown" : page.lastActivityAt ? <FormattedDateTime iso={page.lastActivityAt} format="date" /> : "None yet"],
    ["Created", <FormattedDateTime key="created" iso={page.createdAt} format="date" />],
    ["Team", page.team.length === 0 ? "Nobody yet" : <ul>{page.team.map((p) => <li key={p.id}>{p.name} <span className="text-sm font-normal text-fg-muted">{p.role === "owner" ? "Owner" : p.role === "receptionist" ? "Receptionist" : "Practitioner"}</span></li>)}</ul>],
    ["Booked visits", page.impact ? String(page.impact.appointments) : "Unknown"],
  ];
  return (
    <>
      <h2 className="pb-3 text-[1.375rem] font-bold leading-8 tracking-[-0.01em]">About this studio</h2>
      {page.closure ? <p className="mb-3 rounded-md bg-warning-surface px-3 py-2 text-sm text-warning-fg">{page.closure.kind === "archived" ? "Archived" : "Suspended"} since <FormattedDateTime iso={page.closure.at} format="date" />. {page.closure.reason}</p> : null}
      <dl>{rows.map(([label, value]) => <div key={label} className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-3 border-t border-line py-2.5 text-[0.9375rem] leading-6"><dt className="text-fg-muted">{label}</dt><dd className="m-0 font-bold">{value}</dd></div>)}</dl>
    </>
  );
}

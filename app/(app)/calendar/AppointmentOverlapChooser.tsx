"use client";

import Link from "next/link";
import type { StudioTimedBlock } from "@/lib/types/database";
import { TIMED_BLOCK_LABEL } from "./calendar-format";
import type { AppointmentWithPractitionerColor } from "@/lib/booking/queries";
import { formatTimeForStudio, type TimeFormat } from "@/lib/booking/tz";
import { useDialogKeyboard } from "@/components/use-dialog-keyboard";
import { Presence } from "@/components/motion/presence";
import { buttonClasses } from "@/components/ui/button";
import { AppointmentStatusMark } from "./AppointmentStatusMark";
import { appointmentDisplayStatus, appointmentStatusTag } from "./appointment-display-status";
import { timeRangeLabel } from "./calendar-format";
import { calendarBlockScopeLabel, type BlockScopeNames } from "@/lib/calendar/block-scope";
import { resolvePractitionerColor } from "@/lib/practitioner-colors";
import { chooserSummaryRows } from "@/lib/calendar/appointment-lanes";

function overlapClientName(a: AppointmentWithPractitionerColor): string {
  return a.client?.name?.trim() || "Client";
}

function WeekPractitionerDot({ appointment }: { appointment: AppointmentWithPractitionerColor }) {
  const name = appointment.practitioner?.display_name?.trim() || (appointment.practitioner_id ? "Practitioner" : "Unassigned");
  return <span role="img" aria-label={name} title={name}
    className={`inline-block h-2 w-2 shrink-0 rounded-full ${resolvePractitionerColor(appointment.practitioner?.color).bg}`} />;
}

export function OverlapSummaryRows({ members, height, tz, timeFormat, showPractitioner = false }: {
  members: ReadonlyArray<AppointmentWithPractitionerColor>; height: number; tz: string; timeFormat: TimeFormat; showPractitioner?: boolean;
}) {
  const rows = chooserSummaryRows(members.length, height);
  if (rows.shown === 0) return <>
    <span className="block font-semibold">{members.length} appointments</span>
    <span className="block tabular-nums">{formatTimeForStudio(new Date(members[0].starts_at), tz, timeFormat)}</span>
  </>;
  return <>
    {members.slice(0, rows.shown).map((m) => {
      const name = overlapClientName(m);
      return (
        <span key={m.id} data-chooser-row="" className="flex h-[14px] items-center gap-1 text-[11px] leading-[14px]">
          {showPractitioner && <WeekPractitionerDot appointment={m} />}
          <span className="hidden shrink-0 tabular-nums opacity-80 @min-[7rem]:inline">{formatTimeForStudio(new Date(m.starts_at), tz, timeFormat)}</span>
          <span className="truncate font-semibold" title={name}>{name}</span>
        </span>
      );
    })}
    {rows.more > 0 && <span className="block h-[14px] text-[11px] font-semibold leading-[14px]">+{rows.more} more</span>}
  </>;
}

export function OverlapAppointmentSummary({ appointment: a, tz, timeFormat, showPractitioner = false }: {
  appointment: AppointmentWithPractitionerColor; tz: string; timeFormat: TimeFormat; showPractitioner?: boolean;
}) {
  const range = timeRangeLabel(
    formatTimeForStudio(new Date(a.starts_at), tz, timeFormat),
    a.ends_at ? formatTimeForStudio(new Date(a.ends_at), tz, timeFormat) : null,
  );
  const status = appointmentDisplayStatus(a.status, a.ends_at);
  const tag = appointmentStatusTag(status);
  const noShow = status === "no_show";
  return <>
    {noShow ? <span className="flex items-center gap-1 text-xs font-semibold"><AppointmentStatusMark status={status} />No-show</span> : null}
    <span className="block whitespace-normal font-semibold">{noShow ? null : <AppointmentStatusMark status={status} className="mr-1 align-[-1px]" />}{showPractitioner && <><WeekPractitionerDot appointment={a} />{" "}</>}{overlapClientName(a)}</span>
    <span className="block text-xs tabular-nums">{range}{tag && !noShow ? ` · ${tag}` : ""}</span>
    {a.practitioner?.display_name?.trim() ? <span className="block text-xs">{a.practitioner.display_name.trim()}</span> : null}
    {a.service?.name?.trim() ? <span className="block text-xs opacity-90">{a.service.name.trim()}</span> : null}
  </>;
}

type BlockChoices = { timedBlocks?: undefined; onSelectBlock?: undefined } | {
  timedBlocks: ReadonlyArray<StudioTimedBlock>;
  onSelectBlock: (block: StudioTimedBlock) => void;
};
type ChooserProps = {
  appointments: ReadonlyArray<AppointmentWithPractitionerColor>;
  tz: string; timeFormat: TimeFormat; returnTo: string;
  blockScopeNames?: BlockScopeNames;
  onClose: () => void;
  onSelect?: (appointment: AppointmentWithPractitionerColor) => void;
} & BlockChoices;

export function AppointmentOverlapChooser(props: ChooserProps) {
  const open = props.appointments.length > 0 || (props.timedBlocks?.length ?? 0) > 0;
  return <Presence open={open}><ChooserDialog {...props} /></Presence>;
}

function ChooserDialog({ appointments, timedBlocks = [], tz, timeFormat, returnTo, onClose, onSelect, onSelectBlock, blockScopeNames }: ChooserProps) {
  const chooserLabel = timedBlocks.length ? "Choose a calendar item" : "Choose an appointment";
  const { panelRef, initialFocusRef } = useDialogKeyboard<HTMLDivElement, HTMLButtonElement>({ open: true, onClose });
  const rowClasses = "block shrink-0 min-h-[44px] min-w-[44px] w-full rounded-lg border border-line px-3 py-3 text-left text-sm hover:border-line-strong hover:bg-surface-sunken focus-visible:outline-2 focus-visible:outline-offset-2";
  return (
    <div role="dialog" aria-modal="true" aria-label={chooserLabel} className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button type="button" aria-label={timedBlocks.length ? "Dismiss calendar item chooser" : "Dismiss appointment chooser"} onClick={onClose}
        data-motion="backdrop" className="absolute inset-0 min-h-[44px] min-w-[44px] bg-black/30" />
      <div ref={panelRef} tabIndex={-1} data-motion="panel" className="relative z-10 flex max-h-[80dvh] w-full max-w-md flex-col gap-3 overflow-y-auto rounded-xl bg-surface p-4 shadow-xl">
        <header className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{chooserLabel}</h2>
          <button ref={initialFocusRef} type="button" onClick={onClose} className={buttonClasses()}>Close</button>
        </header>
        {appointments.map((a) => onSelect ? (
          <button key={a.id} type="button" className={rowClasses} onClick={() => { onClose(); onSelect(a); }}>
            <OverlapAppointmentSummary appointment={a} tz={tz} timeFormat={timeFormat} />
          </button>
        ) : (
          <Link key={a.id} href={`/calendar/${a.id}${returnTo}`} className={rowClasses} onClick={onClose}>
            <OverlapAppointmentSummary appointment={a} tz={tz} timeFormat={timeFormat} />
          </Link>
        ))}
        {onSelectBlock && timedBlocks.map(block => (
          <button key={`block:${block.id}`} type="button" className={rowClasses}
            data-timed-block-id={block.id}
            onClick={() => { onClose(); onSelectBlock(block); }}>
            <span className="block font-semibold">{TIMED_BLOCK_LABEL[block.category] ?? "Unavailable"}</span>
            <span className="block text-xs tabular-nums">{timeRangeLabel(
              formatTimeForStudio(new Date(block.starts_at), tz, timeFormat),
              formatTimeForStudio(new Date(block.ends_at), tz, timeFormat),
            )}</span>
            {blockScopeNames ? <span className="block text-xs" data-block-scope="">{calendarBlockScopeLabel(block.practitioner_id, blockScopeNames)}</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

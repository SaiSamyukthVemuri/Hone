"use client";

import { CalendarOpeningMarker } from "./CalendarOpeningPreview";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { appointmentLanes, calendarCollisionGroups, timedBlockCollisionId, calendarGroupNeedsChooser } from "@/lib/calendar/appointment-lanes";
import type { ServiceMenuItem } from "@/lib/booking/format";
import type { StudioTimedBlock } from "@/lib/types/database";
import type {
  AppointmentWithPractitionerColor,
  RecurringBreakOccurrenceWithRule,
} from "@/lib/booking/queries";
import {
  localTimeString,
  formatTimeForStudio,
  formatClockLabel,
  type TimeFormat,
} from "@/lib/booking/tz";
import {
  NO_SHOW_CARD_CLASS,
  appointmentDisplayStatus,
  appointmentStatusTag,
} from "./appointment-display-status";
import {
  QuickBookDrawer,
  type QuickBookClient,
  type QuickBookDraft,
} from "./QuickBookDrawer";
import { DragActionChooser } from "./DragActionChooser";
import { TimedBlockEditDrawer } from "./TimedBlockEditDrawer";
import { blockPurpose, type BlockPurpose } from "@/lib/calendar/block-purpose";
import { reconcileEditingBlock } from "@/lib/calendar/reconcile-editing-block";
import { QuickBlockDrawer } from "./QuickBlockDrawer";
import { AppointmentPreviewDrawer } from "./AppointmentPreviewDrawer";
import { AppointmentOverlapChooser, OverlapAppointmentSummary, OverlapSummaryRows } from "./AppointmentOverlapChooser";
import { PractitionerTag } from "./PractitionerTag";
import {
  CARD_LINE_PX,
  calendarPractitionerIdentity,
  practitionerRowFits,
} from "@/lib/calendar/practitioner-identity";
import {
  GRID_HEIGHT,
  HOUR_END,
  HOUR_START,
  ROW_HEIGHT_PX,
  ROW_MINUTES,
  VISIBLE_MINUTES,
} from "./calendar-constants";
import { AppointmentStatusMark } from "./AppointmentStatusMark";
import { NowLine } from "./NowLine";
import { calendarBlockScopeLabel, quickBlockScopeFor, type BlockScopeNames } from "@/lib/calendar/block-scope";
import { appointmentCardClasses } from "@/lib/calendar/service-colors";
import {
  displayBlockoutLabel,
  displayRecurringBreakLabel,
  timeRangeLabel,
  TIMED_BLOCK_LABEL,
} from "./calendar-format";

function timeToMinutes(hhmmss: string | null): number | null {
  if (!hhmmss) return null;
  const parts = hhmmss.split(":");
  if (parts.length < 2) return null;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

export const UNENFORCED_NOTE = "Does not block booking";

export type DayAvailability = {
  isOpen: boolean;
  openTime: string | null;
  closeTime: string | null;
};

const TWO_LINE_THRESHOLD_PX = 40;

const CLICK_SNAP_MINUTES = 15;

const DRAG_THRESHOLD_PX = 3;

const MIN_DRAG_DURATION_MINUTES = 15;

const MAX_DRAG_DURATION_MINUTES = 360;

function snapMinutesFloor(n: number): number {
  return Math.floor(n / CLICK_SNAP_MINUTES) * CLICK_SNAP_MINUTES;
}

function snapMinutesCeil(n: number): number {
  return Math.ceil(n / CLICK_SNAP_MINUTES) * CLICK_SNAP_MINUTES;
}

function minutesToHHMM(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

type Props = {
  date: string;
  appts: AppointmentWithPractitionerColor[];
  timedBlocks: StudioTimedBlock[];
  recurringBreaks: RecurringBreakOccurrenceWithRule[];
  blocked: boolean;
  blockedReason?: string | null;
  tz: string;
  timeFormat: TimeFormat;
  isOwner: boolean;
  practitionerCapacityEnabled: boolean;
  currentPractitionerId: string;
  currentPractitionerName: string;
  clients: QuickBookClient[];
  services: ServiceMenuItem[];
  isToday: boolean;
  availability: DayAvailability | null;
  closedDay: boolean;
  returnTo?: string;
  teamColumn?: {
    practitionerId: string | null;
    name: string;
    allowCreate: boolean;
    accentClass?: string;
    workingHours?: DayAvailability | null;
    unenforced?: ReadonlyArray<{ id: string; label: string; starts_at: string; ends_at: string }>;
  };
  blockScopeNames?: BlockScopeNames;
};

type DragState = {
  pointerId: number;
  startY: number;
  currentY: number;
};

export function DayColumn({
  date,
  appts,
  timedBlocks,
  recurringBreaks,
  blocked,
  blockedReason = null,
  tz,
  timeFormat,
  isOwner,
  practitionerCapacityEnabled,
  currentPractitionerId,
  currentPractitionerName,
  clients,
  services,
  isToday,
  availability,
  closedDay,
  returnTo = "",
  teamColumn,
  blockScopeNames,
}: Props) {
  const [overlapIds, setOverlapIds] = useState<string[] | null>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const [columnLayout, setColumnLayout] = useState<{
    finePointer: boolean; anyCoarsePointer: boolean; columnWidth: number | null;
  }>({ finePointer: false, anyCoarsePointer: false, columnWidth: null });
  useEffect(() => {
    const column = columnRef.current;
    if (!column || typeof window.matchMedia !== "function"
      || typeof ResizeObserver === "undefined") return;
    const fine = window.matchMedia("(pointer: fine)");
    const coarse = window.matchMedia("(any-pointer: coarse)");
    if (typeof fine.addEventListener !== "function"
      || typeof coarse.addEventListener !== "function") return;
    const measure = () => {
      const next = { finePointer: fine.matches, anyCoarsePointer: coarse.matches, columnWidth: column.clientWidth };
      setColumnLayout(previous => previous.finePointer === next.finePointer
        && previous.anyCoarsePointer === next.anyCoarsePointer
        && previous.columnWidth === next.columnWidth ? previous : next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    fine.addEventListener("change", measure);
    coarse.addEventListener("change", measure);
    measure();
    return () => {
      observer.disconnect();
      fine.removeEventListener("change", measure);
      coarse.removeEventListener("change", measure);
    };
  }, []);
  const [draft, setDraft] = useState<QuickBookDraft | null>(null);
  const [editingBlock, setEditingBlock] = useState<StudioTimedBlock | null>(null);
  useEffect(() => {
    setEditingBlock((cur) => reconcileEditingBlock(cur, timedBlocks));
  }, [timedBlocks]);
  const [preview, setPreview] = useState<AppointmentWithPractitionerColor | null>(
    null,
  );
  const [chooserDraft, setChooserDraft] = useState<{
    date: string;
    startLocal: string;
    endLocal: string;
    durationMinutes: number;
  } | null>(null);
  const [blockDraft, setBlockDraft] = useState<{
    localDate: string;
    startLocal: string;
    endLocal: string;
  } | null>(null);
  const [, setStatusRevision] = useState(0);

  const gridTopMinutes = HOUR_START * 60;
  const tintRegions: Array<{ top: number; height: number }> = [];
  let workingRegion: { top: number; height: number } | null = null;
  if (availability) {
    if (!availability.isOpen) {
      tintRegions.push({ top: 0, height: GRID_HEIGHT });
    } else {
      const open = timeToMinutes(availability.openTime);
      const close = timeToMinutes(availability.closeTime);
      if (open != null && open > gridTopMinutes) {
        const h = Math.min(GRID_HEIGHT, open - gridTopMinutes);
        if (h > 0) tintRegions.push({ top: 0, height: h });
      }
      if (close != null && close < HOUR_END * 60) {
        const topPx = Math.max(0, close - gridTopMinutes);
        const h = GRID_HEIGHT - topPx;
        if (h > 0) tintRegions.push({ top: topPx, height: h });
      }
    }
  }
  const bandHours = teamColumn?.workingHours !== undefined ? teamColumn.workingHours : availability;
  if (bandHours?.isOpen) {
    const open = timeToMinutes(bandHours.openTime);
    const close = timeToMinutes(bandHours.closeTime);
    if (open != null && close != null) {
      const top = Math.max(0, open - gridTopMinutes);
      const bottom = Math.min(GRID_HEIGHT, close - gridTopMinutes);
      if (bottom > top) workingRegion = { top, height: bottom - top };
    }
  }

  const openDraftAtY = useCallback(
    (y: number) => {
      const minutesFromGridTop = Math.max(0, Math.min(VISIBLE_MINUTES - 1, y));
      const totalMinutes = HOUR_START * 60 + minutesFromGridTop;
      const snapped = snapMinutesFloor(totalMinutes);
      if (snapped < HOUR_START * 60 || snapped >= HOUR_END * 60) return;
      setDraft({ localDate: date, localTime: minutesToHHMM(snapped) });
    },
    [date],
  );

  const openDraftFromDrag = useCallback(
    (rawStartY: number, rawEndY: number) => {
      const startY = Math.min(rawStartY, rawEndY);
      const endY = Math.max(rawStartY, rawEndY);
      const startMinFromTop = Math.max(0, Math.min(VISIBLE_MINUTES, startY));
      const endMinFromTop = Math.max(0, Math.min(VISIBLE_MINUTES, endY));
      const snappedStartTotal = snapMinutesFloor(
        HOUR_START * 60 + startMinFromTop,
      );
      const snappedEndTotal = Math.min(
        HOUR_END * 60,
        snapMinutesCeil(HOUR_START * 60 + endMinFromTop),
      );
      if (
        snappedStartTotal < HOUR_START * 60 ||
        snappedStartTotal >= HOUR_END * 60
      ) {
        return;
      }
      let duration = snappedEndTotal - snappedStartTotal;
      if (duration < MIN_DRAG_DURATION_MINUTES) {
        openDraftAtY(startY);
        return;
      }
      if (duration > MAX_DRAG_DURATION_MINUTES) {
        duration = MAX_DRAG_DURATION_MINUTES;
      }
      if (teamColumn) {
        setDraft({
          localDate: date,
          localTime: minutesToHHMM(snappedStartTotal),
          durationMinutes: duration,
        });
        return;
      }
      setChooserDraft({
        date,
        startLocal: minutesToHHMM(snappedStartTotal),
        endLocal: minutesToHHMM(snappedEndTotal),
        durationMinutes: duration,
      });
    },
    [date, openDraftAtY, teamColumn],
  );

  const renderedAt = Date.now();
  let nextEnd = Infinity;
  const positionedAppointments = appts.flatMap((a) => {
    const start = new Date(a.starts_at);
    const localTime = localTimeString(start, tz);
    const [h, m] = localTime.split(":").map(Number);
    const startMinutesFromGridTop = (h - HOUR_START) * 60 + m;
    if (startMinutesFromGridTop < 0 || startMinutesFromGridTop >= VISIBLE_MINUTES) return [];
    const end = Date.parse(a.ends_at);
    if (end > renderedAt && end < nextEnd) nextEnd = end;
    const top = (startMinutesFromGridTop / ROW_MINUTES) * ROW_HEIGHT_PX;
    const height = Math.max(
      ROW_HEIGHT_PX - 2,
      (a.duration_minutes / ROW_MINUTES) * ROW_HEIGHT_PX - 2,
    );
    return [{ appointment: a, start, top, height }];
  });
  const lanes = appointmentLanes(positionedAppointments.map(({ appointment, top, height }) => ({
    id: appointment.id, top, height,
  })));

  const timedBlockRectangles = timedBlocks.flatMap(block => {
    const start = new Date(block.starts_at);
    const end = new Date(block.ends_at);
    const [h, m] = localTimeString(start, tz).split(":").map(Number);
    const minutes = (h - HOUR_START) * 60 + m;
    if (minutes < 0 || minutes >= VISIBLE_MINUTES) return [];
    const duration = Math.max(5, Math.round((end.getTime() - start.getTime()) / 60_000));
    return [{ id: block.id, top: (minutes / ROW_MINUTES) * ROW_HEIGHT_PX,
      height: Math.max(ROW_HEIGHT_PX - 2, (duration / ROW_MINUTES) * ROW_HEIGHT_PX - 2) }];
  });
  const coarseGroups = calendarCollisionGroups(positionedAppointments.map(({ appointment, top, height }) => ({
    id: appointment.id, top, height,
  })), timedBlockRectangles);
  const chooserGroups = coarseGroups.filter(group => calendarGroupNeedsChooser(group, columnLayout, lanes));
  const chooserIds = new Set(chooserGroups.flatMap(group => group.ids));
  const appointmentsById = new Map(appts.map((a) => [a.id, a]));
  const blocksById = new Map(timedBlocks.map(block => [timedBlockCollisionId(block.id), block]));
  const selectedBlocks = (overlapIds ?? []).flatMap(id => {
    const block = blocksById.get(id);
    return block ? [block] : [];
  });
  const selectedOverlaps = (overlapIds ?? []).flatMap((id) => {
    const a = appointmentsById.get(id);
    return a ? [a] : [];
  });

  return (
    <div
      data-testid="week-day-column"
      data-date={date}
      ref={columnRef}
      className="relative border-l border-neutral-300 dark:border-neutral-700"
      style={{ height: GRID_HEIGHT }}
    >
      {isToday && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 bg-sky-200/60 dark:bg-sky-900/40"
        />
      )}

      {isToday && <NowLine tz={tz} />}

      {tintRegions.map((r, i) => (
        <div
          key={`tint-${i}`}
          aria-hidden
          data-availability-tint=""
          style={{ top: r.top, height: r.height }}
          className="pointer-events-none absolute inset-x-0 z-0 border-y border-neutral-300/60 bg-neutral-200/70 dark:border-neutral-700/50 dark:bg-neutral-800/65"
        />
      ))}

      {teamColumn?.accentClass && workingRegion && (
        <div
          aria-hidden
          data-testid="team-day-working-band"
          style={{ top: workingRegion.top, height: workingRegion.height }}
          className={`pointer-events-none absolute left-0 z-0 w-1.5 ${teamColumn.accentClass}`}
        />
      )}

      {Array.from(
        { length: VISIBLE_MINUTES / ROW_MINUTES },
        (_, i) => i,
      ).map((i) => (
        <div
          key={i}
          style={{
            top: i * ROW_HEIGHT_PX,
            height: ROW_HEIGHT_PX,
          }}
          className={
            "absolute inset-x-0 border-b " +
            (i % 2 === 1
              ? "border-neutral-100/70 dark:border-neutral-800/30"
              : "border-neutral-200/70 dark:border-neutral-800/60")
          }
        />
      ))}

      {(!teamColumn || teamColumn.allowCreate) && (
        <DaySelection
          key={JSON.stringify([date, teamColumn?.practitionerId])}
          date={date}
          teamColumn={teamColumn}
          timeFormat={timeFormat}
          openDraftAtY={openDraftAtY}
          openDraftFromDrag={openDraftFromDrag}
          refreshStatusesIfNeeded={() => {
            const now = Date.now();
            if (now >= nextEnd || now < renderedAt) setStatusRevision(n => n + 1);
          }}
        />
      )}

      {blocked && (
        <div
          aria-label={`Blocked day: ${displayBlockoutLabel(blockedReason)}`}
          className="absolute inset-0 z-[3] dark:bg-stone-900/55"
          style={{
            backgroundColor: "#F4F1EA",
            backgroundImage:
              "repeating-linear-gradient(135deg, transparent 0, transparent 7px, rgba(140, 133, 121, 0.22) 7px, rgba(140, 133, 121, 0.22) 9px)",
          }}
        >
          <div
            className="px-2 pt-2 text-[11px] font-medium uppercase tracking-wider"
            style={{ color: "#3F3F3F" }}
          >
            {displayBlockoutLabel(blockedReason)}
          </div>
        </div>
      )}

      {!closedDay && recurringBreaks.map((occ) => {
        const start = new Date(occ.starts_at);
        const end = new Date(occ.ends_at);
        const localTime = localTimeString(start, tz);
        const dispStart = formatTimeForStudio(start, tz, timeFormat);
        const dispEnd = formatTimeForStudio(end, tz, timeFormat);
        const [h, m] = localTime.split(":").map(Number);
        const startMinutesFromGridTop = (h - HOUR_START) * 60 + m;
        if (
          startMinutesFromGridTop < 0 ||
          startMinutesFromGridTop >= VISIBLE_MINUTES
        ) {
          return null;
        }
        const durationMinutes = Math.max(
          5,
          Math.round((end.getTime() - start.getTime()) / 60_000),
        );
        const top = (startMinutesFromGridTop / ROW_MINUTES) * ROW_HEIGHT_PX;
        const height = Math.max(
          ROW_HEIGHT_PX - 2,
          (durationMinutes / ROW_MINUTES) * ROW_HEIGHT_PX - 2,
        );
        const label = displayRecurringBreakLabel(occ.rule?.label);
        const scope = blockScopeNames ? calendarBlockScopeLabel(occ.practitioner_id, blockScopeNames) : null;
        return (
          <BlockoutCard
            key={occ.id}
            label={label}
            purpose={blockPurpose(occ.rule?.label, { recurring: true })}
            scope={scope}
            title={scope ? `${label} · ${scope}` : label}
            startLocal={dispStart}
            endLocal={dispEnd}
            durationMinutes={durationMinutes}
            top={top}
            height={height}
          />
        );
      })}

      {timedBlocks.map((tb) => {
        if (chooserIds.has(timedBlockCollisionId(tb.id))) return null;
        const start = new Date(tb.starts_at);
        const end = new Date(tb.ends_at);
        const localTime = localTimeString(start, tz);
        const dispStart = formatTimeForStudio(start, tz, timeFormat);
        const dispEnd = formatTimeForStudio(end, tz, timeFormat);
        const [h, m] = localTime.split(":").map(Number);
        const startMinutesFromGridTop = (h - HOUR_START) * 60 + m;
        if (
          startMinutesFromGridTop < 0 ||
          startMinutesFromGridTop >= VISIBLE_MINUTES
        ) {
          return null;
        }
        const durationMinutes = Math.max(
          5,
          Math.round((end.getTime() - start.getTime()) / 60_000),
        );
        const top = (startMinutesFromGridTop / ROW_MINUTES) * ROW_HEIGHT_PX;
        const height = Math.max(
          ROW_HEIGHT_PX - 2,
          (durationMinutes / ROW_MINUTES) * ROW_HEIGHT_PX - 2,
        );
        const label = TIMED_BLOCK_LABEL[tb.category] ?? "Unavailable";
        const scope = blockScopeNames ? calendarBlockScopeLabel(tb.practitioner_id, blockScopeNames) : null;
        const titleNote = [
          tb.private_note ? `${label}: ${tb.private_note}` : label,
          scope,
        ].filter(Boolean).join(" · ");
        return (
          <BlockoutCard
            key={tb.id}
            label={label}
            purpose={blockPurpose(tb.category)}
            scope={scope}
            title={titleNote}
            startLocal={dispStart}
            endLocal={dispEnd}
            durationMinutes={durationMinutes}
            top={top}
            height={height}
            onClick={() => setEditingBlock(tb)}
          />
        );
      })}

      {teamColumn?.unenforced?.map((n) => {
        const start = new Date(n.starts_at);
        const end = new Date(n.ends_at);
        const [h, m] = localTimeString(start, tz).split(":").map(Number);
        const fromTop = (h - HOUR_START) * 60 + m;
        if (fromTop < 0 || fromTop >= VISIBLE_MINUTES) return null;
        const minutes = Math.max(5, Math.round((end.getTime() - start.getTime()) / 60_000));
        const range = `${formatTimeForStudio(start, tz, timeFormat)}–${formatTimeForStudio(end, tz, timeFormat)}`;
        const text = `${n.label} · ${UNENFORCED_NOTE}`;
        return (
          <div
            key={`unenforced-${n.id}`}
            data-testid="team-day-unenforced-block"
            title={`${text} · ${range}`}
            style={{
              top: (fromTop / ROW_MINUTES) * ROW_HEIGHT_PX,
              height: Math.max(ROW_HEIGHT_PX - 2, (minutes / ROW_MINUTES) * ROW_HEIGHT_PX - 2),
            }}
            className="pointer-events-none absolute inset-x-1 z-[4] overflow-hidden rounded-lg border border-dashed border-neutral-500 px-2 py-1 text-[11px] leading-tight text-neutral-800 dark:border-neutral-400 dark:text-neutral-100"
          >
            <div className="truncate font-medium">{text}</div>
            <div className="truncate text-[10px] opacity-80">{range}</div>
          </div>
        );
      })}

      {positionedAppointments.map(({ appointment: a, start, top, height }) => {
        if (chooserIds.has(a.id)) return null;
        const localTime = localTimeString(start, tz);
        const lane = lanes.get(a.id)!;
        const clientName = a.client?.name?.trim() || "Client";
        const serviceName = a.service?.name?.trim() || null;
        const practitionerIdentity = practitionerCapacityEnabled && !teamColumn
          ? calendarPractitionerIdentity(a.practitioner)
          : null;
        const titleParts = [
          clientName,
          practitionerIdentity?.name,
          serviceName,
          localTime,
          `${a.duration_minutes}m`,
        ].filter(Boolean);
        const dispStart = formatTimeForStudio(start, tz, timeFormat);
        const dispEnd = a.ends_at
          ? formatTimeForStudio(new Date(a.ends_at), tz, timeFormat)
          : null;
        const timeRange = timeRangeLabel(dispStart, dispEnd);
        const twoLine = height >= TWO_LINE_THRESHOLD_PX;
        const practitionerRow =
          practitionerIdentity !== null &&
          practitionerRowFits(height, {
            bodyLinePx: CARD_LINE_PX.desktopBody,
            serviceRow: serviceName !== null,
          });
        const ds = appointmentDisplayStatus(a.status, a.ends_at);
        const terminal = ds !== "upcoming";
        const statusTag = appointmentStatusTag(ds);
        const noShow = ds === "no_show";
        const trailingTag = noShow ? null : statusTag;
        return (
          <button
            key={a.id}
            type="button"
            onClick={() => setPreview(a)}
            style={{
              top, height,
              "--appointment-lane-left": `calc(${100 * lane.column / lane.columns}% + 4px)`,
              "--appointment-lane-right": `calc(${100 * (lane.columns - lane.column - 1) / lane.columns}% + 4px)`,
            } as CSSProperties}
            title={[...titleParts, statusTag].filter(Boolean).join(" · ")}
            className={`hidden pointer-fine:block absolute left-1 right-1 pointer-fine:left-[var(--appointment-lane-left)] pointer-fine:right-[var(--appointment-lane-right)] z-10 overflow-hidden rounded-lg text-left border-l-4 ${appointmentCardClasses(a.service)} px-2 py-1 text-[11px] leading-tight shadow-sm transition hover:shadow-lift hover:brightness-[0.97] active:transition-none active:shadow-none active:brightness-95 active:outline-2 active:-outline-offset-2 dark:hover:brightness-110 ${terminal ? "saturate-75" : ""} ${noShow ? NO_SHOW_CARD_CLASS : ""}`}
          >
            {twoLine ? (
              <>
                <div className="flex min-w-0 items-center gap-1 font-semibold">
                  {noShow && <AppointmentStatusMark status={ds} />}
                  {noShow && <span className="shrink-0">No-show ·</span>}
                  <span className="truncate">{clientName}</span>
                </div>
                <div className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tabular-nums opacity-90">
                  {trailingTag && <AppointmentStatusMark status={ds} />}
                  <span className="truncate">
                    {timeRange}
                    {trailingTag ? ` · ${trailingTag}` : ""}
                  </span>
                  {practitionerIdentity && !practitionerRow && (
                    <PractitionerTag
                      identity={practitionerIdentity}
                      className="font-medium"
                    />
                  )}
                </div>

                {practitionerIdentity && practitionerRow && (
                  <PractitionerTag
                    identity={practitionerIdentity}
                    className="text-[10px] font-medium"
                  />
                )}
                {serviceName && (
                  <div className="truncate text-[10px] opacity-90">
                    {serviceName}
                  </div>
                )}
              </>
            ) : (
              <div className="truncate font-semibold">
                <AppointmentStatusMark status={ds} className="mr-1 align-[-2px]" />
                {noShow && "No-show · "}
                {practitionerIdentity && (
                  <span
                    aria-hidden="true"
                    className={`mr-1 inline-block h-2 w-2 rounded-full ring-1 ring-white/70 dark:ring-neutral-900/70 ${practitionerIdentity.swatchClass}`}
                  />
                )}
                {clientName}{" "}
                <span className="font-normal tabular-nums opacity-90">
                  {timeRange}
                  {trailingTag ? ` · ${trailingTag}` : ""}
                </span>
              </div>
            )}
          </button>
        );
      })}

      {chooserGroups.map((group) => {
          if (group.ids.some(id => blocksById.has(id)) && group.ids.length > 1) return (
            <button key={group.ids.join(":")} type="button" style={{ top: group.top, height: group.height }}
              aria-label={`Choose from ${group.ids.length} calendar items`}
              className="absolute inset-x-1 z-10 min-h-[44px] min-w-[44px] active:outline-2 active:-outline-offset-2 overflow-hidden rounded-lg border-l-4 border-neutral-500 bg-neutral-100 px-2 py-1 text-left text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100"
              onClick={(event) => { event.stopPropagation(); setOverlapIds(group.ids); }}>
              <span className="block font-semibold">{group.ids.length} calendar items</span>
            </button>
          );

        const members = group.ids.map((id) => appointmentsById.get(id)!);
        const a = members[0];
        return <button key={group.ids.join(":")} type="button"
          style={{ top: group.top, height: group.height }}
          className={`@container absolute inset-x-1 z-10 min-h-[44px] min-w-[44px] active:outline-2 active:-outline-offset-2 overflow-hidden rounded-lg border-l-4 px-2 py-1 text-left text-xs ${members.length === 1 ? appointmentCardClasses(a.service) : "border-neutral-500 bg-neutral-100 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100"} ${members.length === 1 && appointmentDisplayStatus(a.status, a.ends_at) !== "upcoming" ? "saturate-75" : ""} ${members.length === 1 && appointmentDisplayStatus(a.status, a.ends_at) === "no_show" ? NO_SHOW_CARD_CLASS : ""}`}
          aria-label={members.length > 1 ? `Choose from ${members.length} appointments` : undefined}
          onClick={(event) => {
            event.stopPropagation();
            if (members.length === 1) setPreview(a);
            else setOverlapIds(group.ids);
          }}>
          {members.length === 1 ? <OverlapAppointmentSummary showPractitioner={practitionerCapacityEnabled && !teamColumn} appointment={a} tz={tz} timeFormat={timeFormat} /> : <OverlapSummaryRows members={members} height={group.height} showPractitioner={practitionerCapacityEnabled && !teamColumn} tz={tz} timeFormat={timeFormat} />}
        </button>;
      })}
      <AppointmentOverlapChooser blockScopeNames={blockScopeNames} timedBlocks={selectedBlocks} onSelectBlock={(block) => setEditingBlock(block)} appointments={selectedOverlaps} tz={tz} timeFormat={timeFormat} returnTo={returnTo}
        onClose={() => setOverlapIds(null)} onSelect={(a) => setPreview(a)} />

      <QuickBookDrawer
        open={draft !== null}
        draft={draft}
        clients={clients}
        services={services}
        studioTimezone={tz}
        timeFormat={timeFormat}
        practitionerCapacityEnabled={practitionerCapacityEnabled}
        isOwner={isOwner}
        currentPractitionerId={currentPractitionerId}
        currentPractitionerName={currentPractitionerName}
        preferredPractitionerId={teamColumn?.practitionerId ?? undefined}
        onClose={() => setDraft(null)}
      />

      <DragActionChooser
        open={chooserDraft !== null}
        timeFormat={timeFormat}
        draft={
          chooserDraft != null
            ? {
                localDate: chooserDraft.date,
                startLocal: chooserDraft.startLocal,
                endLocal: chooserDraft.endLocal,
              }
            : null
        }
        onCancel={() => setChooserDraft(null)}
        onBook={() => {
          if (!chooserDraft) return;
          setDraft({
            localDate: chooserDraft.date,
            localTime: chooserDraft.startLocal,
            durationMinutes: chooserDraft.durationMinutes,
          });
          setChooserDraft(null);
        }}
        onBlock={() => {
          if (!chooserDraft) return;
          setBlockDraft({
            localDate: chooserDraft.date,
            startLocal: chooserDraft.startLocal,
            endLocal: chooserDraft.endLocal,
          });
          setChooserDraft(null);
        }}
      />

      <QuickBlockDrawer
        open={blockDraft !== null}
        draft={blockDraft}
        studioTimezone={tz}
        onClose={() => setBlockDraft(null)}

        scope={quickBlockScopeFor({ names: blockScopeNames, isOwner, currentPractitionerId, currentPractitionerName })}
      />

      <TimedBlockEditDrawer
        block={editingBlock}
        blockScopeNames={blockScopeNames}
        isOwner={isOwner}
        studioTimezone={tz}
        timeFormat={timeFormat}
        onClose={() => setEditingBlock(null)}
      />

      <AppointmentPreviewDrawer
        appointment={preview}
        studioTimezone={tz}
        timeFormat={timeFormat}
        returnTo={returnTo}
        onClose={() => setPreview(null)}
      />
    </div>
  );
}

function DaySelection({
  date,
  teamColumn,
  timeFormat,
  openDraftAtY,
  openDraftFromDrag,
  refreshStatusesIfNeeded,
}: Pick<Props, "date" | "teamColumn" | "timeFormat"> & {
  openDraftAtY: (y: number) => void;
  openDraftFromDrag: (startY: number, endY: number) => void;
  refreshStatusesIfNeeded: () => void;
}) {
  const [dragState, setDragState] = useState<DragState | null>(null);

  function updateDrag(next: DragState | null) {
    refreshStatusesIfNeeded();
    setDragState(next);
  }

  function pointerLocalY(e: React.PointerEvent<HTMLButtonElement>) {
    return e.clientY - e.currentTarget.getBoundingClientRect().top;
  }

  function handlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (e.pointerType !== "mouse") return;
    if (e.button !== 0) return;
    const y = pointerLocalY(e);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
    }
    updateDrag({ pointerId: e.pointerId, startY: y, currentY: y });
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    const y = pointerLocalY(e);
    const { startY } = dragState;
    const currentY = Math.abs(y - startY) < DRAG_THRESHOLD_PX
      ? startY
      : y < startY ? snapMinutesFloor(y) : snapMinutesCeil(y);
    if (currentY === dragState.currentY) {
      refreshStatusesIfNeeded();
      return;
    }
    updateDrag({ ...dragState, currentY });
  }

  function handlePointerUp(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    const finalY = pointerLocalY(e);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
    }
    const startY = dragState.startY;
    updateDrag(null);
    const distance = Math.abs(finalY - startY);
    if (distance < DRAG_THRESHOLD_PX) {
      openDraftAtY(startY);
      return;
    }
    openDraftFromDrag(startY, finalY);
  }

  function handlePointerCancel(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    updateDrag(null);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (dragState) {
      if (e.key === "Escape") {
        updateDrag(null);
        if (e.currentTarget.hasPointerCapture?.(dragState.pointerId)) {
          e.currentTarget.releasePointerCapture(dragState.pointerId);
        }
      }
      return;
    }
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    openDraftAtY(0);
  }

  const overlay = (() => {
    if (!dragState) return null;
    const a = Math.min(dragState.startY, dragState.currentY);
    const b = Math.max(dragState.startY, dragState.currentY);
    if (b - a < DRAG_THRESHOLD_PX) {
      const top = snapMinutesFloor(Math.max(0, Math.min(VISIBLE_MINUTES - 1, dragState.startY)));
      return { top, height: CLICK_SNAP_MINUTES, startLabel: minutesToHHMM(HOUR_START * 60 + top), endLabel: null, durationMinutes: 0 };
    }
    const startMin = Math.max(0, Math.min(VISIBLE_MINUTES, a));
    const endMin = Math.max(0, Math.min(VISIBLE_MINUTES, b));
    const snappedStart = snapMinutesFloor(HOUR_START * 60 + startMin);
    const snappedEnd = Math.min(
      HOUR_END * 60,
      snapMinutesCeil(HOUR_START * 60 + endMin),
    );
    const top = (snappedStart - HOUR_START * 60) * (ROW_HEIGHT_PX / ROW_MINUTES);
    const height =
      (snappedEnd - snappedStart) * (ROW_HEIGHT_PX / ROW_MINUTES);
    return {
      top,
      height,
      startLabel: minutesToHHMM(snappedStart),
      endLabel: minutesToHHMM(snappedEnd),
      durationMinutes: snappedEnd - snappedStart,
    };
  })();

  return (
    <>
      <button
        type="button"
        aria-label={teamColumn ? `Open quick-book draft for ${teamColumn.name} on ${date}` : `Open quick-book draft for ${date}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onKeyDown={handleKeyDown}
        onDragStart={(e) => e.preventDefault()}
        style={{
          touchAction: "manipulation",
        }}
        className="absolute inset-0 z-0 cursor-pointer active:cursor-ns-resize select-none rounded-none outline-none transition-colors hover:bg-sky-100/40 focus-visible:bg-sky-100/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-300 dark:hover:bg-sky-900/20 dark:focus-visible:bg-sky-900/20 dark:focus-visible:ring-sky-700"
      />

      <button
        type="button"
        aria-label={teamColumn ? `Book ${teamColumn.name} on ${date}` : `Book on ${date}`}
        onClick={() => openDraftAtY(0)}
        className="absolute left-1 top-1 z-[7] hidden h-11 min-w-11 items-center justify-center rounded-md border border-neutral-300 bg-white/95 px-1.5 text-xs font-semibold text-neutral-700 shadow-sm [@media(pointer:coarse)]:flex dark:border-neutral-700 dark:bg-neutral-900/95 dark:text-neutral-200"
      >
        +
      </button>

      <CalendarOpeningMarker date={date} practitionerId={teamColumn?.practitionerId} timeFormat={timeFormat} />

      {overlay && (
        <div
          aria-hidden
          style={{ top: overlay.top, height: overlay.height }}
          className="pointer-events-none absolute inset-x-1 z-[6] flex items-start rounded-sm bg-neutral-200/90 px-1 text-[11px] font-medium leading-[15px] text-fg ring-1 ring-inset ring-fg-muted dark:bg-neutral-800/90"
        >
          <span className="truncate tabular-nums">
            {formatClockLabel(overlay.startLabel, timeFormat)}
            {overlay.endLabel && <> to {formatClockLabel(overlay.endLabel, timeFormat)} <span className="ml-1.5">{overlay.durationMinutes} min</span></>}
          </span>
        </div>
      )}
    </>
  );
}

function BlockoutCard({
  label,
  purpose,
  scope = null,
  title,
  startLocal,
  endLocal,
  durationMinutes,
  top,
  height,
  onClick,
}: {
  label: string;
  purpose?: BlockPurpose;
  scope?: string | null;
  title: string;
  startLocal: string;
  endLocal: string;
  durationMinutes: number;
  top: number;
  height: number;
  onClick?: () => void;
}) {
  const twoLine = height >= TWO_LINE_THRESHOLD_PX;
  const interactive = onClick
    ? {
        role: "button" as const,
        tabIndex: 0,
        onClick: (e: React.MouseEvent) => {
          e.stopPropagation();
          onClick();
        },
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            onClick();
          }
        },
      }
    : {};
  return (
    <div
      title={title}
      {...interactive}
      data-block-purpose={purpose?.group}
      style={{
        top,
        height,
        ...(purpose ? { borderLeftColor: purpose.accent } : {}),
        backgroundColor: "#F4F1EA",
        backgroundImage:
          "repeating-linear-gradient(135deg, transparent 0, transparent 6px, rgba(140, 133, 121, 0.18) 6px, rgba(140, 133, 121, 0.18) 8px)",
      }}
      className={
        "absolute inset-x-1 z-[5] overflow-hidden rounded-lg border border-[#C9C4B6] border-l-[3px] border-l-[#8C8579] px-2 py-1 text-[11px] leading-tight dark:border-stone-700 dark:border-l-stone-500 dark:bg-stone-800/80 dark:text-stone-200" +
        (onClick
          ? " min-h-[44px] min-w-[44px] cursor-pointer hover:border-[#8C8579] focus:outline-none focus:ring-2 focus:ring-sky-500"
          : "")
      }
    >
      <div style={{ color: "#3F3F3F" }}>
        {twoLine ? (
          <>
            <div className="truncate font-medium">
              {purpose && <span aria-hidden="true" className="mr-1">{purpose.glyph}</span>}{label}
              {scope && <span data-block-scope="" className="font-normal"> · {scope}</span>}
            </div>
            <div className="truncate text-[10px] opacity-80">
              {startLocal}–{endLocal} · {durationMinutes}m
            </div>
          </>
        ) : (
          <div className="truncate font-medium">
            {purpose && <span aria-hidden="true" className="mr-1">{purpose.glyph}</span>}{label}
            {scope && <span data-block-scope="" className="font-normal"> · {scope}</span>}{" "}
            <span className="opacity-90">· {startLocal}–{endLocal}</span>
          </div>
        )}
      </div>
    </div>
  );
}

"use client";

// Single-day column for the calendar week view.
//
// Extracted from the inline definition that previously lived in
// app/(app)/calendar/page.tsx so empty-cell click handling can run
// client-side without making the entire page client-rendered. The
// rendering logic for blockouts, appointments, and the day grid
// is byte-equivalent to the pre-extraction version, only the
// surrounding wrapper added an absolute-positioned click overlay
// at z-0 (below the z-[5] blockouts and z-10 appointment Links)
// so clicks land on event cards first and only fall through to
// the overlay on truly empty space.

import { CalendarOpeningMarker } from "./CalendarOpeningPreview";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { appointmentLanes, calendarCollisionGroups, timedBlockCollisionId, calendarGroupNeedsChooser } from "@/lib/calendar/appointment-lanes";
import type { Service, StudioTimedBlock } from "@/lib/types/database";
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
// Grid constants live in a plain (non-"use client") module. The server
// component calendar/page.tsx must import them from there, NOT from this
// client module: a client-module value imported by a Server Component
// becomes a client-reference proxy, not the real number, which silently
// broke the rail's hour loop. This client component imports them too so
// there is a single source of truth.
import {
  GRID_HEIGHT,
  HOUR_END,
  HOUR_START,
  ROW_HEIGHT_PX,
  ROW_MINUTES,
  VISIBLE_MINUTES,
} from "./calendar-constants";
import { NowLine } from "./NowLine";
import { calendarBlockScopeLabel, quickBlockScopeFor, type BlockScopeNames } from "@/lib/calendar/block-scope";
import { appointmentCardClasses } from "@/lib/calendar/service-colors";
import {
  displayBlockoutLabel,
  displayRecurringBreakLabel,
  timeRangeLabel,
  TIMED_BLOCK_LABEL,
} from "./calendar-format";

// Day-of-week labels + the "Mon · May 26" / "8 AM" formatters live in
// ./calendar-format (also a plain, non-"use client" module) for the same
// server/client-boundary reason. The block/break label helpers
// (TIMED_BLOCK_LABEL, displayRecurringBreakLabel) also live there now so the
// server-rendered month view resolves the same labels this week view shows.

// Appointment-card FILL colors are keyed off SERVICE, not practitioner. See
// lib/calendar/service-colors.ts. HON-48: on a team calendar (practitioner
// capacity on) each card also names its practitioner beside a swatch in the
// practitioner's configured color; see lib/calendar/practitioner-identity.ts.

// "HH:MM:SS" (studio-local availability time) → minutes from midnight,
// or null when unparseable. Visual-only: used to position the neutral
// availability tint. Never feeds booking math.
function timeToMinutes(hhmmss: string | null): number | null {
  if (!hhmmss) return null;
  const parts = hhmmss.split(":");
  if (parts.length < 2) return null;
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

// HON-48: the words on a practitioner's own block or break that booking does
// not apply (capacity off). Plain language, no internal vocabulary (LAW 7).
export const UNENFORCED_NOTE = "Does not block booking";

// Read-only shared availability for this date, including date overrides.
// `null` means absent or differing practitioner hours: render no tint rather
// than fabricating a shared closed/open state. Booking authority is separate.
export type DayAvailability = {
  isOpen: boolean;
  openTime: string | null; // "HH:MM:SS"
  closeTime: string | null;
};

// PR #10 idiom: blockouts use a 40px height threshold to choose
// between two-line and one-line layouts. Same threshold applied
// here so the BlockoutCard render is byte-identical to the
// previously-inline version.
const TWO_LINE_THRESHOLD_PX = 40;

// Snaps an arbitrary minute-of-day to the same 15-minute grid the
// public booking flow uses (SLOT_GRANULARITY_MINUTES in
// lib/booking/slots.ts). Used for both bare-click time and the
// drag-selection start/end times so the value the drawer receives is
// always a 15-min multiple.
const CLICK_SNAP_MINUTES = 15;

// Pixel distance (== minutes here, since 1 px = 1 minute) below which
// a pointer-down → pointer-up gesture is treated as a bare click
// rather than a drag. Keeps an accidental 1-2 px wiggle on touchpad
// from creating a sliver-duration draft.
const DRAG_THRESHOLD_PX = 3;

// Minimum drag duration in minutes. A drag that snaps to a smaller
// range collapses to the bare-click flow so single-click semantics
// are preserved when the practitioner barely moved.
const MIN_DRAG_DURATION_MINUTES = 15;

// Maximum drag duration in minutes. Mirrors the booking action's
// duration_minutes_override cap so the drawer never opens with a
// value the server will reject; the practitioner can still type a
// shorter or longer value (within the same bounds) in the override
// field before saving.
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
  // Reason for a full-day blockout on this date, shown on the overlay instead
  // of the generic "Blocked" when present. null/absent → "Blocked" fallback.
  blockedReason?: string | null;
  tz: string;
  // Migration 0109: studio 12h/24h display preference. Applies to visible time
  // LABELS only; grid positioning + drag-create machine values stay 24h.
  timeFormat: TimeFormat;
  // PR C: whether the current practitioner is a studio owner. Owners can edit /
  // delete timed blocks from the calendar; non-owners get a read-only panel.
  isOwner: boolean;
  // Part 4 Item 6: forwarded to QuickBookDrawer's owner practitioner selector.
  practitionerCapacityEnabled: boolean;
  currentPractitionerId: string;
  currentPractitionerName: string;
  clients: QuickBookClient[];
  services: Service[];
  // Calendar Readability Repair: read-only visual context. Neither
  // affects booking: empty-slot clicks still open the drawer at any
  // time in the visible range, exactly as before.
  isToday: boolean;
  availability: DayAvailability | null;
  // True when this date resolves to closed (override-aware, same precedence
  // as public booking). Display-only: used to hide auto-materialized
  // recurring breaks on closed dates. Does not affect booking or data.
  closedDay: boolean;
  // Query string (e.g. "?view=week&week=2026-07-06") appended to each
  // appointment-detail link so the detail page's back link returns the
  // practitioner to this view/date. Always internal to /calendar; "" = none.
  returnTo?: string;
  // HON-48 team day view: this column belongs to ONE practitioner. Its header
  // names them, so cards drop the in-card practitioner tag; a new booking
  // starts on this practitioner; and a drag books directly, because a quick
  // block is studio-wide and would land in every column. `allowCreate` false
  // (a member viewing a colleague's column) renders no create control: a
  // member's booking is always their own, so it would land elsewhere.
  teamColumn?: {
    practitionerId: string | null;
    name: string;
    allowCreate: boolean;
    // HON-48 (Sam, 4 Dec): the practitioner's identity colour (a palette bg
    // class, lib/practitioner-colors.ts). Drawn as a band over this column's
    // working hours, so working time reads apart from the neutral unavailable
    // tint. Identity only: it never means available-to-book or a status.
    accentClass?: string;
    // HON-48 (Sam, 4 Dec): the practitioner's OWN hours, for the band. With
    // capacity off they can differ from `availability` (the window booking
    // uses, which keeps the tint). Absent: the band follows `availability`.
    workingHours?: DayAvailability | null;
    // Capacity off: this practitioner's own blocks and breaks, which booking
    // does not apply. Drawn as outlined, non-blocking notes, never as
    // unavailable time, and they never cover the create control.
    unenforced?: ReadonlyArray<{ id: string; label: string; starts_at: string; ends_at: string }>;
  };
  // BLOCK-SCOPE F3: under practitioner capacity, active practitioner names so
  // every block and break says whether it closes time for all practitioners or
  // only one. Absent (capacity off, one studio timeline): no scope label.
  blockScopeNames?: BlockScopeNames;
};

// Drag-selection state. `pointerId` matches the in-flight pointer so a
// multi-touch start cannot interleave; `startY` is the pointer-down Y
// in grid pixels (column-local), `currentY` updates on every move so
// the translucent overlay re-renders. `null` means no drag is in
// progress.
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
  // PR C: the timed block whose edit/detail drawer is open (null = closed).
  const [editingBlock, setEditingBlock] = useState<StudioTimedBlock | null>(null);
  // HON-48: a refresh that brings in a colleague's change to the open block
  // replaces the drawer's copy (or closes it if the block is gone).
  useEffect(() => {
    setEditingBlock((cur) => reconcileEditingBlock(cur, timedBlocks));
  }, [timedBlocks]);
  // PR C-lite: the appointment whose in-context preview drawer is open. Holds
  // the appointment object already in this column's props, no new query.
  const [preview, setPreview] = useState<AppointmentWithPractitionerColor | null>(
    null,
  );
  // PR #139. Drag-created drafts route through a chooser ("Book
  // appointment" vs "Block time") instead of opening the quick-book
  // drawer immediately. chooserDraft holds the dragged range while
  // the chooser is up; blockDraft is set when the practitioner picks
  // Block time. Bare clicks (no drag duration) skip the chooser and
  // open the quick-book drawer directly via setDraft above.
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
  const [dragState, setDragState] = useState<DragState | null>(null);
  // The empty-cell button. Used to compute pointer-local Y in a way
  // that survives the pointer drifting outside the button (with
  // pointer capture). The ref is set on the button below.
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  // Neutral availability tint regions (visual guidance only; gray, never
  // a status color). A closed weekday tints the whole grid; an open day
  // tints only the out-of-hours portions (before open, after close),
  // leaving the working window clear so it reads as clickable. `null`
  // availability → no tint.
  const gridTopMinutes = HOUR_START * 60;
  const tintRegions: Array<{ top: number; height: number }> = [];
  // HON-48: the working window itself, for a team column's colour band. Only
  // configured hours draw one: null availability ("Hours not set") or a day
  // off draws none, so the band never claims hours nobody set.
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
  // The band marks the practitioner's own hours (HON-48), which with capacity
  // off can differ from the booking window the tint above follows.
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

  // Compute pointer-local Y in column-grid pixels (1 px = 1 minute).
  // Reads the button's current bounding rect each call so the value
  // stays correct after scrolling or window resize.
  const pointerLocalY = useCallback((clientY: number): number => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    return clientY - rect.top;
  }, []);

  // Open the drawer for a bare click at the snapped time. Preserves
  // the pre-drag single-click behaviour; never sends a duration so
  // the drawer flows through the standard slot picker.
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

  // Open the drawer with a drag-selected range. Snaps the start down
  // and the end up so the dragged range never shrinks below the
  // practitioner's intent; clamps the start to HOUR_START..HOUR_END
  // and the end to HOUR_END; caps duration to MAX_DRAG_DURATION; and
  // falls through to the bare-click path when the resulting duration
  // is below MIN_DRAG_DURATION (a tiny wiggle stays a click).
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
        // Collapsed too small to count as a drag; treat as a click at
        // the start point.
        openDraftAtY(startY);
        return;
      }
      if (duration > MAX_DRAG_DURATION_MINUTES) {
        duration = MAX_DRAG_DURATION_MINUTES;
      }
      // HON-48: a team column books directly (see Props.teamColumn).
      if (teamColumn) {
        setDraft({
          localDate: date,
          localTime: minutesToHHMM(snappedStartTotal),
          durationMinutes: duration,
        });
        return;
      }
      // PR #139. Drag-created drafts open the chooser; the
      // practitioner then decides Book vs Block. Bare clicks
      // (openDraftAtY above) still bypass the chooser.
      setChooserDraft({
        date,
        startLocal: minutesToHHMM(snappedStartTotal),
        endLocal: minutesToHHMM(snappedEndTotal),
        durationMinutes: duration,
      });
    },
    [date, openDraftAtY, teamColumn],
  );

  function handlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    // PR #228: MOUSE-ONLY. On touch devices (Chloe's iPhone/iPad)
    // the old behavior turned every scroll-flick over the grid into
    // a drag-create and every stray tap into the booking drawer.
    // Touch/pen pointers are ignored entirely here; touch devices
    // create appointments through the explicit per-day "+ Book"
    // button below instead. Left mouse button only.
    if (e.pointerType !== "mouse") return;
    if (e.button !== 0) return;
    const y = pointerLocalY(e.clientY);
    // Capture the pointer so subsequent moves/up still fire on this
    // element even if the cursor drifts outside the column.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // setPointerCapture can throw in some test envs; the drag still
      // works without capture, the overlay just stops updating if the
      // cursor leaves the column.
    }
    setDragState({ pointerId: e.pointerId, startY: y, currentY: y });
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    const y = pointerLocalY(e.clientY);
    setDragState({ ...dragState, currentY: y });
  }

  function handlePointerUp(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    const finalY = pointerLocalY(e.clientY);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // releasePointerCapture can throw if capture was never set.
    }
    const startY = dragState.startY;
    setDragState(null);
    const distance = Math.abs(finalY - startY);
    if (distance < DRAG_THRESHOLD_PX) {
      // Bare click: keep the pre-drag semantics. Open the drawer at
      // the snapped time, no duration; standard slot flow runs.
      openDraftAtY(startY);
      return;
    }
    openDraftFromDrag(startY, finalY);
  }

  function handlePointerCancel(e: React.PointerEvent<HTMLButtonElement>) {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    setDragState(null);
  }

  // Keyboard activation: Enter / Space mimic a click at the top of
  // the visible range, matching the pre-drag fallback. Pointer events
  // do not handle keyboard, so this path is the only way a keyboard
  // user opens the drawer.
  function handleKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    openDraftAtY(0);
  }

  // Reset drag state if the parent re-renders into a new date/key, so
  // a drag in flight on the previous render does not leak into the
  // next. (DayColumn keys by date so this is mostly defensive.)
  useEffect(() => {
    return () => {
      setDragState(null);
    };
  }, [date]);

  // Live drag-overlay geometry, computed only while a drag is in
  // flight. Snaps start down and end up to 15-min boundaries so the
  // overlay matches what the drawer will receive on release.
  const overlay = (() => {
    if (!dragState) return null;
    const a = Math.min(dragState.startY, dragState.currentY);
    const b = Math.max(dragState.startY, dragState.currentY);
    if (Math.abs(b - a) < DRAG_THRESHOLD_PX) return null;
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

  // Horizontal layout uses the actual rendered rectangles, not booking
  // availability or UTC intervals. Retain the original object and vertical
  // geometry, including the existing short-card minimum height.
  const positionedAppointments = appts.flatMap((a) => {
    const start = new Date(a.starts_at);
    const localTime = localTimeString(start, tz); // 24h, positioning only
    const [h, m] = localTime.split(":").map(Number);
    const startMinutesFromGridTop = (h - HOUR_START) * 60 + m;
    if (startMinutesFromGridTop < 0 || startMinutesFromGridTop >= VISIBLE_MINUTES) return [];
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
      // Test hook for the Sunday-start invariant: binds this column's rendered
      // appointments to the LOCAL DATE they belong to. A week whose grid starts
      // Sunday but whose query still starts Monday looks perfectly normal,
      // the Sunday column simply renders empty, so the browser needs to assert
      // "this exact date's column holds this appointment", not just that a
      // header says "Sun".
      data-testid="week-day-column"
      data-date={date}
      ref={columnRef}
      className="relative border-l border-neutral-300 dark:border-neutral-700"
      style={{ height: GRID_HEIGHT }}
    >
      {/* Today's column gets a faint cool (sky) wash, Google-style, so the
          current day is easy to spot at a glance and reads as distinct from
          the neutral-gray "unavailable" tint. Sits at the very bottom so the
          availability tint and events read on top. pointer-events-none;
          never blocks clicks; no ring / badge / extra height. */}
      {isToday && (
        <div
          aria-hidden
          // PR #194 (Chloe iPad feedback): stronger wash than the
          // original sky-50/70, which washed out entirely on iPad
          // brightness/color profiles. Events still read on top.
          className="pointer-events-none absolute inset-0 z-0 bg-sky-200/60 dark:bg-sky-900/40"
        />
      )}

      {/* Horizontal "Now" line. Rendered only on today's column so
          past/future columns never see it. Its position is computed
          in the same studio timezone the grid uses; the line hides
          when the current time falls outside HOUR_START..HOUR_END.
          Updates every minute via a small client interval. */}
      {isToday && <NowLine tz={tz} />}

      {/* Neutral availability tint (visual guidance only). The closed /
          out-of-hours regions get a clearer-but-calm gray fill with a hairline
          edge so the OPEN working window reads at a glance (Chloe pilot
          feedback: the prior near-white gray was too subtle). Still neutral
          (never a status color) and pointer-events-none so the empty-slot
          click overlay below still receives clicks everywhere in the visible
          range: booking behavior is unchanged. */}
      {tintRegions.map((r, i) => (
        <div
          key={`tint-${i}`}
          aria-hidden
          data-availability-tint=""
          style={{ top: r.top, height: r.height }}
          className="pointer-events-none absolute inset-x-0 z-0 border-y border-neutral-300/60 bg-neutral-200/70 dark:border-neutral-700/50 dark:bg-neutral-800/65"
        />
      ))}

      {/* HON-48 team column: the practitioner's working hours as a narrow band
          in their own colour along the column's left edge, under the cards.
          With several columns side by side each one reads as that person's,
          and working time is marked in colour while unavailable time keeps the
          neutral tint above. Decorative only (aria-hidden, no pointer events);
          the header states the hours in text. */}
      {teamColumn?.accentClass && workingRegion && (
        <div
          aria-hidden
          data-testid="team-day-working-band"
          style={{ top: workingRegion.top, height: workingRegion.height }}
          className={`pointer-events-none absolute left-0 z-0 w-1.5 ${teamColumn.accentClass}`}
        />
      )}

      {/* Hour / half-hour grid lines: soft and low-contrast (Google-like).
          Hour boundaries (even rows) are faintly visible; the :30 lines are
          nearly invisible. */}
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

      {/* Empty-cell pointer + keyboard overlay. Sits at z-0, beneath
          every event card so it ONLY receives pointer events on
          transparent empty space. Single-click semantics are
          preserved: a pointer-down → pointer-up with sub-threshold
          movement opens the drawer at the snapped time with no
          duration (standard slot picker). A drag opens the drawer
          with a duration so the drag-to-create flow auto-enables the
          override path and pre-fills the time range. Keyboard users
          activate via Enter/Space (opens at the top of the visible
          range, same as the pre-drag fallback). */}
      {(!teamColumn || teamColumn.allowCreate) && (<>
      <button
        ref={buttonRef}
        type="button"
        aria-label={teamColumn ? `Open quick-book draft for ${teamColumn.name} on ${date}` : `Open quick-book draft for ${date}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onKeyDown={handleKeyDown}
        // Disable native browser drag image when the practitioner
        // drags inside the cell; we run our own drag-selection model
        // and don't want the cursor to switch to the no-drop sigil.
        onDragStart={(e) => e.preventDefault()}
        style={{
          // PR #228: was "none", which blocked ALL touch scrolling
          // over the grid and routed flicks into the drag handlers.
          // "manipulation" restores native pan/pinch on touch; mouse
          // drag-create is unaffected (touch-action only governs
          // touch input).
          touchAction: "manipulation",
        }}
        className="absolute inset-0 z-0 cursor-pointer select-none rounded-none outline-none transition-colors hover:bg-sky-100/40 focus-visible:bg-sky-100/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-300 dark:hover:bg-sky-900/20 dark:focus-visible:bg-sky-900/20 dark:focus-visible:ring-sky-700"
      />

      {/* PR #228: the EXPLICIT create affordance for touch devices.
          Drag/click-create above is mouse-only, so coarse-pointer
          devices (phones, iPads) get a deliberate button instead:
          tapping it opens the same quick-book drawer at the top of
          the visible range, where the start time and duration are
          editable. Hidden wherever a fine pointer (mouse/trackpad)
          is primary, so the desktop workflow is unchanged. */}
      <button
        type="button"
        aria-label={teamColumn ? `Book ${teamColumn.name} on ${date}` : `Book on ${date}`}
        onClick={() => openDraftAtY(0)}
        className="absolute left-1 top-1 z-[7] hidden h-7 min-w-7 items-center justify-center rounded-md border border-neutral-300 bg-white/95 px-1.5 text-xs font-semibold text-neutral-700 shadow-sm [@media(pointer:coarse)]:flex dark:border-neutral-700 dark:bg-neutral-900/95 dark:text-neutral-200"
      >
        +
      </button>
      </>)}

      {(!teamColumn || teamColumn.allowCreate) && <CalendarOpeningMarker date={date} practitionerId={teamColumn?.practitionerId} timeFormat={timeFormat} />}

      {/* Live drag-selection overlay. Translucent block + time-range
          label that tracks the snapped start/end as the practitioner
          drags. Sits ABOVE the empty-cell button but BELOW the
          appointment cards (z-[6] vs z-10) so an existing card stays
          on top: the overlay can extend across a card visually, and
          the server-side conflict logic rejects the booking on
          release if the chosen range overlaps anything. */}
      {overlay && (
        <div
          aria-hidden
          style={{ top: overlay.top, height: overlay.height }}
          className="pointer-events-none absolute inset-x-1 z-[6] flex items-start rounded-md border border-sky-400/70 bg-sky-200/40 px-2 py-1 text-[11px] font-medium text-sky-900 shadow-sm dark:border-sky-500/70 dark:bg-sky-500/20 dark:text-sky-100"
        >
          <span className="truncate tabular-nums">
            {/* Display-only: format the live drag-preview labels per the studio
                12h/24h preference. The positioning uses overlay.top/height (not
                these labels), and the submitted machine value is minutesToHHMM
                on release: both unchanged. */}
            {formatClockLabel(overlay.startLabel, timeFormat)} to{" "}
            {formatClockLabel(overlay.endLabel, timeFormat)} ·{" "}
            {overlay.durationMinutes} min
          </span>
        </div>
      )}

      {blocked && (
        // PR #138 Part 2. Whole-day closed-or-blocked overlay. The
        // previous bg-neutral-50/80 read so close to the empty grid
        // gray that the day looked normal. We swap to a warm tan
        // wash + a soft slate-warm diagonal stripe so the slot is
        // unmistakably unavailable without shouting in red. Text
        // colour bumped from neutral-500 to a solid dark gray so
        // the Blocked label remains legible over the stripes.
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

      {/* Auto-materialized recurring breaks are hidden on closed dates:
          recurring break rules materialize for every matching weekday
          regardless of availability, so a standing Dinner/Lunch break would
          otherwise show on a day the studio isn't open. Closed days are kept
          unbookable by availability logic (lib/booking/slots.ts), not by
          these reservations, so hiding them is display-safe. One-off timed
          blocks below are NOT hidden. Those are intentional. */}
      {!closedDay && recurringBreaks.map((occ) => {
        const start = new Date(occ.starts_at);
        const end = new Date(occ.ends_at);
        const localTime = localTimeString(start, tz); // 24h, positioning only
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
        const localTime = localTimeString(start, tz); // 24h, positioning only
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
            // PR C: one-off timed blocks are clickable → open the edit drawer.
            onClick={() => setEditingBlock(tb)}
          />
        );
      })}

      {/* HON-48 capacity off: the practitioner's own block or break, which
          booking does not apply. An outlined note, not the striped blocked
          card: no fill, pointer-events-none (the create control underneath
          still takes the click) and the words say booking stays open. */}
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
        // Visible time RANGE ("9:00–10:00"), derived from the existing row
        // (starts_at + ends_at), display only, no positioning/logic change.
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
        // Display-derived status (DB row unchanged). A past confirmed
        // appointment reads as "Done" (muted), a DB-completed row as
        // "Completed", a no-show as "No-show". Upcoming confirmed stays
        // full-strength with no tag. Cancelled is filtered out upstream.
        // Computed at render time; no timer.
        const ds = appointmentDisplayStatus(a.status, a.ends_at);
        const terminal = ds !== "upcoming";
        const statusTag = appointmentStatusTag(ds);
        const noShow = ds === "no_show";
        // No-show leads the line instead (see NO_SHOW_CARD_CLASS).
        const trailingTag = noShow ? null : statusTag;
        return (
          <button
            key={a.id}
            type="button"
            // PR C-lite: clicking an appointment opens an in-context preview
            // drawer (Google/Apple-style) instead of navigating away. The full
            // detail route (/calendar/[id]) is unchanged and reachable from the
            // preview's "Open full details" link. z-10 keeps this above the
            // empty-slot booking overlay, so a card click never books.
            onClick={() => setPreview(a)}
            style={{
              top, height,
              "--appointment-lane-left": `calc(${100 * lane.column / lane.columns}% + 4px)`,
              "--appointment-lane-right": `calc(${100 * (lane.columns - lane.column - 1) / lane.columns}% + 4px)`,
            } as CSSProperties}
            title={[...titleParts, statusTag].filter(Boolean).join(" · ")}
            // Card color is service-based (Chloe feedback: "I want
            // different colors on the calendar for different
            // services"). Deterministic on service.id with name
            // fallback; palette excludes rose to keep allergy/EpiPen
            // red unique. Practitioner color is a separate swatch
            // (PractitionerTag), never the card fill.
            className={`hidden pointer-fine:block absolute left-1 right-1 pointer-fine:left-[var(--appointment-lane-left)] pointer-fine:right-[var(--appointment-lane-right)] z-10 overflow-hidden rounded-lg text-left border-l-4 ${appointmentCardClasses(a.service)} px-2 py-1 text-[11px] leading-tight shadow-sm transition hover:brightness-[0.97] dark:hover:brightness-110 ${terminal ? "saturate-75" : ""} ${noShow ? NO_SHOW_CARD_CLASS : ""}`}
          >
            {twoLine ? (
              // Client first, with the no-show cue retained even in narrow lanes.
              <>
                <div className="flex min-w-0 gap-1 font-semibold">
                  {noShow && <span className="shrink-0">No-show ·</span>}
                  <span className="truncate">{clientName}</span>
                </div>
                <div className="flex min-w-0 items-center gap-1 text-[10px] font-semibold tabular-nums opacity-80">
                  <span className="truncate">
                    {timeRange}
                    {trailingTag ? ` · ${trailingTag}` : ""}
                  </span>
                  {practitionerIdentity && !practitionerRow && (
                    // Too short for its own row: the name rides the time row.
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
                  <div className="truncate text-[10px] opacity-70">
                    {serviceName}
                  </div>
                )}
              </>
            ) : (
              // Short block: keep it to one dense line: bold name + range. On a
              // team calendar the practitioner swatch leads it; a one-line card
              // has no room for the name, which the title and preview carry.
              <div className="truncate font-semibold">
                {noShow && "No-show · "}
                {practitionerIdentity && (
                  <span
                    aria-hidden="true"
                    className={`mr-1 inline-block h-2 w-2 rounded-full ring-1 ring-white/70 dark:ring-neutral-900/70 ${practitionerIdentity.swatchClass}`}
                  />
                )}
                {clientName}{" "}
                <span className="font-normal tabular-nums opacity-70">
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
              className="absolute inset-x-1 z-10 min-h-[44px] min-w-[44px] overflow-hidden rounded-lg border-l-4 border-neutral-500 bg-neutral-100 px-2 py-1 text-left text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100"
              onClick={(event) => { event.stopPropagation(); setOverlapIds(group.ids); }}>
              <span className="block font-semibold">{group.ids.length} calendar items</span>
            </button>
          );

        const members = group.ids.map((id) => appointmentsById.get(id)!);
        const a = members[0];
        return <button key={group.ids.join(":")} type="button"
          style={{ top: group.top, height: group.height }}
          className={`@container absolute inset-x-1 z-10 min-h-[44px] min-w-[44px] overflow-hidden rounded-lg border-l-4 px-2 py-1 text-left text-xs ${members.length === 1 ? appointmentCardClasses(a.service) : "border-neutral-500 bg-neutral-100 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100"} ${members.length === 1 && appointmentDisplayStatus(a.status, a.ends_at) !== "upcoming" ? "saturate-75" : ""} ${members.length === 1 && appointmentDisplayStatus(a.status, a.ends_at) === "no_show" ? NO_SHOW_CARD_CLASS : ""}`}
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

      {/* PR #139. Drag chooser: when the practitioner drags a range
          we ask Book vs Block here before opening either drawer.
          Picking Book promotes the chooser draft to a QuickBookDraft;
          picking Block promotes it to a QuickBlockDraft. Cancel
          clears the chooser without opening anything. */}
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

      {/* PR C: edit/delete a one-off timed block (owner-only; non-owners see a
          read-only panel). Reuses the existing owner-gated Settings actions. */}
      <TimedBlockEditDrawer
        block={editingBlock}
        blockScopeNames={blockScopeNames}
        isOwner={isOwner}
        studioTimezone={tz}
        timeFormat={timeFormat}
        onClose={() => setEditingBlock(null)}
      />

      {/* PR C-lite: read-only in-context appointment preview. Full editor +
          lifecycle/payment actions stay on the unchanged /calendar/[id] route,
          reachable from the preview's "Open full details" link. */}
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

// Local copy of the BlockoutCard from PR #10. Identical render
// behavior. Lives here because DayColumn now owns the column-level
// rendering: keeping the helper co-located avoids exporting an
// internal piece from page.tsx.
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
  // HON-48: what the block is for (rest / work / away): a glyph and a left-edge
  // accent, additional to the written label, never instead of it.
  purpose?: BlockPurpose;
  // BLOCK-SCOPE F3: "All practitioners" / "Only <name>"; null = no label.
  scope?: string | null;
  title: string;
  startLocal: string;
  endLocal: string;
  durationMinutes: number;
  top: number;
  height: number;
  // PR C: when provided (timed blocks only), the card is clickable → opens the
  // edit drawer. Recurring breaks pass no onClick and stay non-interactive.
  onClick?: () => void;
}) {
  const twoLine = height >= TWO_LINE_THRESHOLD_PX;
  // Stop propagation so opening the edit drawer never also triggers the empty-
  // slot quick-book / drag-create on the column behind the card.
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
    // PR #138 Part 2. Per-block / recurring-break card. Replaces
    // the prior bg-neutral-100 + border-l-neutral-300 + text-neutral-600
    // (which sat too close to the empty grid gray) with a warm tan
    // wash + slate-warm border accent + a soft diagonal stripe so
    // blocks are unmistakably unavailable at a glance and remain
    // visually distinct from appointment cards. Text remains a
    // solid dark gray for legibility over the stripes.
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
            <span className="opacity-70">· {startLocal}–{endLocal}</span>
          </div>
        )}
      </div>
    </div>
  );
}

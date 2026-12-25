"use client";

import { withDashboardRebook } from "@/lib/calendar/dashboard-rebook";
import { useDashboardRebook } from "./dashboard-rebook-context";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useAppHeaderHeight } from "@/components/use-app-header-height";
import { cx } from "@/components/ui/control-base";
import { spinnerClasses } from "@/components/ui/spinner";
import { withSelection } from "@/lib/calendar/practitioner-selection";
import { useRouter } from "next/navigation";
import { MINI_PICK_EVENT } from "@/lib/calendar/mini-pick";
import type { Service, StudioTimedBlock } from "@/lib/types/database";
import type {
  AppointmentWithPractitionerColor,
  RecurringBreakOccurrenceWithRule,
} from "@/lib/booking/queries";
import { addDays, minutesToHHMM, type TimeFormat } from "@/lib/booking/tz";
import { HOUR_END, HOUR_START } from "./calendar-constants";
import { QuickBookDrawer, type QuickBookClient } from "./QuickBookDrawer";
import { DrawerLayer } from "./DrawerLayer";
import { QuickBlockDrawer, type QuickBlockDraft } from "./QuickBlockDrawer";
import { DragActionChooser, type DragRangeDraft } from "./DragActionChooser";
import { useCalendarTimePick } from "./check-time-context";
import { TimedBlockEditDrawer } from "./TimedBlockEditDrawer";
import { reconcileEditingBlock } from "@/lib/calendar/reconcile-editing-block";
import { MobileDayTimeline } from "./MobileDayTimeline";
import { quickBlockScopeFor, type BlockScopeNames } from "@/lib/calendar/block-scope";
import type { DayAvailability } from "./DayColumn";

const DAY_STEP = "h-11 w-11 pointer-fine:h-9 pointer-fine:w-9";

export type MobileDayData = {
  date: string;
  weekdayShort: string;
  monthDayLabel: string;
  appts: AppointmentWithPractitionerColor[];
  timedBlocks: StudioTimedBlock[];
  recurringBreaks: RecurringBreakOccurrenceWithRule[];
  availability: DayAvailability | null;
  closedDay: boolean;
  blocked: boolean;
  blockedReason: string | null;
  isToday: boolean;
};

type Props = {
  days: MobileDayData[];
  initialDate: string;
  today: string;
  tz: string;
  timeFormat: TimeFormat;
  isOwner: boolean;
  practitionerCapacityEnabled: boolean;
  currentPractitionerId: string;
  currentPractitionerName: string;
  clients: QuickBookClient[];
  services: Service[];
  returnTo: string;
  blockScopeNames?: BlockScopeNames;
  selectionParam?: string;
  timeGrid?: boolean;
};

function StepLabel({ opening, children }: { opening: boolean; children: ReactNode }) {
  return (
    <span className="relative inline-flex">
      <span className={opening ? "opacity-0" : undefined}>{children}</span>
      {opening && (
        <span aria-hidden className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
          <span className={cx("block", spinnerClasses("sm"))} />
        </span>
      )}
    </span>
  );
}

function minuteOfDayInTz(tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const h = parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10);
  const m = parseInt(parts.find((p) => p.type === "minute")?.value ?? "0", 10);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function CalendarMobileDayView({
  days,
  initialDate,
  today,
  tz,
  timeFormat,
  isOwner,
  practitionerCapacityEnabled,
  currentPractitionerId,
  currentPractitionerName,
  clients,
  services,
  returnTo,
  blockScopeNames,
  selectionParam,
  timeGrid = false,
}: Props) {
  const router = useRouter();
  const appHeaderHeight = useAppHeaderHeight();
  const rebook = useDashboardRebook();
  const [leaving, startLeaving] = useTransition();
  const [leavingBy, setLeavingBy] = useState<"prev" | "next" | "today" | null>(null);
  const openingBy = leaving ? leavingBy : null;
  const [selectedDate, setSelectedDate] = useState(initialDate);
  const [seenInitialDate, setSeenInitialDate] = useState(initialDate);
  if (seenInitialDate !== initialDate) {
    setSeenInitialDate(initialDate);
    setSelectedDate(initialDate);
  }
  useEffect(() => {
    const onPick = (e: Event) => {
      const date = (e as CustomEvent<string>).detail;
      if (typeof date === "string" && days.some((d) => d.date === date)) setSelectedDate(date);
    };
    window.addEventListener(MINI_PICK_EVENT, onPick);
    return () => window.removeEventListener(MINI_PICK_EVENT, onPick);
  }, [days]);
  const pickTime = useCalendarTimePick();
  const [draft, setDraft] = useState<{
    localDate: string;
    localTime: string;
  } | null>(null);
  const [editingBlock, setEditingBlock] = useState<StudioTimedBlock | null>(
    null,
  );
  useEffect(() => {
    const all = days.flatMap((d) => d.timedBlocks);
    setEditingBlock((cur) => reconcileEditingBlock(cur, all));
  }, [days]);
  const [chooserDraft, setChooserDraft] = useState<DragRangeDraft | null>(null);
  const [blockDraft, setBlockDraft] = useState<QuickBlockDraft | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = stripRef.current?.querySelector<HTMLElement>(
      '[data-selected="true"]',
    );
    el?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [selectedDate]);

  const idx = Math.max(
    0,
    days.findIndex((d) => d.date === selectedDate),
  );
  const day = days[idx];
  if (!day) return null;

  const gridParam = timeGrid ? "&layout=grid" : "";
  function leaveWeek(by: "prev" | "next" | "today", go: () => void) {
    if (leaving) return;
    setLeavingBy(by);
    startLeaving(go);
  }
  function goPrev() {
    if (idx > 0) setSelectedDate(days[idx - 1].date);
    else leaveWeek("prev", () => { router.push(withDashboardRebook(withSelection(`/calendar?day=${addDays(days[0].date, -1)}${gridParam}`, selectionParam), rebook)); });
  }
  function goNext() {
    if (idx < days.length - 1) setSelectedDate(days[idx + 1].date);
    else leaveWeek("next", () => { router.push(withDashboardRebook(withSelection(`/calendar?day=${addDays(days[days.length - 1].date, 1)}${gridParam}`, selectionParam), rebook)); });
  }
  function goToday() {
    const ti = days.findIndex((d) => d.date === today);
    if (ti >= 0) setSelectedDate(today);
    else leaveWeek("today", () => { router.push(withDashboardRebook(withSelection(`/calendar?view=week${gridParam}`, selectionParam), rebook)); });
  }

  function openPlusChooser() {
    let minutes = HOUR_START * 60;
    if (day.date === today) {
      const now = minuteOfDayInTz(tz);
      const rounded = Math.ceil(now / 30) * 30;
      if (rounded >= HOUR_START * 60 && rounded < HOUR_END * 60) {
        minutes = rounded;
      }
    }
    const end = Math.min(minutes + 60, HOUR_END * 60);
    setChooserDraft({
      localDate: day.date,
      startLocal: minutesToHHMM(minutes),
      endLocal: minutesToHHMM(end > minutes ? end : minutes + 30),
    });
  }

  return (
    <div className="md:hidden">
      <div
        data-testid="calendar-mobile-day-header"
        style={appHeaderHeight > 0 ? { top: appHeaderHeight } : undefined}
        className="sticky top-14 z-20 border-b border-neutral-200 bg-white/95 py-2 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/95">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-base font-semibold">
              {day.weekdayShort}, {day.monthDayLabel}
            </div>
            <div className="text-[11px] text-neutral-500">{tz}</div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-busy={openingBy === "today" || undefined}
              onClick={goToday}
              className="min-h-11 pointer-fine:min-h-0 rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
            >
              <StepLabel opening={openingBy === "today"}>Today</StepLabel>
            </button>
            <button
              type="button"
              aria-busy={openingBy === "prev" || undefined}
              aria-label="Previous day"
              onClick={goPrev}
              className={`flex ${DAY_STEP} items-center justify-center rounded-md border border-neutral-300 text-lg hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900`}
            >
              <StepLabel opening={openingBy === "prev"}>‹</StepLabel>
            </button>
            <button
              type="button"
              aria-busy={openingBy === "next" || undefined}
              aria-label="Next day"
              onClick={goNext}
              className={`flex ${DAY_STEP} items-center justify-center rounded-md border border-neutral-300 text-lg hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900`}
            >
              <StepLabel opening={openingBy === "next"}>›</StepLabel>
            </button>
            <span role="status" className="sr-only">{openingBy ? "Opening…" : ""}</span>
          </div>
        </div>

        <div ref={stripRef} className="mt-2 flex gap-1 overflow-x-auto pb-1">
          {days.map((d) => {
            const selected = d.date === selectedDate;
            const dateNum = d.monthDayLabel.replace(/^[A-Za-z]+\s/, "");
            const hasAppts = d.appts.length > 0;
            return (
              <button
                key={d.date}
                type="button"
                data-selected={selected}
                onClick={() => setSelectedDate(d.date)}
                aria-pressed={selected}
                aria-label={`${d.isToday ? "Today, " : ""}${d.weekdayShort} ${dateNum}${selected ? ", selected" : ""}`}
                className={
                  "flex min-h-[44px] min-w-[2.75rem] flex-1 shrink-0 flex-col items-center justify-center gap-0.5 rounded-md py-1 text-[11px] leading-tight transition " +
                  (selected
                    ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
                    : d.isToday
                      ? "bg-sky-100 text-sky-900 dark:bg-sky-900/50 dark:text-sky-100"
                      : "text-neutral-600 hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-900") +
                  (d.isToday
                    ? " ring-2 ring-inset ring-sky-500 dark:ring-sky-400"
                    : "")
                }
              >
                <span className="font-medium uppercase">{d.weekdayShort}</span>
                <span className="tabular-nums">{dateNum}</span>
                <span
                  aria-hidden
                  className={
                    "h-1 w-1 rounded-full " +
                    (hasAppts
                      ? selected
                        ? "bg-white dark:bg-neutral-900"
                        : "bg-sky-500"
                      : "bg-transparent")
                  }
                />
              </button>
            );
          })}
        </div>

        {day.blocked && (
          <div className="mt-2 rounded-md bg-neutral-200/80 px-2 py-1 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800/80 dark:text-neutral-200">
            Blocked{day.blockedReason ? `: ${day.blockedReason}` : ""}
          </div>
        )}
      </div>

      <div className="mt-2 max-h-[calc(100dvh-16rem)] overflow-y-auto overscroll-contain rounded-xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-950">
        <MobileDayTimeline
          key={day.date}
          date={day.date}
          appts={day.appts}
          timedBlocks={day.timedBlocks}
          recurringBreaks={day.recurringBreaks}
          availability={day.availability}
          closedDay={day.closedDay}
          isToday={day.isToday}
          tz={tz}
          timeFormat={timeFormat}
          returnTo={returnTo}
          showPractitioner={practitionerCapacityEnabled}
          blockScopeNames={blockScopeNames}
          onBookAt={(localTime) => pickTime
            ? pickTime({ date: day.date, localTime })
            : setDraft({ localDate: day.date, localTime })
          }
          onEditBlock={(block) => setEditingBlock(block)}
        />
      </div>

      <button
        type="button"
        aria-label="Add appointment or block time"
        onClick={openPlusChooser}
        className="fixed bottom-6 right-5 z-30 flex h-14 w-14 items-center justify-center rounded-full bg-neutral-900 text-3xl font-light text-white shadow-lg active:scale-95 dark:bg-white dark:text-neutral-900"
      >
        +
      </button>

      <DrawerLayer open={chooserDraft !== null}>
      <DragActionChooser
        open={chooserDraft !== null}
        draft={chooserDraft}
        timeFormat={timeFormat}
        onCancel={() => setChooserDraft(null)}
        onBook={() => {
          if (chooserDraft) {
            setDraft({
              localDate: chooserDraft.localDate,
              localTime: chooserDraft.startLocal,
            });
          }
          setChooserDraft(null);
        }}
        onBlock={() => {
          if (chooserDraft) {
            setBlockDraft({
              localDate: chooserDraft.localDate,
              startLocal: chooserDraft.startLocal,
              endLocal: chooserDraft.endLocal,
            });
          }
          setChooserDraft(null);
        }}
      />
      </DrawerLayer>

      <DrawerLayer open={draft !== null}>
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
        onClose={() => setDraft(null)}
      />
      </DrawerLayer>
      <DrawerLayer open={blockDraft !== null}>
      <QuickBlockDrawer
        open={blockDraft !== null}
        draft={blockDraft}
        studioTimezone={tz}
        onClose={() => setBlockDraft(null)}
        scope={quickBlockScopeFor({ names: blockScopeNames, isOwner, currentPractitionerId, currentPractitionerName })}
      />
      </DrawerLayer>
      <DrawerLayer open={editingBlock !== null}>
      <TimedBlockEditDrawer
        block={editingBlock}
        blockScopeNames={blockScopeNames}
        isOwner={isOwner}
        studioTimezone={tz}
        timeFormat={timeFormat}
        onClose={() => setEditingBlock(null)}
      />
      </DrawerLayer>
    </div>
  );
}

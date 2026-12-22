"use client";

import type { DashboardRebook } from "@/lib/calendar/dashboard-rebook";
import { DashboardRebookContext, DashboardRebookSummary } from "./dashboard-rebook-context";

import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Presence } from "@/components/motion/presence";
import { Button, buttonClasses } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { type TimeFormat } from "@/lib/booking/tz";
import type { CalendarRebookSource } from "@/lib/calendar/rebook-source";
import { CalendarFindTime, type FindTimeService, type CalendarOpening } from "./CalendarFindTime";
import { OpeningContext } from "./CalendarOpeningPreview";
import { CalendarCheckTime, CheckTimeBanner, type CheckTimeStart } from "./CalendarCheckTime";
import { CheckTimeContext, useCheckTime } from "./check-time-context";
import { CalendarMiniMonth } from "./CalendarMiniMonth";
import { INSIGHTS_RULE, type TimeInsightsModel } from "@/lib/calendar/time-insights";
import {
  SELECTION_PARAM,
  SIDEBAR_STORAGE_KEY,
  clearLegacySelection,
  readStoredSelection,
  decideFirstVisit,
  serializeSelection,
  writeStoredSelection,
} from "@/lib/calendar/practitioner-selection";

export type SidebarPractitioner = {
  id: string;
  name: string;
  swatchClass: string;
  colorLabel: string;
};

const DESKTOP_QUERY = "(min-width: 768px)";
const WIDE_QUERY = "(min-width: 1024px)";

export function CalendarSidebar({
  rebook = null,
  studioId,
  viewerId,
  view,
  anchorDate,
  selectedDate,
  today,
  practitioners,
  selectedIds,
  selectionParam,
  ownFirstId,
  insights,
  findTime,
  children,
}: {
  rebook?: DashboardRebook | null;
  studioId: string;
  viewerId: string;
  view: "day" | "week" | "month";
  anchorDate: string;
  selectedDate: string | null;
  today: string;
  practitioners: ReadonlyArray<SidebarPractitioner>;
  selectedIds: ReadonlyArray<string>;
  selectionParam: string | undefined;
  ownFirstId?: string | null;
  insights: TimeInsightsModel;
  findTime: {
    services: ReadonlyArray<FindTimeService>;
    isOwner: boolean;
    hasDayView: boolean;
    timeFormat: TimeFormat;
    rebookId?: string;
    clientName?: string;
    rebook?: CalendarRebookSource | null;
  };
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [, startTransition] = useTransition();
  const [choice, setChoice] = useState<"open" | "closed" | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(true);
  const [isWide, setIsWide] = useState(true);
  const startInFinder = Boolean(findTime.rebookId) || search.get("find") === "1";
  const open = choice ? choice === "open" : isWide || startInFinder;
  const [mode, setMode] = useState<"browse" | "find" | "check">(startInFinder ? "find" : "browse");
  const [opening, setOpening] = useState<CalendarOpening | null>(null);
  const [booking, setBooking] = useState(false);
  const [searchVersion, setSearchVersion] = useState(0);
  const asideRef = useRef<HTMLElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const drawerWasOpen = useRef(false);
  const serverKey = selectedIds.join(",");
  const [checked, setChecked] = useState<ReadonlyArray<string>>(selectedIds);
  useEffect(() => setChecked(selectedIds), [serverKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const listedIds = practitioners.map((p) => p.id);
  const listedIdsRef = useRef(listedIds);
  listedIdsRef.current = listedIds;
  const hasParam = search.has(SELECTION_PARAM);
  const restored = useRef(false);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (!startInFinder && (stored === "open" || stored === "closed")) setChoice(stored);
    } catch {
    }
  }, [startInFinder]);
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_QUERY);
    const wide = window.matchMedia(WIDE_QUERY);
    const apply = () => {
      setIsDesktop(mq.matches);
      setIsWide(wide.matches);
    };
    apply();
    if (startInFinder && !mq.matches) setDrawerOpen(true);
    mq.addEventListener("change", apply);
    wide.addEventListener("change", apply);
    return () => {
      mq.removeEventListener("change", apply);
      wide.removeEventListener("change", apply);
    };
  }, [startInFinder]);

  const replaceWith = useCallback(
    (param: string | undefined) => {
      const next = new URLSearchParams(search.toString());
      if (param === undefined) next.delete(SELECTION_PARAM);
      else next.set(SELECTION_PARAM, param);
      const qs = next.toString();
      startTransition(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
    },
    [pathname, router, search],
  );

  useEffect(() => {
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    if (!restored.current) clearLegacySelection(storage, studioId);
    if (hasParam) writeStoredSelection(storage, studioId, viewerId, selectionParam);
    const { decided, param } = decideFirstVisit({
      decided: restored.current,
      hasParam,
      readStored: () => readStoredSelection(storage, studioId, viewerId),
      ownFirstId,
      listedIds: listedIdsRef.current,
    });
    restored.current = decided;
    if (param !== null) replaceWith(param);
  }, [hasParam, selectionParam, studioId, viewerId, replaceWith, ownFirstId]);

  function toggle(id: string) {
    const next = checked.includes(id) ? checked.filter((x) => x !== id) : [...checked, id];
    setChecked(next);
    const param = serializeSelection(next, listedIds);
    restored.current = true;
    try {
      writeStoredSelection(window.localStorage, studioId, viewerId, param);
    } catch {
    }
    replaceWith(param);
  }

  function clearOpening() {
    setOpening(null);
    setBooking(false);
  }

  function leaveRebook(find: boolean) {
    if (!findTime.rebookId && !search.has("find")) return;
    const params = new URLSearchParams(search.toString());
    params.delete("rebook");
    if (find) params.set("find", "1");
    else params.delete("find");
    startTransition(() => router.replace(`${pathname}?${params.toString()}`, { scroll: false }));
  }

  const showPanel = useCallback((next: "find" | "check") => {
    setMode(next);
    if (isDesktop) setChoice("open");
    else setDrawerOpen(true);
  }, [isDesktop]);
  const findTimeMode = () => showPanel("find");
  const showCheck = useCallback(() => showPanel("check"), [showPanel]);
  const checkTime = useCheckTime(showCheck);
  const [checkStart, setCheckStart] = useState<CheckTimeStart | null>(null);
  const openCheck = (start: CheckTimeStart | null) => { setCheckStart(start); showCheck(); };

  function selectOpening(result: CalendarOpening) {
    setOpening(result);
    setBooking(false);
    setDrawerOpen(false);
    const next = new URLSearchParams({ view: findTime.hasDayView ? "day" : "week", day: result.date });
    const people = serializeSelection([...checked, result.practitionerId], listedIds);
    if (people !== undefined) next.set(SELECTION_PARAM, people);
    if (findTime.rebookId) next.set("rebook", findTime.rebookId);
    startTransition(() => router.push(`${pathname}?${next.toString()}`, { scroll: false }));
  }

  function toggleSidebar() {
    if (isDesktop) {
      const next = open ? "closed" : "open";
      setChoice(next);
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next);
      } catch {
      }
    } else {
      setDrawerOpen((v) => !v);
    }
  }

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setDrawerOpen(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  useEffect(() => {
    if (drawerOpen) asideRef.current?.focus();
    else if (drawerWasOpen.current) toggleRef.current?.focus();
    drawerWasOpen.current = drawerOpen;
  }, [drawerOpen]);

  const expanded = isDesktop ? open : drawerOpen;
  const asideClass = [
    "shrink-0",
    drawerOpen
      ? "fixed inset-y-0 left-0 z-50 block w-72 overflow-y-auto border-r border-neutral-200 bg-white p-4 shadow-xl dark:border-neutral-800 dark:bg-neutral-950"
      : "hidden",
    choice === null && !startInFinder
      ? "md:hidden lg:static lg:z-auto lg:block lg:w-60 lg:overflow-visible lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none dark:lg:bg-transparent"
      : open
      ? "md:static md:z-auto md:block md:w-60 md:overflow-visible md:border-0 md:bg-transparent md:p-0 md:shadow-none dark:md:bg-transparent"
      : "md:hidden",
  ].join(" ");

  return (
    <DashboardRebookContext.Provider key={rebook?.appointmentId} value={rebook}>
    <OpeningContext.Provider value={{
      opening: findTime.rebookId && !findTime.rebook ? null : opening,
      booking,
      openBooking: () => setBooking(true),
      dismiss: clearOpening,
      booked: () => {
        clearOpening();
        setSearchVersion((n) => n + 1);
        leaveRebook(true);
      },
    }}>
    <CheckTimeContext.Provider value={checkTime.grid}>
    <div className="flex items-start gap-4">
      <Presence open={drawerOpen} returnFocus={false}>
        <button
          type="button"
          aria-label="Close calendars"
          data-motion="backdrop"
          data-testid="calendar-sidebar-backdrop"
          onClick={() => setDrawerOpen(false)}
          className="fixed inset-0 z-40 bg-black/30 md:hidden"
        />
      </Presence>
      <div data-presence={drawerOpen && !isDesktop ? "open" : "static"} className="contents">
      <aside
        data-motion="drawer"
        data-motion-from="left"
        id="calendar-sidebar"
        ref={asideRef}
        tabIndex={drawerOpen && !isDesktop ? -1 : undefined}
        data-testid="calendar-sidebar"
        data-open={expanded ? "true" : "false"}
        aria-label="Calendars"
        role={drawerOpen && !isDesktop ? "dialog" : undefined}
        aria-modal={drawerOpen && !isDesktop ? true : undefined}
        className={asideClass}
      >
        <div className="flex flex-col gap-4 md:sticky md:top-4 md:max-h-[calc(100dvh-8rem)] md:overflow-y-auto md:px-1">
          <SegmentedControl
            kind="buttons"
            compact
            label="Calendar sidebar mode"
            className="[&>button]:flex-1"
            value={mode}
            onChange={(next) => {
              if (next === "find") { findTimeMode(); return; }
              setMode("browse");
              clearOpening();
              leaveRebook(false);
            }}
            items={[{ key: "browse", label: "Browse" }, { key: "find", label: "Find time" }]}
          />
          {mode === "check" ? (
            <CalendarCheckTime key={searchVersion} {...findTime} practitioners={practitioners} viewerId={viewerId} shownIds={selectedIds} today={today} anchorDate={selectedDate ?? anchorDate}
              start={checkStart} onLeave={checkTime.stopPicking} canPick={checkTime.canPick} onSelect={selectOpening} onBack={findTimeMode}
              onPickOnCalendar={(onPick) => { checkTime.startPicking(onPick); setDrawerOpen(false); }} />
          ) : mode === "find" ? (
            findTime.rebookId && !findTime.rebook
              ? <p role="status" className="text-sm">This previous appointment is unavailable. Open the calendar to start a new booking.</p>
              : <>{findTime.clientName && <p className="text-sm font-medium">Rebook for {findTime.clientName}</p>}
                <CalendarFindTime key={view === "month" ? `${searchVersion}:${selectedDate}` : searchVersion} {...findTime} practitioners={practitioners} viewerId={viewerId} today={today}
                  anchorDate={selectedDate ?? anchorDate} selected={opening} onSelect={selectOpening} onClear={clearOpening} onExplain={openCheck} /></>
          ) : <>
          <CalendarMiniMonth
            timeGrid={view === "week" && search.get("layout") === "grid"}
            anchorDate={anchorDate}
            selectedDate={selectedDate}
            today={today}
            view={view}
            selectionParam={selectionParam}
          />
          <section aria-label="Practitioners" data-testid="calendar-sidebar-practitioners">
            <h2 className="mb-2 text-xs font-medium text-fg-muted">Practitioners</h2>
            <ul className="flex flex-col gap-1">
              {practitioners.map((p) => (
                <li key={p.id} data-testid="calendar-sidebar-practitioner" data-practitioner-id={p.id}>
                  <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900">
                    <input
                      type="checkbox"
                      data-testid="calendar-sidebar-checkbox"
                      data-practitioner-id={p.id}
                      checked={checked.includes(p.id)}
                      onChange={() => toggle(p.id)}
                      className="h-4 w-4 shrink-0"
                    />
                    <span aria-hidden="true" data-color={p.colorLabel} className={`h-3 w-3 shrink-0 rounded-sm ${p.swatchClass}`} />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
          <details open data-testid="calendar-time-insights" className="group rounded-xl border border-line bg-surface">
            <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-fg-muted">
              Time insights
            </summary>
            <div className="flex flex-col gap-1 px-3 pb-3" title={INSIGHTS_RULE}>
              <p data-testid="time-insights-label" className="text-xs text-neutral-600 dark:text-neutral-400">
                {insights.label}
              </p>
              <p
                data-testid="time-insights-total"
                data-minutes={insights.minutes}
                data-count={insights.count}
                aria-describedby="time-insights-rule"
                className="text-balance text-lg font-semibold leading-snug tracking-tight tabular-nums"
              >
                {insights.summary}
              </p>
              <p id="time-insights-rule" className="text-[11px] leading-snug text-neutral-500">
                Booked time. Cancelled excluded; blocks and breaks never counted.
              </p>
              <span className="sr-only">{INSIGHTS_RULE}</span>
            </div>
          </details>
          </>}
        </div>
      </aside>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-testid="calendar-sidebar-toggle"
            ref={toggleRef}
            aria-expanded={expanded}
            aria-controls="calendar-sidebar"
            onClick={toggleSidebar}
            className={buttonClasses({ size: "sm", className: "gap-2" })}
          >
            <span aria-hidden="true">☰</span>
            {expanded ? "Hide calendars" : "Calendars"}
          </button>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => openCheck(null)}>Check a time</Button>
            <Button size="sm" variant="primary" onClick={() => { clearOpening(); leaveRebook(true); findTimeMode(); }}>+ Appointment</Button>
          </div>
        </div>
        {checkTime.picking && <CheckTimeBanner canPick={checkTime.canPick} onCancel={checkTime.stopPicking} />}
        {rebook && <DashboardRebookSummary rebook={rebook} />}
        {children}
      </div>
    </div>
    </CheckTimeContext.Provider>
    </OpeningContext.Provider>
    </DashboardRebookContext.Provider>
  );
}

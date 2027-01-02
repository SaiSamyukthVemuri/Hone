"use client";

import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMountedByClient } from "@/components/motion/mounted-by-client";
import { aroundNow, isRowOpen, openByClock, openingRows, rowsAt, type OpenRows, type TodayRow, type TodayView } from "@/lib/dashboard/today-list";
import { forgetTodayPlace, readTodayPlace, saveTodayPlace, type TodayPlace } from "@/lib/dashboard/today-place";
import { chooseTodayViewAction } from "./choice-actions";
import { TodayListContext, type TodayListState } from "./today-context";
import {
  PANEL_SCREEN, ROW_ID, cameBackHere, coveredAbove, finishOpening, firstVisibleRow, forgetGoingBack, keepPlaceWithoutBrowser, keepsItsOwnPlace, listScrollsItself, movedByHand, openingScript, openingSpot,
  pageWasReopened, putRowAt, rowElement, rowInUse, rowOf, rowToHold, scrollToSpot, scrolledTo, spotAroundNow, startsAtOrBelowTop, startsInSight, tabStorage, windowIsOpen, type Spot,
} from "./today-position";

const CLOCK_MS = 30_000;
export const TODAY_LIST_ID = "today-list";

type Target = { row: string | null; offset: number; pageTop: number | null; opening: boolean };

const targetOf = (place: TodayPlace): Target => ({ row: place.row, offset: place.offset, pageTop: place.pageTop, opening: true });
function openAsLeft(rows: readonly TodayRow[], place: TodayPlace, view: TodayView): OpenRows {
  if (view === "detailed") return Object.fromEntries(rows.map((row) => [row.id, place.open.includes(row.id)]));
  const decisions: Record<string, boolean> = {};
  for (const id of place.open) decisions[id] = true;
  for (const id of place.closed ?? []) decisions[id] = false;
  return decisions;
}

// Constraint: the server's time counts, a tablet's own clock can be wrong. Back can show an old page again.
const deviceAhead = new Map<number, number>();
function timeSince(serverNow: number): number {
  const ahead = deviceAhead.get(serverNow) ?? Date.now() - serverNow;
  deviceAhead.set(serverNow, ahead);
  return Date.now() - ahead;
}

function useClock(serverNow: number, changes: readonly number[], isToday: boolean, mountedByClient: boolean): number {
  const [now, setNow] = useState(() => (mountedByClient ? timeSince(serverNow) : serverNow));
  useEffect(() => {
    if (!isToday) return;
    let timer = 0;
    const tick = () => {
      window.clearTimeout(timer);
      const at = timeSince(serverNow);
      if (document.visibilityState === "visible") setNow((before) => Math.max(before, at));
      timer = window.setTimeout(tick, Math.min(CLOCK_MS, ...changes.filter((change) => change > at).map((change) => change - at)));
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [serverNow, changes, isToday]);
  return Math.max(serverNow, now);
}

function openWithoutMotion(list: HTMLElement): void {
  list.dataset.still = "";
  requestAnimationFrame(() => requestAnimationFrame(() => delete list.dataset.still));
}

export function TodayList({ rows: given, savedView, isToday, serverNow, placeKey, children }: {
  rows: readonly TodayRow[];
  savedView: TodayView;
  isToday: boolean;
  serverNow: number;
  placeKey: string;
  children: ReactNode;
}) {
  const mountedByClient = useMountedByClient();
  const [openedByClient] = useState(mountedByClient);
  const changes = useMemo(
    () => isToday ? given.flatMap((row) => [Date.parse(row.startsAt), Date.parse(row.endsAt)]) : [],
    [given, isToday],
  );
  const now = useClock(serverNow, changes, isToday, openedByClient);
  const rowTime = isToday
    ? changes.reduce((latest, change) => change > latest && change <= now ? change : latest, serverNow)
    : now;
  const rows = useMemo(() => rowsAt(given, rowTime, isToday), [given, rowTime, isToday]);
  const around = useMemo(() => aroundNow(rows, isToday), [rows, isToday]);
  const [aroundAtOpening] = useState(around);

  const [place] = useState(() => (openedByClient ? readTodayPlace(tabStorage(), placeKey, cameBackHere()) : null));
  const [view, setView] = useState<TodayView>(savedView);
  const [open, setOpen] = useState<OpenRows>(() => (place ? openAsLeft(rows, place, view) : openingRows(rows, view)));
  const [byClock, setByClock] = useState(() => openByClock([], rows, () => false));
  const [target, setTarget] = useState<Target | null>(place && targetOf(place));
  const [nowInView, setNowInView] = useState(true);

  const list = useRef<HTMLDivElement>(null);
  const held = useRef<(Spot & { scrolledTo: number }) | null>(null);
  const throughRow = useRef(false);
  const positioned = useRef(false);

  const lastPressed = useRef<string | null>(null);
  const pressing = useRef(false);

  const latest = useRef({ rows, view, open, byClock });
  useLayoutEffect(() => {
    latest.current = { rows, view, open, byClock };
  });

  // Constraint: nothing opens or closes under a finger, behind a window, or while a visit is in use.
  const follow = useCallback(() => {
    const box = list.current;
    if (!box || pressing.current || windowIsOpen()) return;
    const before = latest.current.byClock;
    const after = openByClock(before, latest.current.rows, (id) => rowInUse(id, lastPressed.current));
    if (after === before) return;
    keepPlaceWithoutBrowser();
    const changed = [...before, ...after].filter((id) => before.includes(id) !== after.includes(id));
    if (changed.some((id) => !startsInSight(box, id))) openWithoutMotion(box);
    setByClock(after);
  }, []);
  useLayoutEffect(follow, [follow, rows, now]);
  useEffect(() => {
    let timer = 0;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(follow);
    };
    const down = (event: PointerEvent) => {
      if (event.button === 0) pressing.current = true;
    };
    const up = () => {
      pressing.current = false;
      soon();
    };
    const quiet = ["click", "keyup"] as const;
    const ends = ["pointerup", "pointercancel"] as const;
    document.addEventListener("pointerdown", down);
    for (const event of quiet) document.addEventListener(event, soon);
    for (const event of ends) document.addEventListener(event, up);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", down);
      for (const event of quiet) document.removeEventListener(event, soon);
      for (const event of ends) document.removeEventListener(event, up);
    };
  }, [follow]);

  const remember = useCallback((inUse: string | null = null) => {
    const box = list.current;
    const spot = box && rowToHold(box, latest.current.rows, inUse);
    held.current = spot && { ...spot, scrolledTo: scrolledTo(box) };
  }, []);
  const hold = useCallback(() => {
    const box = list.current;
    if (!box) return;
    if (!held.current || keepsItsOwnPlace() || !rowElement(held.current.row)?.getClientRects().length) return remember();
    putRowAt(box, held.current);
    held.current.scrolledTo = scrolledTo(box);
  }, [remember]);

  useLayoutEffect(() => {
    const box = list.current;
    if (box) finishOpening(box);
    if (positioned.current) return;
    positioned.current = true;
    const store = tabStorage();
    const left = openedByClient ? null : readTodayPlace(store, placeKey, pageWasReopened());
    forgetTodayPlace(store);
    forgetGoingBack();
    if (!box) return;
    if (left) {
      const moved = movedByHand(box) ? firstVisibleRow(box) : null;
      openWithoutMotion(box);
      setOpen(openAsLeft(latest.current.rows, left, latest.current.view));
      setTarget(moved ? { ...moved, pageTop: null, opening: false } : targetOf(left));
      return;
    }
    const linked = latest.current.rows.some((row) => window.location.hash === `#${ROW_ID}${row.id}`);
    if (place || linked || movedByHand(box) || !aroundAtOpening) return;
    const spot = openingSpot(box, aroundAtOpening);
    if (spot) setTarget({ ...spot, pageTop: null, opening: true });
  }, [openedByClient, placeKey, place, aroundAtOpening]);

  useLayoutEffect(() => {
    const box = list.current;
    if (!target || !box) return;
    const apply = () => {
      if (target.pageTop !== null && (listScrollsItself() || target.row === null)) window.scrollTo({ top: target.pageTop, behavior: "instant" });
      if (target.row !== null) putRowAt(box, { row: target.row, offset: target.offset });
      remember();
    };
    apply();
    if (!target.opening) return;
    // Constraint: the router scrolls the page to its top after this commit, so place it again before the paint.
    const frame = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(frame);
  }, [target, remember]);

  useLayoutEffect(hold);

  useEffect(() => {
    const box = list.current;
    if (!box) return;
    const grown = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(hold);
    if (box.firstElementChild) grown?.observe(box.firstElementChild);
    const panel = window.matchMedia(PANEL_SCREEN);
    const turned = () => {
      if (panel.matches && held.current) putRowAt(box, { row: held.current.row, offset: 0 });
      remember();
    };
    const scrolled = () => {
      if (held.current?.scrolledTo !== scrolledTo(box)) remember();
    };
    box.addEventListener("scroll", scrolled, { passive: true });
    window.addEventListener("scroll", scrolled, { passive: true });
    panel.addEventListener("change", turned);
    return () => {
      grown?.disconnect();
      box.removeEventListener("scroll", scrolled);
      window.removeEventListener("scroll", scrolled);
      panel.removeEventListener("change", turned);
    };
  }, [hold, remember]);

  useLayoutEffect(() => {
    const box = list.current;
    const save = () => {
      if (!box) return;
      const { rows: current, view: shownAs, open: chosen } = latest.current;
      const spot = firstVisibleRow(box);
      saveTodayPlace(tabStorage(), {
        key: placeKey,
        throughRow: throughRow.current,
        row: spot?.row ?? null,
        offset: spot?.offset ?? 0,
        pageTop: window.scrollY,
        open: current.filter((row) => (shownAs === "compact" ? chosen[row.id] === true : isRowOpen(row, shownAs, chosen, []))).map((row) => row.id),
        ...(shownAs === "compact" ? { closed: current.filter((row) => chosen[row.id] === false).map((row) => row.id) } : {}),
      });
    };
    const shownAgain = (event: PageTransitionEvent) => {
      if (event.persisted) forgetTodayPlace(tabStorage());
    };
    const clicked = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const row = rowOf(event.target);
      lastPressed.current = row;
      if (row !== null) {
        throughRow.current = true;
        remember(row);
      } else if (event.target.closest("a[href]")) throughRow.current = false;
    };
    document.addEventListener("click", clicked, { capture: true });
    window.addEventListener("pagehide", save);
    window.addEventListener("pageshow", shownAgain);
    return () => {
      save();
      document.removeEventListener("click", clicked, { capture: true });
      window.removeEventListener("pagehide", save);
      window.removeEventListener("pageshow", shownAgain);
    };
  }, [placeKey, remember]);

  const nowId = around?.now ?? null;
  useEffect(() => {
    const box = list.current;
    const row = nowId === null ? null : rowElement(nowId);
    if (!box || !row || typeof IntersectionObserver === "undefined") return;
    const panel = window.matchMedia(PANEL_SCREEN);
    let seen: IntersectionObserver | null = null;
    const watch = () => {
      seen?.disconnect();
      seen = new IntersectionObserver((entries) => setNowInView(entries.at(-1)?.isIntersecting ?? true), {
        root: panel.matches ? box : null,
        rootMargin: `${panel.matches ? -24 : -Math.round(coveredAbove(box))}px 0px -24px`,
      });
      seen.observe(row);
    };
    watch();
    panel.addEventListener("change", watch);
    return () => {
      seen?.disconnect();
      panel.removeEventListener("change", watch);
    };
  }, [nowId]);

  const setRowOpen = useCallback<TodayListState["setRowOpen"]>((id, next) => {
    const box = list.current;
    if (box && !startsAtOrBelowTop(box, id)) openWithoutMotion(box);
    setOpen((chosen) => ({ ...chosen, [id]: next }));
  }, []);

  const state = useMemo<TodayListState>(() => {
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      view,
      chooseView(next) {
        if (next === view) return;
        startTransition(() => chooseTodayViewAction(next).catch(() => undefined));
        const box = list.current;
        const spot = box && firstVisibleRow(box);
        if (box) openWithoutMotion(box);
        setView(next);
        setOpen(openingRows(rows, next));
        if (spot) setTarget({ row: spot.row, offset: Math.max(spot.offset, 0), pageTop: null, opening: false });
      },
      row: (id) => byId.get(id),
      isOpen(id) {
        const row = byId.get(id);
        return row !== undefined && isRowOpen(row, view, open, byClock);
      },
      setRowOpen,
      now: {
        exists: around !== null,
        inView: nowInView,
        jump() {
          const box = list.current;
          const spot = box && around && spotAroundNow(box, around);
          if (!spot) return;
          scrollToSpot(box, spot);
          rowElement(around.now)?.focus({ preventScroll: true });
        },
      },
      list,
      openedByServer: !openedByClient,
      openingScript: openingScript(TODAY_LIST_ID, placeKey, aroundAtOpening),
    };
  }, [rows, view, open, byClock, around, nowInView, openedByClient, placeKey, aroundAtOpening, setRowOpen]);

  return <TodayListContext value={state}>{children}</TodayListContext>;
}

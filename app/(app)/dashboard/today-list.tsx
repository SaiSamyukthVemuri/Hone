"use client";

import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMountedByClient } from "@/components/motion/mounted-by-client";
import {
  anchorRow, finishedLabel, finishedRows, isRowOpen, keepOrder, openingRows, rowsAt, type OpenRows, type TodayRow, type TodayView,
} from "@/lib/dashboard/today-list";
import { forgetTodayPlace, readTodayPlace, saveTodayPlace, type TodayPlace } from "@/lib/dashboard/today-place";
import { chooseTodayViewAction } from "./choice-actions";
import { TodayListContext, type TodayListState } from "./today-context";
import {
  PEEK, ROW_ID, WIDE_SCREEN, cameBackHere, firstVisibleRow, forgetGoingBack, isWideScreen, keepsItsOwnPlace, openingScript,
  pageWasReopened, placedByScript, putRowAt, rowElement, rowOf, rowToHold, scrollToRow, scrolledTo, startsAtOrBelowTop, tabStorage, type Spot,
} from "./today-position";

const CLOCK_MS = 30_000;
export const TODAY_LIST_ID = "today-list";

type Target = { row: string | null; offset: number; pageTop: number | null };

const targetOf = (place: TodayPlace): Target => ({ row: place.row, offset: place.offset, pageTop: place.pageTop });
const openAsLeft = (rows: readonly TodayRow[], place: TodayPlace): OpenRows =>
  Object.fromEntries(rows.map((row) => [row.id, place.open.includes(row.id)]));

function useClock(serverNow: number, isToday: boolean, mountedByClient: boolean): number {
  const [device, setDevice] = useState(() => (mountedByClient ? Date.now() : 0));
  useEffect(() => {
    if (!isToday) return;
    const tick = () => {
      if (document.visibilityState === "visible") setDevice(Date.now());
    };
    tick();
    const timer = window.setInterval(tick, CLOCK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [isToday]);
  return Math.max(serverNow, device);
}

function openWithoutMotion(list: HTMLElement): void {
  list.dataset.still = "";
  requestAnimationFrame(() => requestAnimationFrame(() => delete list.dataset.still));
}

function coveredAbove(heading: HTMLElement | null): number {
  if (!heading) return 0;
  return (Number.parseFloat(getComputedStyle(heading).top) || 0) + heading.offsetHeight;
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
  const now = useClock(serverNow, isToday, openedByClient);
  const [orderAtOpening] = useState(() => given.map((row) => row.id));
  const [finishedAtOpening] = useState(() => finishedRows(given, isToday));
  const rows = useMemo(() => {
    const byId = new Map(rowsAt(given, now, isToday).map((row) => [row.id, row]));
    return keepOrder([...byId.keys()], orderAtOpening).map((id) => byId.get(id)!);
  }, [given, now, isToday, orderAtOpening]);

  const [place] = useState(() => (openedByClient ? readTodayPlace(tabStorage(), placeKey, cameBackHere()) : null));
  const [view, setView] = useState<TodayView>(savedView);
  const [open, setOpen] = useState<OpenRows>(() => (place ? openAsLeft(rows, place) : openingRows(rows, view)));
  const [earlierShown, setEarlierShown] = useState(place?.earlierShown ?? false);
  const [target, setTarget] = useState<Target | null>(place && targetOf(place));
  const [nowInView, setNowInView] = useState(true);

  const list = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLDivElement>(null);
  const held = useRef<(Spot & { scrolledTo: number }) | null>(null);
  const throughRow = useRef(false);

  const anchor = anchorRow(rows, isToday)?.id ?? null;
  const folded = useMemo(
    () => new Set([...finishedRows(rows, isToday)].filter((id) => finishedAtOpening.has(id))),
    [rows, isToday, finishedAtOpening],
  );

  const latest = useRef({ rows, view, open, earlierShown });
  useLayoutEffect(() => {
    latest.current = { rows, view, open, earlierShown };
  });

  const remember = useCallback((inUse: string | null = null) => {
    const box = list.current;
    const spot = box && rowToHold(box, inUse);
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
    if (box) delete box.dataset.placing;
    const store = tabStorage();
    const left = openedByClient ? null : readTodayPlace(store, placeKey, pageWasReopened());
    forgetTodayPlace(store);
    forgetGoingBack();
    if (!box) return;
    const linked = latest.current.rows.some((row) => window.location.hash === `#${ROW_ID}${row.id}`);
    if (left) {
      const moved = placedByScript(box) === "moved" ? firstVisibleRow(box) : null;
      openWithoutMotion(box);
      setOpen(openAsLeft(latest.current.rows, left));
      setEarlierShown(left.earlierShown);
      setTarget(moved ? { ...moved, pageTop: null } : targetOf(left));
    } else if (linked) {
      setEarlierShown(true);
    }
  }, [openedByClient, placeKey]);

  useLayoutEffect(() => {
    const box = list.current;
    if (!target || !box) return;
    const apply = () => {
      if (target.pageTop !== null && (isWideScreen() || target.row === null)) window.scrollTo({ top: target.pageTop, behavior: "instant" });
      if (target.row !== null) putRowAt(box, { row: target.row, offset: target.offset });
      remember();
    };
    apply();
    if (target.pageTop === null) return;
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
    const wide = window.matchMedia(WIDE_SCREEN);
    const turned = () => {
      if (wide.matches && held.current) putRowAt(box, { row: held.current.row, offset: PEEK });
      remember();
    };
    const scrolled = () => {
      if (held.current?.scrolledTo !== scrolledTo(box)) remember();
    };
    box.addEventListener("scroll", scrolled, { passive: true });
    window.addEventListener("scroll", scrolled, { passive: true });
    wide.addEventListener("change", turned);
    return () => {
      grown?.disconnect();
      box.removeEventListener("scroll", scrolled);
      window.removeEventListener("scroll", scrolled);
      wide.removeEventListener("change", turned);
    };
  }, [hold, remember]);

  useLayoutEffect(() => {
    const box = list.current;
    const save = () => {
      if (!box) return;
      const { rows: current, view: shownAs, open: chosen, earlierShown: shown } = latest.current;
      const spot = firstVisibleRow(box);
      saveTodayPlace(tabStorage(), {
        key: placeKey,
        throughRow: throughRow.current,
        row: spot?.row ?? null,
        offset: spot?.offset ?? 0,
        pageTop: window.scrollY,
        open: current.filter((row) => isRowOpen(row, shownAs, chosen)).map((row) => row.id),
        earlierShown: shown,
      });
    };
    const shownAgain = (event: PageTransitionEvent) => {
      if (event.persisted) forgetTodayPlace(tabStorage());
    };
    const clicked = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const row = rowOf(event.target);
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

  useEffect(() => {
    const box = list.current;
    const row = anchor === null ? null : rowElement(anchor);
    if (!box || !row || typeof IntersectionObserver === "undefined") return;
    const wide = window.matchMedia(WIDE_SCREEN);
    let seen: IntersectionObserver | null = null;
    const watch = () => {
      seen?.disconnect();
      seen = new IntersectionObserver((entries) => setNowInView(entries.at(-1)?.isIntersecting ?? true), {
        root: wide.matches ? box : null,
        rootMargin: `${wide.matches ? -24 : -Math.round(coveredAbove(heading.current))}px 0px -24px`,
      });
      seen.observe(row);
    };
    watch();
    wide.addEventListener("change", watch);
    return () => {
      seen?.disconnect();
      wide.removeEventListener("change", watch);
    };
  }, [anchor]);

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
        if (spot) setTarget({ row: spot.row, offset: Math.max(spot.offset, 0), pageTop: null });
      },
      row: (id) => byId.get(id),
      isOpen(id) {
        const row = byId.get(id);
        return row !== undefined && isRowOpen(row, view, open);
      },
      setRowOpen(id, next) {
        const box = list.current;
        if (box && !startsAtOrBelowTop(box, id)) openWithoutMotion(box);
        setOpen((chosen) => ({ ...chosen, [id]: next }));
      },
      listed: rows.map((row) => row.id).filter((id) => !folded.has(id)),
      finished: {
        ids: rows.map((row) => row.id).filter((id) => folded.has(id)),
        label: finishedLabel(rows, folded),
        shown: earlierShown,
        toggle: () => setEarlierShown((shown) => !shown),
      },
      now: {
        exists: anchor !== null,
        inView: nowInView,
        jump() {
          const box = list.current;
          const row = anchor === null ? null : rowElement(anchor);
          if (!box || !row) return;
          scrollToRow(box, row, coveredAbove(heading.current) + 8);
          row.focus({ preventScroll: true });
        },
      },
      list,
      heading,
      openedByServer: !openedByClient,
      openingScript: openingScript(TODAY_LIST_ID, placeKey),
    };
  }, [rows, view, open, folded, earlierShown, anchor, nowInView, openedByClient, placeKey]);

  return <TodayListContext value={state}>{children}</TodayListContext>;
}

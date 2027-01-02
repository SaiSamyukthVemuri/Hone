import type { AroundNow, TodayRow } from "@/lib/dashboard/today-list";
import { TODAY_PLACE_KEY } from "@/lib/dashboard/today-place";

// Constraint: the same condition as the "panel" variant in app/globals.css.
export const PANEL_SCREEN = "(min-width: 64rem), (min-width: 40rem) and (min-height: 40rem)";
export const ROW_ID = "appointment-";
export const TODAY_BAR_ID = "today-bar";

export type Spot = { row: string; offset: number };

export function listScrollsItself(): boolean {
  return window.matchMedia(PANEL_SCREEN).matches;
}

// Constraint: Safari does not keep the page still when something above grows, other browsers do.
export function keepsItsOwnPlace(): boolean {
  return !listScrollsItself() && CSS.supports("overflow-anchor", "auto") && document.documentElement.style.overflowAnchor !== "none";
}

// Constraint: a browser holds what lies under the bar, so for a change by the clock the list does it alone.
export function keepPlaceWithoutBrowser(): void {
  const page = document.documentElement.style;
  page.overflowAnchor = "none";
  requestAnimationFrame(() => requestAnimationFrame(() => { page.overflowAnchor = ""; }));
}

export function rowElement(id: string): HTMLElement | null {
  return document.getElementById(ROW_ID + id);
}

function topEdge(list: HTMLElement): number {
  return listScrollsItself() ? list.getBoundingClientRect().top : 0;
}

function offsetOf(list: HTMLElement, row: HTMLElement): number {
  return row.getBoundingClientRect().top - topEdge(list);
}

// Constraint: on a phone the header and the bar lie over the page, so a visit is read from the bar down.
const hiddenAbove = (list: HTMLElement) => (listScrollsItself() ? 0 : coveredAbove(list));

export function startsAtOrBelowTop(list: HTMLElement, id: string): boolean {
  const row = rowElement(id);
  return row !== null && offsetOf(list, row) >= -1;
}

export function startsInSight(list: HTMLElement, id: string): boolean {
  const row = rowElement(id);
  return row !== null && offsetOf(list, row) >= hiddenAbove(list) - 1;
}

export function firstVisibleRow(list: HTMLElement): Spot | null {
  const bottom = listScrollsItself() ? list.clientHeight : window.innerHeight;
  for (const row of list.querySelectorAll<HTMLElement>(`[id^="${ROW_ID}"]`)) {
    const { height } = row.getBoundingClientRect();
    const offset = offsetOf(list, row);
    if (height > 0 && offset + height > 1) return offset < bottom ? { row: row.id.slice(ROW_ID.length), offset } : null;
  }
  return null;
}

export function scrolledTo(list: HTMLElement): number {
  return listScrollsItself() ? list.scrollTop : window.scrollY;
}

export function rowToHold(list: HTMLElement, rows: readonly TodayRow[], inUse: string | null): Spot | null {
  const panel = listScrollsItself();
  const listTop = list.getBoundingClientRect().top;
  const covered = panel ? 0 : coveredAbove(list);
  if (!panel && listTop >= covered) return null;

  const edge = panel ? listTop : 0;
  const bottom = panel ? list.clientHeight : window.innerHeight;
  let seen: Spot | null = null;
  let whole: Spot | null = null;
  for (const { id } of rows) {
    const row = rowElement(id);
    if (!row || !list.contains(row)) continue;
    const { top, height } = row.getBoundingClientRect();
    const offset = top - edge;
    if (!whole && offset >= covered - 1) whole = { row: id, offset };
    if (!seen && height > 0 && offset + height > 1) {
      if (offset >= bottom) return null;
      seen = { row: id, offset };
    }
    if (seen && whole) break;
  }

  if (!seen) return null;
  if (inUse !== null) {
    const used = rowElement(inUse);
    if (used) {
      const { top, height } = used.getBoundingClientRect();
      const offset = top - edge;
      if (offset < bottom && offset + height > 0) return { row: inUse, offset };
    }
  }
  return seen.offset < covered - 1 && whole && whole.offset < bottom ? whole : seen;
}

export function rowOf(target: EventTarget | null): string | null {
  return (target instanceof Element && target.closest(`[id^="${ROW_ID}"]`)?.id.slice(ROW_ID.length)) || null;
}

export function windowIsOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

// Constraint: Safari gives a pressed button no focus, so the last press says where somebody works.
export function rowInUse(id: string, lastPressed: string | null): boolean {
  const row = rowElement(id);
  if (!row) return false;
  const focused = document.activeElement;
  return (focused !== row && row.contains(focused))
    || row.querySelector("textarea, select, input:not([type=hidden])") !== null
    || (lastPressed === id && row.querySelector('details [aria-expanded="true"]') !== null);
}

export function putRowAt(list: HTMLElement, spot: Spot): void {
  const row = rowElement(spot.row);
  if (!row) return;
  const moved = offsetOf(list, row) - spot.offset;
  if (Math.abs(moved) < 0.1) return;
  if (listScrollsItself()) list.scrollTop += moved;
  else window.scrollBy({ top: moved, behavior: "instant" });
}

export function coveredAbove(list: HTMLElement): number {
  const bar = list.closest("section")?.querySelector(`[data-testid="${TODAY_BAR_ID}"]`);
  return [document.querySelector("header"), bar].reduce((sum, el) => sum + (el?.getBoundingClientRect().height ?? 0), 0);
}

// Constraint: openingScript below does the same sums before the app is loaded, one test holds them together.
export function spotAroundNow(list: HTMLElement, around: AroundNow): Spot | null {
  const [from, to] = listScrollsItself() ? [0, list.clientHeight] : [coveredAbove(list), window.innerHeight];
  const place = (id: string) => {
    const row = rowElement(id);
    const start = row ? offsetOf(list, row) : 0;
    return row && { id, start, end: start + row.getBoundingClientRect().height };
  };
  const now = place(around.now);
  const through = place(around.through) ?? now;
  const tops = around.tops.map(place).filter((top) => top !== null);
  const top = tops.find(({ start }) => through!.end - start <= to - from) ?? tops.at(-1);
  if (!now || !top) return null;
  const cut = now.end - top.start - (to - from);
  return { row: top.id, offset: from - Math.min(Math.max(cut, 0), now.start - top.start) };
}

export function openingSpot(list: HTMLElement, around: AroundNow): Spot | null {
  const seen = rowElement(listScrollsItself() ? around.through : around.now);
  const bottom = listScrollsItself() ? list.clientHeight : window.innerHeight;
  if (seen && offsetOf(list, seen) + seen.getBoundingClientRect().height + scrolledTo(list) <= bottom) return null;
  return spotAroundNow(list, around);
}

export function scrollToSpot(list: HTMLElement, spot: Spot): void {
  const row = rowElement(spot.row);
  if (!row) return;
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
  (listScrollsItself() ? list : window).scrollBy({ top: offsetOf(list, row) - spot.offset, behavior });
}

const inScript = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\x3c");
const OPENING_INPUTS = ["wheel", "touchmove", "mousedown", "keydown"];

export function openingScript(listTestId: string, placeKey: string, around: AroundNow | null): string {
  return `(()=>{const l=document.querySelector('[data-testid="${listTestId}"]'),a=${inScript(around)};if(!l)return;const place=()=>{try{`
    + `const w=matchMedia(${inScript(PANEL_SCREEN)}).matches,el=i=>document.getElementById(${inScript(ROW_ID)}+i),edge=w?l.getBoundingClientRect().top:0,at=()=>w?l.scrollTop:scrollY,`
    + `box=i=>{const r=el(i);if(!r)return null;const b=r.getBoundingClientRect(),s=b.top-edge;return{s,e:s+b.height}},put=(s,o)=>{if(w)l.scrollTop+=s-o;else scrollBy({top:s-o,behavior:"instant"})};`
    + `const hand=()=>{l.movedByHand=true};l.openingInput=hand;for(const e of ${inScript(OPENING_INPUTS)})addEventListener(e,hand,{once:true,passive:true});`
    + `let p=null;try{p=JSON.parse(sessionStorage.getItem(${inScript(TODAY_PLACE_KEY)}))}catch{}const t=performance.getEntriesByType("navigation")[0]?.type;`
    + `if(p&&p.key===${inScript(placeKey)}&&(p.throughRow||t==="reload"||t==="back_forward")){const r=w&&box(p.row);if(r)put(r.s,p.offset);return}`
    + `let f=0,h=l.clientHeight;if(!w){const b=l.closest("section")?.querySelector('[data-testid="${TODAY_BAR_ID}"]'),m=[document.querySelector("header"),b].map(x=>x?.getBoundingClientRect().height??0);if(b)b.style.top=Math.round(m[0])+"px";f=m[0]+m[1];h=innerHeight}`
    + `if(at()>1)return hand();if(!a||el(location.hash.slice(${ROW_ID.length + 1})))return;`
    + `const n=box(a.now),g=box(a.through)??n;if(!n||(w?g:n).e+at()<=h)return;const c=a.tops.map(box).filter(Boolean),q=c.find(x=>g.e-x.s<=h-f)??c.at(-1);if(!q)return;put(q.s,f-Math.min(Math.max(n.e-q.s-(h-f),0),n.s-q.s))`
    + `}finally{delete l.dataset.placing}};if(l.clientHeight)place();else new ResizeObserver((_,seen)=>{if(l.clientHeight){seen.disconnect();if("placing" in l.dataset)place()}}).observe(l)})()`;
}

export function finishOpening(list: HTMLElement & { openingInput?: () => void }): void {
  delete list.dataset.placing;
  if (!list.openingInput) return;
  for (const event of OPENING_INPUTS) window.removeEventListener(event, list.openingInput);
  delete list.openingInput;
}

// Constraint: set by openingScript. The browser moves the page too while fonts load, so a position proves nothing.
export function movedByHand(list: HTMLElement & { movedByHand?: boolean }): boolean {
  return list.movedByHand === true;
}

let wentBackTo: string | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    wentBackTo = window.location.href;
  });
}

export function cameBackHere(): boolean {
  return wentBackTo !== null && wentBackTo === window.location.href;
}

export function forgetGoingBack(): void {
  wentBackTo = null;
}

export function pageWasReopened(): boolean {
  const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return entry?.type === "reload" || entry?.type === "back_forward";
}

export function tabStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  try {
    return window.sessionStorage;
  } catch {
    return { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  }
}

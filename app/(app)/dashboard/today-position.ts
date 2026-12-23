import { TODAY_PLACE_KEY } from "@/lib/dashboard/today-place";

export const WIDE_SCREEN = "(min-width: 64rem)";
export const PEEK = 36;
export const ROW_ID = "appointment-";

export type Spot = { row: string; offset: number };

export function isWideScreen(): boolean {
  return window.matchMedia(WIDE_SCREEN).matches;
}

// Constraint: Safari does not keep the page still when something above grows, other browsers do.
export function keepsItsOwnPlace(): boolean {
  return !isWideScreen() && CSS.supports("overflow-anchor", "auto");
}

export function rowElement(id: string): HTMLElement | null {
  return document.getElementById(ROW_ID + id);
}

function topEdge(list: HTMLElement): number {
  return isWideScreen() ? list.getBoundingClientRect().top : 0;
}

function offsetOf(list: HTMLElement, row: HTMLElement): number {
  return row.getBoundingClientRect().top - topEdge(list);
}

export function startsAtOrBelowTop(list: HTMLElement, id: string): boolean {
  const row = rowElement(id);
  return row !== null && offsetOf(list, row) >= -1;
}

export function firstVisibleRow(list: HTMLElement): Spot | null {
  const bottom = isWideScreen() ? list.clientHeight : window.innerHeight;
  for (const row of list.querySelectorAll<HTMLElement>(`[id^="${ROW_ID}"]`)) {
    const { height } = row.getBoundingClientRect();
    const offset = offsetOf(list, row);
    if (height > 0 && offset + height > 1) return offset < bottom ? { row: row.id.slice(ROW_ID.length), offset } : null;
  }
  return null;
}

export function scrolledTo(list: HTMLElement): number {
  return isWideScreen() ? list.scrollTop : window.scrollY;
}

export function rowToHold(list: HTMLElement, inUse: string | null): Spot | null {
  const seen = firstVisibleRow(list);
  if (!seen) return null;
  const bottom = isWideScreen() ? list.clientHeight : window.innerHeight;
  const spotOf = (row: HTMLElement): Spot => ({ row: row.id.slice(ROW_ID.length), offset: offsetOf(list, row) });
  const used = inUse === null ? null : rowElement(inUse);
  if (used) {
    const spot = spotOf(used);
    if (spot.offset < bottom && spot.offset + used.getBoundingClientRect().height > 0) return spot;
  }
  if (seen.offset >= -1) return seen;
  const whole = [...list.querySelectorAll<HTMLElement>(`[id^="${ROW_ID}"]`)].map(spotOf).find((spot) => spot.offset >= -1);
  return whole && whole.offset < bottom ? whole : seen;
}

export function rowOf(target: EventTarget | null): string | null {
  return (target instanceof Element && target.closest(`[id^="${ROW_ID}"]`)?.id.slice(ROW_ID.length)) || null;
}

export function putRowAt(list: HTMLElement, spot: Spot): void {
  const row = rowElement(spot.row);
  if (!row) return;
  const moved = offsetOf(list, row) - spot.offset;
  if (Math.abs(moved) < 0.1) return;
  if (isWideScreen()) list.scrollTop += moved;
  else window.scrollBy({ top: moved, behavior: "instant" });
}

export function scrollToRow(list: HTMLElement, row: HTMLElement, coveredAbove: number): void {
  const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
  const away = offsetOf(list, row);
  if (isWideScreen()) list.scrollBy({ top: away - PEEK, behavior });
  else window.scrollBy({ top: away - coveredAbove, behavior });
}

const inScript = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\x3c");

export function openingScript(listTestId: string, placeKey: string): string {
  return `(()=>{const l=document.querySelector('[data-testid="${listTestId}"]');if(!l)return;const place=()=>{try{if(!matchMedia(${inScript(WIDE_SCREEN)}).matches)return;const p=JSON.parse(sessionStorage.getItem(${inScript(TODAY_PLACE_KEY)})),t=performance.getEntriesByType("navigation")[0]?.type;if(!p||p.key!==${inScript(placeKey)}||!(p.throughRow||t==="reload"||t==="back_forward"))return;const r=document.getElementById(${inScript(ROW_ID)}+p.row);if(!r)return;l.scrollTop+=r.getBoundingClientRect().top-l.getBoundingClientRect().top-p.offset;l.placedAt=l.scrollTop}catch{}finally{delete l.dataset.placing}};if(l.clientHeight)place();else new ResizeObserver((_,seen)=>{if(l.clientHeight){seen.disconnect();if("placing" in l.dataset)place()}}).observe(l)})()`;
}

export function placedByScript(list: HTMLElement & { placedAt?: number }): "untouched" | "moved" | null {
  if (list.placedAt === undefined) return null;
  return Math.abs(list.scrollTop - list.placedAt) < 1 ? "untouched" : "moved";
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

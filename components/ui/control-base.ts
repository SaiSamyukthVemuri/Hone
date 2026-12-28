export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export const CONTROL_MIN_TOUCH =
  "inline-flex items-center justify-center min-h-[44px]";

export const CONTROL_COMPACT_FINE_POINTER = "pointer-fine:min-h-8";

export const FOCUS_RING =
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2 " +
  "focus-visible:ring-focus-ring focus-visible:ring-offset-surface";

export const NAV_ROW_FOCUS = "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-inset";
export const NAV_ROW_FEEDBACK = cx(
  "hover:bg-neutral-100 active:bg-neutral-200 dark:hover:bg-neutral-900 dark:active:bg-neutral-800",
  NAV_ROW_FOCUS,
);

export const NAV_ROW_FEEDBACK_ON_DARK = cx(
  "hover:bg-neutral-800 hover:text-white active:bg-neutral-700 active:text-white",
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-inset",
);

export const TEXT_LINK_FEEDBACK = cx(
  "rounded-sm hover:text-neutral-900 hover:underline active:text-neutral-950 dark:hover:text-neutral-100 dark:active:text-white",
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
);

export const ACK_PRESS = "active:outline-2 active:-outline-offset-2 active:outline-current";

export const PRESS_TRANSITION = "hone-transition-press";

export const DISCLOSURE_ROW_FEEDBACK = cx("hover:bg-surface-sunken active:bg-line", NAV_ROW_FOCUS, PRESS_TRANSITION);
export const UI_TRANSITION = "hone-transition-ui";

export const INTERACTIVE_CARD = cx(
  "cursor-pointer hover:border-line-strong hover:shadow-lift",
  "active:border-line-strong active:bg-surface-sunken active:shadow-none",
  NAV_ROW_FOCUS,
  UI_TRANSITION,
);

export const COVER_LINK = cx("after:absolute after:inset-0 after:rounded-[inherit]", "focus-visible:outline-hidden focus-visible:after:ring-2 focus-visible:after:ring-focus-ring focus-visible:after:ring-inset");

export const INTERACTIVE_ROW = cx(
  "[&:where(a,button,:has(a[href],button))]:hover:bg-surface-sunken",
  "[&:is(a,button):active,&:has(:is(a[href],button):active)]:bg-line",
  NAV_ROW_FOCUS,
  UI_TRANSITION,
);

export const DISCLOSURE_CHEVRON = cx("group-open:rotate-180", UI_TRANSITION);

export function tabIndicatorClass(active: boolean): string {
  return cx(UI_TRANSITION, "hone-tab-line origin-center bg-fg", active ? "opacity-100" : "scale-x-50 opacity-0");
}

export const CHART_MARK = "hone-chart-mark";

export const CONTROL_DISABLED =
  "disabled:cursor-not-allowed disabled:opacity-50";

export const LEAF_CONTROL_PRESS = cx(
  "hone-press-target motion-reduce:active:scale-100",
  PRESS_TRANSITION,
);

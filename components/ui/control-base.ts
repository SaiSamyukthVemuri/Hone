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

export const CONTROL_DISABLED =
  "disabled:cursor-not-allowed disabled:opacity-50";

export const LEAF_CONTROL_PRESS = cx(
  "active:scale-[0.98] motion-reduce:active:scale-100",
  PRESS_TRANSITION,
);

export const SURFACE_PRESS = cx("active:bg-surface-sunken", PRESS_TRANSITION);

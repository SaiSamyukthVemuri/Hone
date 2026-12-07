
export const SETTINGS_HEADING_SELECTOR = "[data-settings-heading]";

export function focusIsNowhere(
  active: Element | null,
  body: Element | null,
  root: Element | null,
): boolean {
  return active === null || active === body || active === root;
}

type HeadingRoot = {
  querySelector: (selector: string) => HTMLElement | null;
};

export function focusSettingsHeading(
  root: HeadingRoot | null,
  active: Element | null,
): boolean {
  const heading = root?.querySelector(SETTINGS_HEADING_SELECTOR) ?? null;
  if (!heading) return false;
  if (active === heading) return true;
  heading.focus({ preventScroll: true });
  return true;
}

export function stayFocusTarget(args: {
  drawerWasOpen: boolean;
  isDesktop: boolean;
}): "menu" | "anchor" {
  return args.drawerWasOpen && !args.isDesktop ? "menu" : "anchor";
}

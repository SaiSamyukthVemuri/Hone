const CONTROL = "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])";

export function firstInvalid<K extends string>(order: readonly K[], errors: Partial<Record<K, string | undefined>>): K | null {
  return order.find((key) => Boolean(errors[key])) ?? null;
}

export function revealField(id: string): boolean {
  const target = document.getElementById(id);
  if (!target) return false;
  for (let node = target.parentElement; node; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement && !node.open) node.open = true;
  }
  const focusable = target.matches(CONTROL) || target.hasAttribute("tabindex") ? target : target.querySelector<HTMLElement>(CONTROL) ?? target;
  const frame = target.closest<HTMLElement>("[data-question]") ?? focusable;
  const fits = frame.getBoundingClientRect().height <= window.innerHeight * 0.8;
  frame.scrollIntoView?.({ block: fits ? "center" : "start", behavior: scrollBehavior() });
  focusable.focus({ preventScroll: true });
  return true;
}

export function revealTop(top: HTMLElement, focus: HTMLElement = top): void {
  top.scrollIntoView?.({ block: "start", behavior: scrollBehavior() });
  focus.focus({ preventScroll: true });
}

function scrollBehavior(): ScrollBehavior {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true ? "auto" : "smooth";
}

export function revealFirstInvalid<K extends string>(
  order: readonly K[],
  errors: Partial<Record<K, string | undefined>>,
  idFor: (key: K) => string = (key) => key,
): K | null {
  const key = firstInvalid(order, errors);
  if (key) requestAnimationFrame(() => revealField(idFor(key)));
  return key;
}

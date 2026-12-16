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
  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  focusable.scrollIntoView?.({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
  focusable.focus({ preventScroll: true });
  return true;
}

// Every onboarding form reports a missing answer the same way: the first one in form order, opened, in view and focused.
export function revealFirstInvalid<K extends string>(
  order: readonly K[],
  errors: Partial<Record<K, string | undefined>>,
  idFor: (key: K) => string = (key) => key,
): K | null {
  const key = firstInvalid(order, errors);
  if (key) requestAnimationFrame(() => revealField(idFor(key)));
  return key;
}

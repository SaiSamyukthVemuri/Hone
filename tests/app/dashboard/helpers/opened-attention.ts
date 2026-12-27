import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

/** The panel as a person sees it after pressing the one button that shows the rest. Needs `@vitest-environment jsdom`. */
export function openedAttention(panel: ReactNode): string {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(panel));
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="needs-attention-toggle"][aria-expanded="false"]');
  if (toggle) act(() => toggle.click());
  const html = host.innerHTML;
  act(() => root.unmount());
  return html;
}

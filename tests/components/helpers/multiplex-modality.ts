import { act } from "react";

export const MULTIPLEX_VALUE = "Multiplex";

export const modalitySelect = (host: HTMLElement) => host.querySelector<HTMLSelectElement>('[data-testid="modality-select"]');

const setSelect = (sel: HTMLSelectElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(sel, value);
  sel.dispatchEvent(new Event("change", { bubbles: true }));
};

export const modeButton = (host: HTMLElement, label: string) =>
  Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (b) => b.textContent?.trim() === label && !(b.getAttribute("data-testid") ?? "").startsWith("machine-mode-"),
  );

export async function ensureThermolysis(host: HTMLElement) {
  const t = modeButton(host, "Thermolysis");
  if (!t || t.disabled || t.className.includes("bg-neutral-900")) return;
  if (t && !t.disabled) await act(async () => { t.click(); });
}

export type MultiplexPill = {
  readonly disabled: boolean;
  readonly textContent: string;
  getAttribute(name: string): string | null;
  click(): void;
};

export function multiplexPill(host: HTMLElement): MultiplexPill | null {
  const sel = modalitySelect(host);
  const opt = sel ? Array.from(sel.options).find((o) => o.value === MULTIPLEX_VALUE) : undefined;
  if (!sel || !opt) return null;
  return {
    get disabled() { return sel.disabled; },
    textContent: opt.textContent ?? "",
    getAttribute: (n) => (n === "aria-pressed" ? (sel.value === MULTIPLEX_VALUE ? "true" : "false") : null),
    click: () => setSelect(sel, sel.value === MULTIPLEX_VALUE ? "" : MULTIPLEX_VALUE),
  };
}

export async function chooseMultiplex(host: HTMLElement) {
  await ensureThermolysis(host);
  await act(async () => { multiplexPill(host)!.click(); });
}

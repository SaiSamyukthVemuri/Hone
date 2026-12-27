import { act, type ReactElement } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";

let host: HTMLElement | undefined;
let root: Root | undefined;

export const page = () => host!;

// The page as the server drew it, what a person or the browser does to it, and only then the page's own code.
export async function startAfter(drawn: ReactElement, before: () => void = () => {}): Promise<void> {
  host = document.body.appendChild(document.createElement("div"));
  host.innerHTML = renderToString(drawn);
  before();
  await act(async () => { root = hydrateRoot(host!, drawn); });
}

export async function leavePage(): Promise<void> {
  await act(async () => root?.unmount());
  host?.remove();
  host = root = undefined;
}

export function field<T extends Element = HTMLInputElement>(selector: string): T {
  const found = page().querySelector<T>(selector);
  if (!found) throw new Error(`no field ${selector}`);
  return found;
}

export async function press(name: string): Promise<void> {
  const button = [...page().querySelectorAll("button")].find((b) => b.textContent?.includes(name));
  if (!button) throw new Error(`no button ${name}`);
  await act(async () => { button.click(); });
}

export async function send(): Promise<void> {
  await act(async () => { field<HTMLFormElement>("form").requestSubmit(); });
}

export const strictBoxes = () => [...page().querySelectorAll<HTMLInputElement>("input[type=checkbox], #finish-signature")];
export const takesNoTap = (box: Element) => box.closest("[inert]") !== null;

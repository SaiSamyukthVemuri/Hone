// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { AreaExample, VisitsExample } from "@/scripts/hone-demo/fixture";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

it("shows two treated areas with the same side after applying the shared choice", () => {
  act(() => root.render(createElement(AreaExample)));
  function press(selector: string) {
    const button = document.querySelector<HTMLButtonElement>(selector);
    expect(button).not.toBeNull();
    act(() => button!.click());
  }
  press('[data-area-choice="Cheeks"]');
  press('[data-testid="laterality-Cheeks-left"]');
  press('[data-area-choice="Jawline"]');
  const left = () => document.querySelectorAll('[data-side-options] [aria-pressed="true"]');
  expect([...left()].map(button => button.textContent)).toContain("Left");
  expect([...left()].map(button => button.textContent)).not.toEqual(["Left", "Left"]);
  press('[data-testid="apply-all-left"]');
  expect([...left()].map(button => button.textContent)).toEqual(["Left", "Left"]);
});

it("opens the same monthly comparison used for the two chart lines", () => {
  act(() => root.render(createElement(VisitsExample)));
  const details = document.querySelector("details")!;
  expect(details.open).toBe(false);
  details.querySelector("summary")!.click();
  expect(details.open).toBe(true);
  const rows = [...details.querySelectorAll("tbody tr")];
  expect(rows).toHaveLength(5);
  expect([...rows.at(-1)!.children].map(cell => cell.textContent)).toEqual(["May", "85", "63"]);
});

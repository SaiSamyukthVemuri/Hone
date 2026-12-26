// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PurchaseReview } from "@/components/billing/purchase-review";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";

let root: Root, box: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  box = document.body.appendChild(document.createElement("form"));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});
const show = (props: Parameters<typeof PurchaseReview>[0]) => act(() => root.render(createElement(PurchaseReview, props)));
const press = (selector: string) => act(() => box.querySelector<HTMLElement>(selector)!.click());
const sent = (name: string) => new FormData(box as HTMLFormElement).get(name);

it("explains only the chosen country", () => {
  show({ plan: "solo" });
  expect(box.textContent).not.toContain("Your clients");
  expect(box.textContent).not.toContain("HIPAA");
  press('[value="CA"]');
  expect(box.querySelector('[role="status"]')!.textContent).toBe("Your clients pay in CAD. Hone bills you in USD.");
  expect(box.textContent).not.toContain("HIPAA");
  press('[value="US"]');
  expect(box.textContent).toContain("Hone does not sign HIPAA business associate agreements. Do not subscribe if your studio needs one from its software.");
  expect(box.querySelector('[role="status"]')!.textContent).toBe("Your clients and your Hone subscription use USD.");
  expect(sent("country")).toBe("US");
});

it("another plan changes the summary and asks for the charge agreement again", () => {
  show({ plan: "solo" });
  expect(sent("plan")).toBe("solo");
  press('[name="charge_consent"]');
  press('[name="consent"]');
  expect(sent("charge_consent")).toBe(chargeConsentValue("solo"));
  act(() => [...box.querySelectorAll("button")].find((b) => b.textContent!.includes("Change plan"))!.click());
  expect(sent("plan")).toBe("solo");
  press('[name="plan"][value="studio"]');
  expect(sent("plan")).toBe("studio");
  expect(box.textContent).toContain("Today you pay $99 USD");
  expect(box.textContent).not.toContain("Today you pay $49 USD");
  expect(sent("charge_consent")).toBeNull();
  expect(sent("consent")).not.toBeNull();
  press('[name="charge_consent"]');
  expect(sent("charge_consent")).toBe(chargeConsentValue("studio"));
});

it("a purchase of one fixed plan has no way to change it", () => {
  show({ plan: "studio", changeable: false });
  expect(box.textContent).not.toContain("Change plan");
  expect(sent("plan")).toBe("studio");
});

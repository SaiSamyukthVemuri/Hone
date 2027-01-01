// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PlanChoice } from "@/components/billing/plan-choice";
import { chargeConsentValue } from "@/lib/subscriptions/charge-consent";
import type { PlanKey } from "@/lib/subscriptions/plans";
import { renewalDay } from "@/lib/subscriptions/renewal-day";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLFormElement;
let root: Root;
const choice = (plan: PlanKey | null) => createElement(PlanChoice, { plan } as ComponentProps<typeof PlanChoice>, "country");
const box = () => host.querySelector<HTMLInputElement>('input[name="charge_consent"]');
const plan = (key: PlanKey) => host.querySelector<HTMLInputElement>(`input[name="plan"][value="${key}"]`)!;
const press = (input: HTMLInputElement) => act(async () => input.click());
beforeEach(() => { host = document.body.appendChild(document.createElement("form")); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("another plan has another charge: the box shows its amount and is empty again", async () => {
  root = createRoot(host);
  await act(async () => root.render(choice("solo")));
  expect(host.textContent).toContain("Today you pay $49 USD for the first month of the Solo plan");
  await press(box()!);
  expect(new FormData(host).get("charge_consent")).toBe(chargeConsentValue("solo"));
  await press(plan("studio"));
  expect(host.textContent).toContain("Today you pay $99 USD for the first month of the Studio plan");
  expect(box()!.checked).toBe(false);
  expect(new FormData(host).get("charge_consent")).toBeNull();
  await press(box()!);
  expect(new FormData(host).get("charge_consent")).toBe(chargeConsentValue("studio"));
});

it("no plan chosen: no charge box until there is one", async () => {
  root = createRoot(host);
  await act(async () => root.render(choice(null)));
  expect(box()).toBeNull();
  await press(plan("solo"));
  expect(box()!.required).toBe(true);
  expect(host.textContent).toContain(`If you pay today, your next payment is on ${renewalDay(new Date())}.`);
});

it("a plan the browser had already changed before the page was ready is the plan the box names", async () => {
  host.innerHTML = renderToString(choice("solo"));
  plan("studio").checked = true;
  await act(async () => { root = hydrateRoot(host, choice("solo")); });
  expect(plan("studio").checked).toBe(true);
  expect(host.textContent).toContain("Today you pay $99 USD for the first month of the Studio plan");
});

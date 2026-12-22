// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

import { JourneyChoices } from "@/app/(app)/message-preview/JourneyChoices";
import type { JourneyChoices as Choices } from "@/lib/message-preview/choices";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;
beforeEach(() => replace.mockClear());
afterEach(() => { act(() => root?.unmount()); host.remove(); });

const start: Choices = { serviceId: "a", path: "studio_booked", date: "2026-10-14", time: "10:00", intake: "none", agreedToTexts: true };
async function mount(choices = start) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(JourneyChoices, { choices, services: [{ id: "a", name: "Consultation" }, { id: "b", name: "Electrolysis" }], bounds: { min: "2026-10-07", max: "2027-10-08" } } as never, "steps")));
}
const field = (name: string) => host.querySelector<HTMLInputElement | HTMLSelectElement>(`[name=${name}]`)!;
const set = (name: string, value: string) => act(async () => {
  const el = field(name);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});
const wentTo = () => new URL(replace.mock.lastCall![0] as string, "https://hone.example.test").searchParams;

describe("the visit form", () => {
  it("every control has a label", async () => {
    await mount();
    for (const name of ["service", "how", "date", "time", "intake", "texts"]) expect(field(name).labels!.length, name).toBeGreaterThan(0);
  });

  it("a new service keeps the other choices", async () => {
    await mount();
    await set("service", "b");
    expect(Object.fromEntries(wentTo())).toEqual({ service: "b", how: "studio_booked", date: "2026-10-14", time: "10:00", intake: "none", texts: "yes" });
  });

  it("a half-typed or past date changes nothing", async () => {
    await mount();
    await set("date", "");
    await set("date", "2026-01-01");
    expect(replace).not.toHaveBeenCalled();
    await set("date", "2026-11-03");
    expect(wentTo().get("date")).toBe("2026-11-03");
  });

  it("asks about the intake form only where the answer changes the messages", async () => {
    await mount({ ...start, path: "online_new" });
    expect(field("intake")).toBeNull();
  });

  it("the agreement switch changes the preview", async () => {
    await mount();
    await act(async () => (field("texts") as HTMLInputElement).click());
    expect(wentTo().get("texts")).toBe("no");
  });
});

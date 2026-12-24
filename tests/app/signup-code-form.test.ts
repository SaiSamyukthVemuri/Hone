// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SignupForm } from "@/app/signup/SignupForm";
const h = vi.hoisted(() => ({ start: vi.fn(), confirm: vi.fn() }));
vi.mock("@/app/signup/actions", () => ({
  startOwnerSignIn: h.start,
  confirmOwnerCode: h.confirm,
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(vi.clearAllMocks);
it("keeps the Studio tier while an owner requests, retries, and submits the emailed code", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(createElement(SignupForm, { plan: "studio" })),
    );
    expect(host.textContent).toContain("$99 USD/month");
    const fill = (input: HTMLInputElement, value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const submit = () =>
      act(async () => {
        host
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          );
      });
    h.start.mockResolvedValue({ ok: true });
    fill(host.querySelector('input[type="email"]')!, "owner@example.test");
    await submit();
    expect(h.start).toHaveBeenCalledWith("studio", "owner@example.test");
    h.confirm.mockResolvedValue({ ok: false, error: "That code expired." });
    fill(host.querySelector('input[autocomplete="one-time-code"]')!, "123456");
    await submit();
    expect(host.textContent).toContain("That code expired.");
    expect(h.confirm).toHaveBeenCalledWith(
      "studio",
      "owner@example.test",
      "123456",
    );
    expect(host.querySelector("select")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

// Sam (6 Dec): Solo or Studio is chosen IN the signup form. "Change plan" changes the selection in place and keeps
// whatever the owner already typed (email, code), and the plan in force at submit time is the one carried to Checkout.
async function mount(props: { plan: "solo" | "studio" | null; mode?: "start" | "signin" }) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(SignupForm, props)));
  const fill = (input: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
  const submit = () =>
    act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
  const radio = (plan: string) => host.querySelector<HTMLInputElement>(`input[type="radio"][value="${plan}"]`);
  const done = () => { act(() => root.unmount()); host.remove(); };
  return { host, fill, click, submit, button, radio, done };
}

it("changes the plan in place, keeping the email and the code already entered, and submits the new plan", async () => {
  const f = await mount({ plan: "solo" });
  try {
    expect(f.host.textContent).toContain("$49 USD/month");
    expect(f.host.querySelector('a[href="/pricing"]')).toBeNull();
    h.start.mockResolvedValue({ ok: true });
    f.fill(f.host.querySelector('input[type="email"]')!, "owner@example.test");
    await f.submit();
    f.fill(f.host.querySelector('input[autocomplete="one-time-code"]')!, "654321");
    await f.click(f.button("Change plan")!);
    await f.click(f.radio("studio")!);
    expect(f.host.textContent).toContain("$99 USD/month");
    expect(f.host.querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe("owner@example.test");
    expect(f.host.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!.value).toBe("654321");
    h.confirm.mockResolvedValue({ ok: false, error: "That code expired." });
    await f.submit();
    expect(h.confirm).toHaveBeenCalledWith("studio", "owner@example.test", "654321");
  } finally {
    f.done();
  }
});

it("Google sign-in carries the plan selected in the form", async () => {
  const f = await mount({ plan: "studio" });
  try {
    h.start.mockResolvedValue({ ok: false, error: "no" });
    await f.click(f.button("Change plan")!);
    await f.click(f.radio("solo")!);
    await f.click(f.button("Continue with Google")!);
    expect(h.start).toHaveBeenCalledWith("solo", undefined);
  } finally {
    f.done();
  }
});

it("with no plan in the link, the choice is open and nothing is sent until a plan is chosen", async () => {
  const f = await mount({ plan: null, mode: "start" });
  try {
    expect(f.host.textContent).toContain("Start your studio");
    expect(f.radio("solo")).not.toBeNull();
    expect(f.radio("studio")).not.toBeNull();
    f.fill(f.host.querySelector('input[type="email"]')!, "owner@example.test");
    await f.submit();
    expect(h.start).not.toHaveBeenCalled();
    expect(f.host.textContent).toContain("Choose Solo or Studio");
    await f.click(f.radio("studio")!);
    h.start.mockResolvedValue({ ok: true });
    await f.submit();
    expect(h.start).toHaveBeenCalledWith("studio", "owner@example.test");
  } finally {
    f.done();
  }
});

it("sign-in mode shows no plan choice and signs in as a returning owner", async () => {
  const f = await mount({ plan: null, mode: "signin" });
  try {
    expect(f.host.textContent).toContain("Sign in to your studio");
    expect(f.radio("solo")).toBeNull();
    h.start.mockResolvedValue({ ok: true });
    f.fill(f.host.querySelector('input[type="email"]')!, "owner@example.test");
    await f.submit();
    expect(h.start).toHaveBeenCalledWith("signin", "owner@example.test");
  } finally {
    f.done();
  }
});

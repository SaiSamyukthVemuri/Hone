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
    fill(host.querySelector('input[autocomplete="one-time-code"]')!, "12345678");
    await submit();
    expect(host.textContent).toContain("That code expired.");
    expect(h.confirm).toHaveBeenCalledWith(
      "studio",
      "owner@example.test",
      "12345678",
    );
    expect(host.querySelector("select")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

// Sam (6 Dec): Solo or Studio is chosen IN the signup form. "Change plan" changes the selection in place and keeps
// whatever the owner already typed (email, code), and the plan in force at submit time is the one carried to Checkout.
async function mount(props: { plan: "solo" | "studio" | null; mode?: "start" | "signin"; linkRefused?: boolean; botCheckKey?: string }) {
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
    f.fill(f.host.querySelector('input[autocomplete="one-time-code"]')!, "87654321");
    await f.click(f.button("Change plan")!);
    await f.click(f.radio("studio")!);
    expect(f.host.textContent).toContain("$99 USD/month");
    expect(f.host.querySelector<HTMLInputElement>('input[type="email"]')!.value).toBe("owner@example.test");
    expect(f.host.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!.value).toBe("87654321");
    h.confirm.mockResolvedValue({ ok: false, error: "That code expired." });
    await f.submit();
    expect(h.confirm).toHaveBeenCalledWith("studio", "owner@example.test", "87654321");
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

it("holds back the next code for a minute, says so, and then lets the buyer ask again", async () => {
  vi.useFakeTimers();
  const f = await mount({ plan: "solo" });
  try {
    h.start.mockResolvedValue({ ok: true });
    f.fill(f.host.querySelector('input[type="email"]')!, "owner@example.test");
    await f.submit();
    expect(f.host.textContent).toContain("Only the newest code works.");
    expect(f.host.textContent).toContain("spam folder");
    expect(f.button("Resend code in 60 s")!.disabled).toBe(true);
    for (let i = 0; i < 60; i++) await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(f.button("Resend code")!.disabled).toBe(false);
    await f.click(f.button("Resend code")!);
    expect(h.start).toHaveBeenCalledTimes(2);
    expect(f.button("Resend code in 60 s")!.disabled).toBe(true);
  } finally {
    f.done();
    vi.useRealTimers();
  }
});

it("a second press while the first request runs sends nothing more", async () => {
  const f = await mount({ plan: "solo" });
  try {
    let answer!: (r: { ok: boolean }) => void;
    h.start.mockReturnValue(new Promise((r) => { answer = r; }));
    f.fill(f.host.querySelector('input[type="email"]')!, "owner@example.test");
    const form = f.host.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(f.button("Send me a code")!.disabled).toBe(true);
    await f.click(f.button("Send me a code")!);
    await f.submit();
    expect(h.start).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ok: true }));
  } finally {
    f.done();
  }
});

it("keeps the submitted address and code stable until the request settles, then allows edits after failure", async () => {
  const f = await mount({ plan: "solo" });
  try {
    const email = f.host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const send = Promise.withResolvers<{ ok: true }>();
    h.start.mockReturnValueOnce(send.promise);
    f.fill(email, "owner@example.test");
    await f.submit();
    expect(email.matches(":read-only")).toBe(true);
    await act(async () => send.reject(new TypeError("Failed to fetch")));
    expect(f.host.textContent).toMatch(/couldn.t reach Hone/i);
    expect(email.matches(":read-write")).toBe(true);

    h.start.mockResolvedValueOnce({ ok: true });
    await f.submit();
    const code = f.host.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!;
    const verify = Promise.withResolvers<{ ok: false; error: string }>();
    h.confirm.mockReturnValueOnce(verify.promise);
    f.fill(code, "12345678");
    await f.submit();
    expect(code.matches(":read-only")).toBe(true);
    await f.submit();
    expect(h.confirm).toHaveBeenCalledTimes(1);
    await act(async () => verify.reject(new TypeError("Failed to fetch")));
    expect(code.matches(":read-write")).toBe(true);
    expect(code.value).toBe("12345678");
  } finally {
    f.done();
  }
});

it("says so when a request fails for a reason no connection check recognises", async () => {
  const f = await mount({ plan: "solo" });
  try {
    h.start.mockRejectedValueOnce(new Error('Server Action "abc" was not found on the server.'));
    f.fill(f.host.querySelector('input[type="email"]')!, "owner@example.test");
    await f.submit();
    expect(f.host.querySelector('[role="status"]')!.textContent).toMatch(/couldn.t reach Hone/i);
    expect(f.button("Send me a code")!.disabled).toBe(false);
  } finally {
    f.done();
  }
});

it("says that an expired or used link needs a new code", async () => {
  const f = await mount({ plan: null, mode: "start", linkRefused: true });
  try {
    expect(f.host.textContent).toContain("That link has expired or was already used.");
  } finally {
    f.done();
  }
});

it("with the bot check, each request carries its own token; without it nothing is loaded", async () => {
  const plain = await mount({ plan: "solo" });
  expect(document.querySelector('script[src*="challenges.cloudflare.com"]')).toBeNull();
  plain.done();
  let options: Record<string, (v?: string) => void> = {};
  const turnstile = {
    render: vi.fn((_box: HTMLElement, o: Record<string, unknown>) => { options = o as typeof options; options.callback("tok-1"); return "w1"; }),
    reset: vi.fn(() => options.callback("tok-2")),
    remove: vi.fn(),
  };
  window.turnstile = turnstile;
  const f = await mount({ plan: "solo", botCheckKey: "0x4AAAAAAAfixturefixture01" });
  try {
    h.start.mockResolvedValue({ ok: false, error: "no" });
    f.fill(f.host.querySelector('input[type="email"]')!, "owner@example.test");
    await f.submit();
    await f.submit();
    expect(h.start.mock.calls.map((c) => c[2])).toEqual(["tok-1", "tok-2"]);
    await act(async () => options["error-callback"]());
    expect(f.host.textContent).toContain("The security check did not load.");
    await f.submit();
    expect(h.start.mock.calls.length).toBe(3);
  } finally {
    f.done();
    delete window.turnstile;
  }
  expect(turnstile.remove).toHaveBeenCalledWith("w1");
});

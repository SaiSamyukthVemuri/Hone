// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ send: vi.fn(), verify: vi.fn(), google: vi.fn() }));
vi.mock("@/app/(auth)/login/actions", () => ({ requestPractitionerMagicLinkAction: h.send, verifyLoginCodeAction: h.verify }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { signInWithOAuth: h.google } }) }));
import LoginForm from "@/app/(auth)/login/LoginForm";
import { LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMAIL = "owner@example.test";
let host: HTMLElement;
let root: Root;
const field = (selector: string) => host.querySelector<HTMLInputElement>(selector);
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name);
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const press = (name: string) => act(async () => { button(name)!.click(); });

async function fillLogin(codeEntryEnabled: boolean, botCheckKey?: string) {
  await act(async () => root.render(createElement(LoginForm, { googleEnabled: true, codeEntryEnabled, signInRefused: false, botCheckKey })));
  act(() => field('input[type="checkbox"]')!.click());
  type(field("#login-email")!, EMAIL);
}

async function askForEmail(codeEntryEnabled: boolean, botCheckKey?: string) {
  await fillLogin(codeEntryEnabled, botCheckKey);
  await submit();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.send.mockResolvedValue({ ok: true });
  h.verify.mockResolvedValue({ ok: false, error: LOGIN_CODE_FAILED_MESSAGE });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it.each(["email", "google"])("allows a retry after %s sign-in loses the connection", async (method) => {
  await fillLogin(true);
  const request = method === "email" ? h.send : h.google;
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await press(method === "email" ? "Send magic link" : "Continue with Google");
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/couldn.t reach Hone/i);
  expect(field("#login-email")!.value).toBe(EMAIL);
  expect(button("Continue with Google")!.disabled).toBe(false);
  await press("Send magic link");
  expect(host.textContent).toContain("Check your email.");
});

it.each(["email", "google"])("does not start two sign-ins when %s and another option arrive together", async (method) => {
  await fillLogin(true);
  h.google.mockResolvedValue({ error: null });
  const google = button("Continue with Google")!;
  const email = button("Send magic link")!;
  const first = method === "email" ? email : google;
  await act(async () => {
    first.click();
    first.click();
    (method === "email" ? google : email).click();
  });
  expect(h.send).toHaveBeenCalledTimes(method === "email" ? 1 : 0);
  expect(h.google).toHaveBeenCalledTimes(method === "google" ? 1 : 0);
});

it("ignores another submit while a link or code request is pending", async () => {
  const send = Promise.withResolvers<{ ok: true }>();
  h.send.mockReturnValueOnce(send.promise);
  await askForEmail(true);
  await press("Sending");
  await submit();
  expect(h.send).toHaveBeenCalledTimes(1);
  await act(async () => send.resolve({ ok: true }));

  const verify = Promise.withResolvers<{ ok: false; error: string }>();
  h.verify.mockReturnValueOnce(verify.promise);
  type(field("#login-code")!, "12345678");
  const codeForm = host.querySelector("form")!;
  await act(async () => {
    codeForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    codeForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await submit();
  expect(h.verify).toHaveBeenCalledTimes(1);
  await act(async () => verify.resolve({ ok: false, error: LOGIN_CODE_FAILED_MESSAGE }));
  expect(button("Sign in")!.disabled).toBe(false);
});

// A tab left open across a deploy fails with a message no connection check recognises.
it.each(["Send magic link", "Continue with Google", "Sign in"])("lets someone try again after %s fails for an unrecognised reason", async (name) => {
  await fillLogin(true);
  if (name === "Sign in") {
    await submit();
    type(field("#login-code")!, "12345678");
  }
  const failure = new Error('Server Action "abc" was not found on the server.');
  for (const request of [h.send, h.verify, h.google]) request.mockRejectedValue(failure);
  await press(name);
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/couldn.t reach Hone/i);
  expect(button(name)!.disabled).toBe(false);
});

describe("after the email is sent, code entry on", () => {
  it("offers the code beside the link, with the address kept", async () => {
    await askForEmail(true);
    expect(host.textContent).toContain("Check your email.");
    expect(host.textContent).toContain(EMAIL);
    expect(host.textContent).toMatch(/open the link/i);
    expect(host.textContent).toMatch(/eight-digit code/);
    expect(field('input[type="email"]')).toBeNull();
    expect(document.activeElement).toBe(field("#login-code"));
    type(field("#login-code")!, "1234 5678");
    await submit();
    expect(h.verify).toHaveBeenCalledWith(EMAIL, "1234 5678");
  });

  it("a wrong code says so and stays in place, and a second try is possible", async () => {
    await askForEmail(true);
    type(field("#login-code")!, "00000000");
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(LOGIN_CODE_FAILED_MESSAGE);
    expect(host.textContent).toContain("Check your email.");
    expect(field("#login-code")!.disabled).toBe(false);
    type(field("#login-code")!, "12345678");
    await submit();
    expect(h.verify).toHaveBeenLastCalledWith(EMAIL, "12345678");
  });

  it("an answer that never arrives says so and leaves the code in place", async () => {
    await askForEmail(true);
    h.verify.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    type(field("#login-code")!, "12345678");
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/couldn.t reach Hone/i);
    expect(field("#login-code")!.value).toBe("12345678");
    expect(button("Sign in")!.disabled).toBe(false);
  });

  it("asking for a new email keeps the address, sends again and drops the old code", async () => {
    await askForEmail(true);
    type(field("#login-code")!, "12345678");
    await press("Ask for a new email");
    expect(field("#login-email")!.value).toBe(EMAIL);
    expect(button("Send magic link")!.disabled).toBe(false);
    await submit();
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.send).toHaveBeenLastCalledWith(EMAIL);
    expect(field("#login-code")!.value).toBe("");
  });
});

it("a new email needs a new robot check: it is drawn again and its own token is sent", async () => {
  let drawn = 0;
  window.turnstile = {
    render: (_box, options) => {
      drawn += 1;
      (options.callback as (token: string) => void)(`tok-${drawn}`);
      return `w${drawn}`;
    },
    reset: vi.fn(),
    remove: vi.fn(),
  };
  try {
    await askForEmail(true, "0x4AAAAAAAfixturefixture01");
    await press("Ask for a new email");
    await submit();
    expect(drawn).toBe(2);
    expect(h.send.mock.calls).toEqual([[EMAIL, "tok-1"], [EMAIL, "tok-2"]]);
  } finally {
    delete window.turnstile;
  }
});

it("with code entry off the notice is the one of today: a link, no field, no button", async () => {
  await askForEmail(false);
  expect(host.textContent).toContain(`Check your email.We sent a sign-in link to ${EMAIL}.Didn’t get it? Email hello@hone.care`);
  expect(host.querySelectorAll("input, button, form")).toHaveLength(0);
});

// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedNumberState } from "@/lib/sms/shared-number-setup";

const calls = vi.hoisted(() => ({ search: vi.fn(), select: vi.fn(), retry: vi.fn(), send: vi.fn(), check: vi.fn(), request: vi.fn(), refresh: vi.fn() }));
const DIR = "app/(app)/settings/integrations/text-messaging";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: calls.refresh }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  searchSenderNumbersAction: calls.search,
  selectSenderNumberAction: calls.select,
  retrySavedSenderNumberAction: calls.retry,
  sendTestNumberCodeAction: calls.send,
  checkTestNumberCodeAction: calls.check,
}));
vi.mock("@/app/(app)/settings/integrations/text-messaging/shared-number-actions", () => ({ requestSharedNumberAction: calls.request }));
import { NumberChoice } from "@/app/(app)/settings/integrations/text-messaging/NumberChoice";
import { SenderPicker } from "@/app/(app)/settings/integrations/text-messaging/SenderPicker";
import { SetupProgress } from "@/app/(app)/settings/integrations/text-messaging/SetupSteps";
import { SharedNumberSetup } from "@/app/(app)/settings/integrations/text-messaging/SharedNumberSetup";
import { TestNumberVerification } from "@/app/(app)/settings/integrations/text-messaging/TestNumberVerification";
import type { SetupFacts } from "@/app/(app)/settings/integrations/text-messaging/setup-steps";

const PREFILL = { displayName: "Maple Studio", helpContact: "help@maple.example" };
const MOBILE = "604 555 0101";
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const c of Object.values(calls)) c.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const show = (node: ReactNode) => act(async () => root.render(node));
const field = (name: string) => host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
const press = (label: string) => act(async () => button(label)!.click());
const tick = (name: string) => act(async () => field(name).click());
const fill = (name: string, value: string) =>
  act(async () => {
    const input = field(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const errorOf = (input: HTMLInputElement) => {
  expect(input.getAttribute("aria-invalid")).toBe("true");
  return document.getElementById(input.getAttribute("aria-describedby")!)!.textContent;
};
const step = (id: string) => host.querySelector(`[data-step="${id}"]`)?.getAttribute("data-step-state");
const facts = (over: Partial<SetupFacts> = {}): SetupFacts => ({
  country: "CA", path: "own", sender: null, resumable: false, claimedNumber: null, approval: "unknown", simulatedRegistration: null,
  detailsConfirmed: false, mobileVerified: false, shared: "not_requested", texting: "off", openStep: null, ...over,
});

describe("Canada: two choices first", () => {
  const choice = () => createElement(SetupProgress, { facts: facts({ path: "shared" }) } as never,
    createElement(NumberChoice, { shared: createElement("p", null, "SHARED"), own: createElement("p", null, "OWN") }));
  it("the shared number is recommended and preselected; choosing your own swaps the setup and its steps", async () => {
    await show(choice());
    const radios = [...host.querySelectorAll<HTMLInputElement>('input[name="numberChoice"]')];
    expect(radios.map((r) => [r.value, r.checked])).toEqual([["shared", true], ["own", false]]);
    expect(host.textContent).toContain("Use Hone's shared numberRecommended");
    expect(host.textContent).toContain("SHARED");
    expect(step("approval")).toBe("not_started");
    await act(async () => radios[1]!.click());
    expect(host.textContent).toContain("OWN");
    expect(host.textContent).not.toContain("SHARED");
    expect(step("approval")).toBeUndefined();
    expect(step("number")).toBe("in_progress");
  });
});

describe("the shared number request", () => {
  const setup = (state: SharedNumberState) => createElement(SharedNumberSetup, { state, prefill: PREFILL, timezone: "America/Vancouver" });
  it("shows the example text, the STOP and reply disclosures, and no number search or owner mobile", async () => {
    await show(setup({ kind: "not_requested" }));
    expect(host.textContent).toContain("Maple Studio: confirmed for");
    expect(host.textContent).toContain("texts from every studio on it stop for that phone");
    expect(host.textContent).toContain("Clients cannot reply to your studio on this number.");
    expect(field("areaCode")).toBeNull();
    expect(field("testDestination")).toBeNull();
    expect(host.textContent).not.toMatch(/toll-free|\$|fee|price/i);
  });
  it("a missing answer stays beside its field, takes focus, keeps typed values and sends nothing", async () => {
    await show(setup({ kind: "not_requested" }));
    await fill("helpContact", "not a contact");
    await press("Ask Hone to approve");
    expect(calls.request).not.toHaveBeenCalled();
    expect(errorOf(field("helpContact"))).toMatch(/email address/);
    expect(document.activeElement).toBe(field("helpContact"));
    expect(errorOf(field("consentSharedNumber"))).toMatch(/Tick both boxes/);
    expect(field("helpContact").value).toBe("not a contact");
    expect(field("smsDisplayName").value).toBe("Maple Studio");
  });
  it("a server refusal keeps every value and points at the field it names", async () => {
    calls.request.mockResolvedValue({ ok: false, message: "Not sent.", fieldErrors: { smsDisplayName: "Choose another name." } });
    await show(setup({ kind: "not_requested" }));
    await fill("smsDisplayName", "Maple Two");
    for (const name of ["confirmIdentity", "consentClientsOptIn", "consentSharedNumber"]) await tick(name);
    await press("Ask Hone to approve");
    expect(errorOf(field("smsDisplayName"))).toBe("Choose another name.");
    expect(document.activeElement).toBe(field("smsDisplayName"));
    expect(field("smsDisplayName").value).toBe("Maple Two");
    expect(field("consentSharedNumber").checked).toBe(true);
  });
  it("sends the contract's fields once, then waits for approval", async () => {
    let settle!: (v: unknown) => void;
    calls.request.mockReturnValue(new Promise((r) => { settle = r; }));
    await show(setup({ kind: "not_requested" }));
    for (const name of ["confirmIdentity", "consentClientsOptIn", "consentSharedNumber"]) await tick(name);
    await press("Ask Hone to approve");
    expect(button("Sending request…")!.disabled).toBe(true);
    await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(calls.request).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(calls.request.mock.calls[0]![1] as FormData)).toEqual({
      smsDisplayName: "Maple Studio", helpContact: "help@maple.example", confirmIdentity: "yes", consentClientsOptIn: "yes", consentSharedNumber: "yes",
    });
    await act(async () => settle({ ok: true, message: "Sent." }));
    expect(host.textContent).toContain("Waiting for Hone's approval");
    expect(host.querySelector("form")).toBeNull();
    expect(calls.refresh).toHaveBeenCalledTimes(1);
  });
  it("a decline after a request made in the same tab shows its reason and the form again", async () => {
    calls.request.mockResolvedValue({ ok: true, message: "Sent." });
    await show(setup({ kind: "not_requested" }));
    for (const name of ["confirmIdentity", "consentClientsOptIn", "consentSharedNumber"]) await tick(name);
    await press("Ask Hone to approve");
    await show(setup({ kind: "awaiting_approval", requestedAt: "2026-12-21T02:00:00Z" }));
    await show(setup({ kind: "declined", reason: "Fix the name." }));
    expect(host.textContent).toContain("Fix the name.");
    expect(host.textContent).not.toContain("Waiting for Hone's approval");
    expect(button("Ask Hone again")).toBeTruthy();
  });
  it.each<[SharedNumberState, string, boolean]>([
    [{ kind: "awaiting_approval", requestedAt: "2026-12-21T02:00:00Z" }, "You sent your request on December 20, 2026.", false],
    [{ kind: "approved" }, "Approved", false],
    [{ kind: "declined", reason: "The name does not match the studio." }, "Not approvedThe name does not match the studio.", true],
    [{ kind: "unreadable" }, "temporarily unavailable", false],
  ])("a return visit shows %o", async (state, text, form) => {
    await show(setup(state));
    expect(host.textContent).toContain(text);
    expect(host.querySelector("form") !== null).toBe(form);
  });
});

describe("choosing an own Canadian number", () => {
  const CANDIDATE = { phoneNumber: "+16045550102", formatted: "(604) 555-0102", locality: "Vancouver", region: "BC" };
  const picker = () => createElement(SetupProgress, { facts: facts() } as never, createElement(SenderPicker, { country: "CA", identityPrefill: PREFILL }));
  const reachMobile = async () => {
    calls.search.mockResolvedValue({ ok: true, message: null, candidates: [CANDIDATE], areaCode: "604", page: 0, hasMore: false });
    await show(picker());
    await fill("areaCode", "604");
    await press("Find numbers");
    await press("Review this number");
    await tick("confirmIdentity");
    await press("Continue");
  };
  it("a bad area code is refused beside the field before any search", async () => {
    await show(picker());
    await fill("areaCode", "60");
    await press("Find numbers");
    expect(calls.search).not.toHaveBeenCalled();
    expect(errorOf(field("areaCode"))).toMatch(/3-digit/);
    expect(field("areaCode").value).toBe("60");
  });
  it("reveals details, then the mobile step, and keeps Enable texting closed until the server verifies the mobile", async () => {
    await reachMobile();
    expect(host.textContent).toContain("The number your clients see");
    expect(host.textContent).toContain("Your own mobile, used only to check it is you");
    expect(host.textContent).not.toMatch(/toll-free/i);
    expect(step("mobile")).toBe("in_progress");
    expect(button("Enable texting")!.disabled).toBe(true);
    calls.send.mockResolvedValue({ ok: true, message: "We texted a code.", verificationId: "v1" });
    calls.check.mockResolvedValue({ ok: true, message: null, verificationId: "v1", verified: true });
    await fill("testDestination", MOBILE);
    await press("Text me a code");
    expect(step("mobile")).toBe("in_progress");
    await fill("testCode", "123456");
    await press("Check code");
    expect(step("mobile")).toBe("completed");
    expect(button("Enable texting")!.disabled).toBe(false);
    await press("Enable texting");
    expect(calls.select).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("consentTestText"));
    calls.select.mockResolvedValue({ ok: false, message: "Number setup did not finish." });
    await tick("consentTestText");
    await tick("consentClientsOptIn");
    await press("Enable texting");
    expect(Object.fromEntries(calls.select.mock.calls[0]![1] as FormData)).toMatchObject({
      phoneNumber: "+16045550102", country: "CA", areaCode: "604", testDestination: MOBILE, testVerificationId: "v1", smsDisplayName: "Maple Studio",
    });
    expect(host.textContent).toContain("Number setup did not finish.");
    expect(field("smsDisplayName").value).toBe("Maple Studio");
    expect(field("testDestination").value).toBe(MOBILE);
    expect(field("consentClientsOptIn").checked).toBe(true);
    expect(step("mobile")).toBe("in_progress");
  });
  it("incomplete details do not open the mobile step", async () => {
    calls.search.mockResolvedValue({ ok: true, message: null, candidates: [CANDIDATE], areaCode: null, page: 0, hasMore: false });
    await show(picker());
    await press("Find numbers");
    await press("Review this number");
    await press("Continue");
    expect(errorOf(field("confirmIdentity"))).toMatch(/Tick this box/);
    expect(field("testDestination")).toBeNull();
  });
});

describe("the mobile check", () => {
  const sendCode = async (answer: object = {}) => {
    calls.send.mockResolvedValue({ ok: true, message: "We texted a code.", verificationId: "v1", ...answer });
    await fill("testDestination", MOBILE);
    await press("Text me a code");
  };
  it("says who sends the code before sending, and shows the expiry after", async () => {
    await show(createElement(TestNumberVerification));
    expect(host.textContent).toContain("Hone asks Twilio Verify to text a 6-digit code");
    expect(host.textContent).toContain("one test appointment text");
    await sendCode();
    expect(host.textContent).toContain("The code works until");
    expect(document.activeElement).toBe(field("testCode"));
  });
  it("shows the simulation only when the server's answer carries one", async () => {
    await show(createElement(TestNumberVerification));
    expect(host.textContent).not.toMatch(/simulat/i);
    await sendCode();
    expect(host.textContent).not.toMatch(/simulat|000000/i);
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(createElement(TestNumberVerification));
    await sendCode({ simulation: { passCode: "000000" } });
    const box = host.querySelector('[data-testid="verification-simulation"]')!;
    expect(box.textContent).toContain("No text will arrive");
    expect(box.textContent).toContain("Enter 000000 to pass.");
    expect(box.textContent).toContain("Any other six digits");
  });
  it("a wrong code is explained beside the code field and can be tried again", async () => {
    await show(createElement(TestNumberVerification));
    await sendCode();
    calls.check.mockResolvedValueOnce({ ok: false, message: "That code is not right.", reason: "wrong_code" });
    await fill("testCode", "111111");
    await press("Check code");
    expect(errorOf(field("testCode"))).toBe("That code is not right.");
    expect(document.activeElement).toBe(field("testCode"));
    await fill("testCode", "222222");
    expect(field("testCode").getAttribute("aria-invalid")).toBeNull();
    expect(button("Check code")!.disabled).toBe(false);
  });
  it("too many tries closes that code until a new one is sent", async () => {
    await show(createElement(TestNumberVerification));
    await sendCode();
    calls.check.mockResolvedValueOnce({ ok: false, message: "Too many tries with that code.", reason: "too_many_attempts" });
    await fill("testCode", "111111");
    await press("Check code");
    expect(button("Check code")!.disabled).toBe(true);
    calls.send.mockResolvedValue({ ok: true, message: "We texted a code.", verificationId: "v2" });
    await press("Resend code");
    expect(field("testCode").value).toBe("");
    expect(host.textContent).not.toContain("Too many tries");
  });
  it("Resend stops at three codes an hour for one number", async () => {
    await show(createElement(TestNumberVerification));
    await sendCode();
    await press("Resend code");
    await press("Resend code");
    expect(calls.send).toHaveBeenCalledTimes(3);
    expect(button("Resend code")!.disabled).toBe(true);
    expect(host.textContent).toContain("Try again in an hour.");
  });
  it("a refused resend keeps the code already sent usable", async () => {
    await show(createElement(TestNumberVerification));
    await sendCode();
    calls.send.mockResolvedValue({ ok: false, message: "Too many codes for now.", reason: "rate_limited" });
    await press("Resend code");
    expect(host.textContent).toContain("Too many codes for now.");
    await fill("testCode", "123456");
    calls.check.mockResolvedValue({ ok: true, message: null, verificationId: "v1", verified: true });
    await press("Check code");
    expect(field("testVerificationId").value).toBe("v1");
  });
  it("a proof lapses with its ten minutes, so a stale one cannot be submitted", async () => {
    vi.useFakeTimers();
    const verified = vi.fn<(verified: boolean) => void>();
    await show(createElement(TestNumberVerification, { onVerified: verified }));
    await sendCode();
    calls.check.mockResolvedValue({ ok: true, message: null, verificationId: "v1", verified: true });
    await fill("testCode", "123456");
    await press("Check code");
    expect(verified).toHaveBeenLastCalledWith(true);
    await act(async () => vi.advanceTimersByTime(600_000));
    expect(verified).toHaveBeenLastCalledWith(false);
    expect(field("testVerificationId")).toBeNull();
    expect(errorOf(field("testCode"))).toMatch(/expired/);
  });
});

describe("what no customer screen may show", () => {
  const screens = readdirSync(DIR).filter((f) => f.endsWith(".tsx")).map((f) => [f, readFileSync(`${DIR}/${f}`, "utf8")] as const);
  it("no screen offers connecting an existing number or asks for a technical identifier", () => {
    expect(screens.length).toBeGreaterThan(8);
    for (const [name, src] of screens) expect(src, name).not.toMatch(/existing number|connectSenderNumberAction|messagingServiceSid|Messaging service ID|Connect this number/i);
    expect(readFileSync(`${DIR}/actions.ts`, "utf8")).toContain("export async function connectSenderNumberAction");
  });
  it("the page prefills from the confirmed texting details or the studio's public email, never a person", () => {
    const page = readFileSync(`${DIR}/page.tsx`, "utf8");
    const prefill = page.slice(page.indexOf("const prefill = {"), page.indexOf("};", page.indexOf("const prefill = {")));
    expect(prefill).toContain("helpContact: identity?.helpContact ?? studio.postcare_contact_email ?? null,");
    expect(prefill).not.toMatch(/practitioner|owner|user\b|auth|account|\.email\b|phone/i);
  });
  it("only a Canadian studio is offered the shared number", () => {
    const page = readFileSync(`${DIR}/page.tsx`, "utf8");
    expect(page).toContain('const offersChoice = country === "CA" && ');
    expect(page.match(/<SharedNumberSetup/g)).toHaveLength(1);
    expect(page).toMatch(/offersChoice \? \(\s*<NumberChoice shared=\{<SharedNumberSetup/);
  });
});

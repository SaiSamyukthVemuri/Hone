// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickerResume } from "@/lib/sms/sender-picker-copy";
import { consentDisclosures, consentNotes, SETUP_CONSENT, type SetupPath } from "@/lib/sms/setup-consent";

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
import { SetupFlow } from "@/app/(app)/settings/integrations/text-messaging/SetupFlow";
import { TestNumberVerification } from "@/app/(app)/settings/integrations/text-messaging/TestNumberVerification";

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
const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label && !b.closest("[hidden]"));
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
const steps = () => Object.fromEntries([...host.querySelectorAll("[data-step]")].map((s) => [s.getAttribute("data-step"), s.getAttribute("data-step-state")]));
const heading = () => host.querySelector("h3")!;
const shownStep = () => host.querySelector("[data-setup-step]")?.getAttribute("data-setup-step");
const flow = (over: Partial<Parameters<typeof SetupFlow>[0]> = {}) => createElement(SetupFlow, { options: ["shared", "dedicated"], step: 1, country: "CA", prefill: PREFILL, ...over });
const sentBy = (action: typeof calls.request) => Object.fromEntries(action.mock.calls.at(-1)![1] as FormData);
const visible = () => {
  const copy = host.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll("[hidden], .sr-only, details > :not(summary)")) hidden.remove();
  return copy.textContent ?? "";
};
const CANDIDATE = { phoneNumber: "+16045550102", formatted: "(604) 555-0102", locality: "Vancouver", region: "BC" };
const OTHER = { phoneNumber: "+16045550103", formatted: "(604) 555-0103", locality: "Vancouver", region: "BC" };
const TOLL_FREE = { phoneNumber: "+18445550123", formatted: "(844) 555-0123", locality: null, region: null };
const finds = (...candidates: object[]) => calls.search.mockResolvedValue({ ok: true, message: null, candidates, areaCode: null, page: 0, hasMore: false });

describe("step 1: choose your number", () => {
  it("with two choices open the shared number is recommended, and only the current step shows", async () => {
    await show(flow());
    expect([...host.querySelectorAll<HTMLInputElement>('input[name="numberChoice"]')].map((r) => [r.value, r.checked])).toEqual([["shared", true], ["own", false]]);
    expect(host.textContent).toContain("Hone shared numberRecommendedStart texting using Hone's Canadian number.");
    expect(steps()).toEqual({ number: "current", details: "todo", approval: "todo" });
    expect(host.querySelector('[aria-current="step"]')!.getAttribute("data-step")).toBe("number");
    expect(field("smsDisplayName")).toBeNull();
    expect(button("Request approval")).toBeUndefined();
    await act(async () => host.querySelector<HTMLInputElement>('input[value="own"]')!.click());
    expect(field("areaCode")).toBeTruthy();
  });
  it.each<[SetupPath[], string, boolean]>([[["shared"], "Hone shared number", false], [["dedicated"], "Dedicated number", true]])("with only %j open there is no choice to make", async (options, title, searches) => {
    await show(flow({ options: options as [SetupPath] }));
    expect(field("numberChoice")).toBeNull();
    expect(host.textContent).toContain(title);
    expect(host.textContent).not.toContain("Recommended");
    expect(heading().textContent).toBe(options[0] === "shared" ? "Your number" : "Choose your number");
    expect(button("Find numbers") !== undefined).toBe(searches);
  });
  it.each(["US", "CA"] as const)("a studio's own number in %s: Hone picks it, with no list, no area code and no shared number", async (country) => {
    await show(flow({ options: ["toll_free"], country }));
    expect(heading().textContent).toBe("Your studio's texting number");
    for (const name of ["numberChoice", "areaCode", "phoneNumber"]) expect(field(name), name).toBeNull();
    expect(button("Find numbers")).toBeUndefined();
    expect(host.textContent).toContain("Hone picks a toll-free number for your studio.");
    expect(host.textContent).not.toMatch(/shared|Canadian/i);
    await press("Continue");
    expect(shownStep()).toBe("2");
    expect(calls.search).not.toHaveBeenCalled();
  });
  it("a bad area code is refused beside the field before any search", async () => {
    await show(flow({ options: ["dedicated"] }));
    await fill("areaCode", "60");
    await press("Find numbers");
    expect(calls.search).not.toHaveBeenCalled();
    expect(errorOf(field("areaCode"))).toMatch(/3-digit/);
    expect(field("areaCode").value).toBe("60");
  });
});

describe("what the owner agrees to", () => {
  it.each<[SetupPath, "CA" | "US", string]>([["shared", "CA", "consentSharedNumber"], ["dedicated", "CA", "consentTestText"], ["toll_free", "US", "consentTestText"]])("%s: two unticked statements in the recorded wording, and every disclosure under Learn more", async (path, country, second) => {
    finds(CANDIDATE);
    await show(flow({ options: [path], country }));
    if (path === "dedicated") await press("Find numbers");
    await press("Continue");
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((b) => [b.name, b.checked, b.required])).toEqual([["consentClientsOptIn", false, true], [second, false, true]]);
    expect(boxes.map((b) => b.closest("label")!.textContent)).toEqual([SETUP_CONSENT[path].clientsOptIn.statement, SETUP_CONSENT[path].second.statement]);
    expect([...host.querySelectorAll('[data-testid="consent-note"]')].map((p) => p.textContent)).toEqual(consentNotes(path));
    const terms = boxes[0].closest("label")!.querySelector("a")!;
    expect([terms.textContent, terms.getAttribute("href"), terms.target]).toEqual(["SMS Terms", "/sms-terms", "_blank"]);
    const more = host.querySelector<HTMLDetailsElement>('[data-testid="learn-more"]')!;
    expect(more.open).toBe(false);
    expect([...more.querySelectorAll("li")].map((li) => li.textContent)).toEqual(consentDisclosures(path));
  });
});

describe("what the details step says without opening Learn more", () => {
  const PUBLIC_CONTACT = "Clients can see this. Don't use a personal mobile.";
  const AGREED = "These details are right. I accept the SMS Terms. I only text clients who agreed, and never for marketing.";
  it("the shared number: a public contact, Canadian mobiles only, and a STOP that reaches every studio", async () => {
    await show(flow({ options: ["shared"] }));
    await press("Continue");
    expect(field("helpContact").closest("label")!.textContent).toContain(PUBLIC_CONTACT);
    for (const line of [AGREED, "This number is shared and texts Canadian mobiles only. If a client replies STOP, texts from every studio using it stop for them."]) expect(visible()).toContain(line);
    expect(visible()).not.toMatch(/carrier|rates may apply/);
  });
  it.each<[SetupPath, "CA" | "US", string]>([
    ["dedicated", "CA", "Client texts start once the phone carrier approves the number."],
    ["toll_free", "US", "No texts go to clients until the phone carrier approves this number."],
  ])("%s: client texts wait for the phone carrier", async (path, country, line) => {
    finds(CANDIDATE);
    await show(flow({ options: [path], country }));
    if (path === "dedicated") await press("Find numbers");
    await press("Continue");
    for (const text of [PUBLIC_CONTACT, AGREED, line]) expect(visible()).toContain(text);
    if (path === "dedicated") expect(field("testDestination").closest("label")!.textContent).toContain("Message and data rates may apply.");
  });
});

describe("the shared number request", () => {
  const agree = async () => {
    await tick("consentClientsOptIn");
    await tick("consentSharedNumber");
  };
  it("goes from number to details to approval, and sends the contract's fields once", async () => {
    let settle!: (v: unknown) => void;
    calls.request.mockReturnValue(new Promise((r) => { settle = r; }));
    await show(flow());
    await press("Continue");
    expect(steps()).toEqual({ number: "done", details: "current", approval: "todo" });
    expect(document.activeElement).toBe(heading());
    expect(host.querySelector('[data-testid="text-preview"]')!.textContent).toContain("Maple Studio: confirmed for");
    await fill("smsDisplayName", "Maple Two");
    expect(host.querySelector('[data-testid="text-preview"]')!.textContent).toContain("Maple Two: confirmed for");
    expect(host.querySelector<HTMLFieldSetElement>("fieldset[hidden]")!.disabled).toBe(true);
    await agree();
    await press("Continue");
    expect(steps()).toEqual({ number: "done", details: "done", approval: "current" });
    expect(heading().textContent).toBe("Request approval");
    expect(document.activeElement).toBe(heading());
    expect([...host.querySelectorAll("dl > div")].map((r) => r.textContent)).toEqual(["NumberHone shared number", "Studio nameMaple Two", "Support contacthelp@maple.example"]);
    expect(calls.request).not.toHaveBeenCalled();
    await press("Request approval");
    expect(button("Sending request…")!.disabled).toBe(true);
    await act(async () => [...host.querySelectorAll("form")].at(-1)!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(calls.request).toHaveBeenCalledTimes(1);
    expect(sentBy(calls.request)).toEqual({ smsDisplayName: "Maple Two", helpContact: "help@maple.example", consentClientsOptIn: "yes", consentSharedNumber: "yes" });
    await act(async () => settle({ ok: true, message: "Sent." }));
    expect(visible()).toMatch(/Request submittedWe'll notify you when texting is ready\.$/);
    expect(host.querySelector("form")).toBeNull();
    expect(calls.refresh).toHaveBeenCalledTimes(1);
  });
  it("a missing answer stays beside its field, takes focus, keeps typed values and goes no further", async () => {
    await show(flow());
    await press("Continue");
    await fill("helpContact", "not a contact");
    await press("Continue");
    expect(shownStep()).toBe("2");
    expect(errorOf(field("helpContact"))).toMatch(/email address/);
    expect(document.activeElement).toBe(field("helpContact"));
    expect(errorOf(field("consentSharedNumber"))).toMatch(/Tick this box/);
    expect(field("helpContact").value).toBe("not a contact");
  });
  it("a refusal that names a field goes back to that field with every value kept", async () => {
    calls.request.mockResolvedValue({ ok: false, message: "Not sent.", fieldErrors: { smsDisplayName: "Choose another name." } });
    await show(flow());
    await press("Continue");
    await fill("smsDisplayName", "Maple Two");
    await agree();
    await press("Continue");
    await press("Request approval");
    expect(shownStep()).toBe("2");
    expect(errorOf(field("smsDisplayName"))).toBe("Choose another name.");
    expect(document.activeElement).toBe(field("smsDisplayName"));
    expect(field("smsDisplayName").value).toBe("Maple Two");
    expect(field("consentSharedNumber").checked).toBe(true);
  });
  it("any other refusal shows on the approval step and can be tried again", async () => {
    calls.request.mockResolvedValue({ ok: false, message: "Try again." });
    await show(flow());
    await press("Continue");
    await agree();
    await press("Continue");
    await press("Request approval");
    expect(shownStep()).toBe("3");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Try again.");
    await press("Request approval");
    expect(calls.request).toHaveBeenCalledTimes(2);
  });
  it("Back and a changed choice keep what was typed and ticked", async () => {
    finds(CANDIDATE);
    await show(flow());
    await press("Continue");
    await fill("smsDisplayName", "Maple Two");
    await agree();
    await press("Continue");
    await press("Back");
    expect(shownStep()).toBe("2");
    await press("Back");
    expect(shownStep()).toBe("1");
    await act(async () => host.querySelector<HTMLInputElement>('input[value="own"]')!.click());
    await press("Find numbers");
    await press("Continue");
    expect(field("smsDisplayName").value).toBe("Maple Two");
    expect(field("consentClientsOptIn").checked).toBe(false);
    await press("Back");
    await act(async () => host.querySelector<HTMLInputElement>('input[value="shared"]')!.click());
    await press("Continue");
    expect(field("smsDisplayName").value).toBe("Maple Two");
    expect(field("consentSharedNumber").checked).toBe(true);
  });
  it("a declined request opens at the details with the reason, and can go back to the number", async () => {
    await show(flow({ options: ["shared"], step: 2, changes: { reason: "The name does not match." } }));
    expect(shownStep()).toBe("2");
    expect(host.querySelector('[data-testid="changes-needed"]')!.textContent).toBe("Changes neededThe name does not match.");
    expect(field("smsDisplayName").value).toBe("Maple Studio");
    await press("Back");
    expect(shownStep()).toBe("1");
    expect(host.textContent).toContain("Hone shared number");
    expect(host.querySelector('[data-testid="number-choice"]')).toBeNull();
  });
});

describe("an own local number, with the mobile check", () => {
  const reachDetails = async (...candidates: object[]) => {
    finds(...(candidates.length ? candidates : [CANDIDATE]));
    await show(flow({ options: ["dedicated"] }));
    await fill("areaCode", "604");
    await press("Find numbers");
    await press("Continue");
  };
  const verify = async () => {
    calls.send.mockResolvedValue({ ok: true, message: "We texted a code.", verificationId: "v1" });
    calls.check.mockResolvedValue({ ok: true, message: null, verificationId: "v1", verified: true });
    await fill("testDestination", MOBILE);
    await press("Text me a code");
    await fill("testCode", "123456");
    await press("Check code");
  };
  it("asks for the mobile before approval, and says so beside the field", async () => {
    await reachDetails();
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(shownStep()).toBe("2");
    expect(errorOf(field("testDestination"))).toBe("Verify your mobile to continue.");
    await verify();
    expect(field("testDestination").getAttribute("aria-invalid")).toBeNull();
    expect(visible()).toContain("Mobile verified");
    await press("Continue");
    expect(shownStep()).toBe("3");
  });
  it("requests approval through the select action; a failed setup keeps every value and asks for a fresh code", async () => {
    await reachDetails();
    await verify();
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(host.querySelector("dl")!.textContent).toContain("(604) 555-0102");
    calls.select.mockResolvedValue({ ok: false, message: "Number setup did not finish." });
    await press("Request approval");
    expect(sentBy(calls.select)).toMatchObject({
      phoneNumber: "+16045550102", country: "CA", testDestination: MOBILE, testVerificationId: "v1", smsDisplayName: "Maple Studio", consentClientsOptIn: "yes", consentTestText: "yes",
    });
    expect(shownStep()).toBe("2");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Number setup did not finish.");
    expect(field("testDestination").value).toBe(MOBILE);
    expect(field("consentClientsOptIn").checked).toBe(true);
    expect(field("testVerificationId")).toBeNull();
  });
  it.each<[string, () => Promise<unknown>]>([
    ["a refused request", async () => {
      calls.select.mockResolvedValue({ ok: false, message: "Number setup did not finish." });
      await press("Request approval");
    }],
    ["a lapsed mobile check", () => act(async () => vi.advanceTimersByTime(600_000))],
  ])("after %s, checking the mobile again cannot skip the details", async (_name, goBack) => {
    vi.useFakeTimers();
    await reachDetails();
    await verify();
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(shownStep()).toBe("3");
    await goBack();
    expect(shownStep()).toBe("2");
    await fill("smsDisplayName", "");
    await fill("helpContact", "junk");
    await tick("consentClientsOptIn");
    calls.send.mockResolvedValue({ ok: true, message: "We texted a code.", verificationId: "v2" });
    calls.check.mockResolvedValue({ ok: true, message: null, verificationId: "v2", verified: true });
    await press(button("Resend code") ? "Resend code" : "Text me a code");
    await fill("testCode", "123456");
    await press("Check code");
    expect(visible()).toContain("Mobile verified");
    expect(shownStep()).toBe("2");
    calls.select.mockClear();
    await press("Continue");
    expect(shownStep()).toBe("2");
    for (const name of ["smsDisplayName", "helpContact", "consentClientsOptIn"]) expect(field(name).getAttribute("aria-invalid"), name).toBe("true");
    expect(calls.select).not.toHaveBeenCalled();
  });
  it("a number someone else took goes back to the choice without it", async () => {
    await reachDetails(CANDIDATE, OTHER);
    await verify();
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    calls.select.mockResolvedValue({ ok: false, message: "That number was just taken.", taken: CANDIDATE.phoneNumber });
    await press("Request approval");
    expect(shownStep()).toBe("1");
    expect(host.textContent).toContain("That number was just taken.");
    expect([...host.querySelectorAll<HTMLInputElement>('input[name="phoneNumber"][type="radio"]')].map((r) => r.value)).toEqual([OTHER.phoneNumber]);
  });
  it("a mobile check that lapses at the approval step returns to the details", async () => {
    vi.useFakeTimers();
    await reachDetails();
    await verify();
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(shownStep()).toBe("3");
    await act(async () => vi.advanceTimersByTime(600_000));
    expect(shownStep()).toBe("2");
    expect(errorOf(field("testCode"))).toMatch(/expired/);
  });
});

describe("the studio's own number", () => {
  it.each(["US", "CA"] as const)("%s: no mobile check, and Hone picks the number at the end of the details", async (country) => {
    calls.select.mockResolvedValue({ ok: true, message: "Reserved." });
    await show(flow({ options: ["toll_free"], country }));
    await press("Continue");
    expect(field("testDestination")).toBeNull();
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(sentBy(calls.select)).toMatchObject({ consentClientsOptIn: "yes", consentTestText: "yes" });
    expect(sentBy(calls.select)).not.toHaveProperty("phoneNumber");
    expect(host.textContent).not.toContain("Request submitted");
    expect(calls.refresh).toHaveBeenCalledTimes(1);
  });
  it.each<[PickerResume["method"], typeof calls.retry]>([["saved", calls.retry], ["claimed", calls.select]])("a %s setup resumes on the same number with no search and no technical field", async (method, action) => {
    action.mockResolvedValue({ ok: false, message: "Not yet." });
    await show(flow({ options: ["toll_free"], step: 2, country: "US", resume: { phoneNumber: TOLL_FREE.phoneNumber, country: "US", areaCode: null, method } }));
    expect(host.textContent).toContain("Finish setting up (844) 555-0123");
    expect(button("Find numbers")).toBeUndefined();
    expect(button("Back")).toBeUndefined();
    expect(host.innerHTML).not.toMatch(/messagingServiceSid|MG[0-9a-f]{32}/i);
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(action).toHaveBeenCalledTimes(1);
    expect(sentBy(action)).toMatchObject({ phoneNumber: TOLL_FREE.phoneNumber });
    expect((method === "saved" ? calls.select : calls.retry)).not.toHaveBeenCalled();
  });
  it("a resumed number that was taken leaves the owner a way forward", async () => {
    calls.select.mockResolvedValue({ ok: false, message: "That number was just taken.", taken: TOLL_FREE.phoneNumber });
    await show(flow({ options: ["toll_free"], step: 2, country: "US", resume: { phoneNumber: TOLL_FREE.phoneNumber, country: "US", areaCode: null, method: "claimed" } }));
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(visible()).not.toContain("Finish setting up");
    expect(host.textContent).toContain("That number was just taken.");
    expect(button("Continue")).toBeTruthy();
  });
});

describe("the mobile check", () => {
  const sendCode = async (answer: object = {}) => {
    calls.send.mockResolvedValue({ ok: true, message: "We texted a code.", verificationId: "v1", ...answer });
    await fill("testDestination", MOBILE);
    await press("Text me a code");
  };
  it("says a code is coming before sending, and shows the server's answer after", async () => {
    await show(createElement(TestNumberVerification));
    expect(host.textContent).toContain("We'll text a code to check it's you.");
    await sendCode();
    expect(host.textContent).toContain("We texted a code.");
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
});

describe("the texts that start with the approval", () => {
  const TEXTS = { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: false };
  const fillDetails = async () => {
    await press("Continue");
    for (const box of ["consentClientsOptIn", "consentTestText"]) await tick(box);
  };
  it("confirmations and the 24-hour reminder are ticked, the 2-hour one not, and the owner's ticks go with the details, also on a second try", async () => {
    calls.select.mockResolvedValue({ ok: false, message: "That didn't save. Try again." });
    await show(flow({ options: ["toll_free"], country: "US", texts: TEXTS }));
    await fillDetails();
    expect(Object.keys(TEXTS).map((name) => field(name).checked)).toEqual([true, true, false]);
    expect(visible()).toContain("These start by themselves once your number is approved, for clients who agreed to texts.");
    await tick("send_24h_sms_reminders");
    for (let i = 0; i < 2; i++) await press("Continue");
    expect(calls.select).toHaveBeenCalledTimes(2);
    const sent = sentBy(calls.select);
    expect(sent).toMatchObject({ textKindsShown: "yes", send_confirmation_sms: "yes" });
    expect(sent).not.toHaveProperty("send_24h_sms_reminders");
    expect(sent).not.toHaveProperty("send_2h_sms_reminders");
  });
  it.each<[string, SetupPath, typeof TEXTS | null]>([["a studio that may not choose", "toll_free", null], ["the shared number", "shared", TEXTS]])("is not asked for %s", async (_name, path, texts) => {
    await show(flow({ options: [path], texts }));
    await press("Continue");
    expect(host.querySelector('[data-testid="text-kinds"]')).toBeNull();
    expect(field("textKindsShown")).toBeNull();
  });
});

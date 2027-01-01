// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PickerResume } from "@/lib/sms/sender-picker-copy";
import { consentDisclosures, consentNotes, SETUP_CONSENT, type SetupPath } from "@/lib/sms/setup-consent";

const calls = vi.hoisted(() => ({ search: vi.fn(), select: vi.fn(), retry: vi.fn(), send: vi.fn(), check: vi.fn(), refresh: vi.fn() }));
const DIR = "app/(app)/settings/integrations/text-messaging";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: calls.refresh }) }));
vi.mock("@/app/(app)/settings/integrations/text-messaging/actions", () => ({
  searchSenderNumbersAction: calls.search,
  selectSenderNumberAction: calls.select,
  retrySavedSenderNumberAction: calls.retry,
  sendTestNumberCodeAction: calls.send,
  checkTestNumberCodeAction: calls.check,
}));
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
const heading = () => host.querySelector("h3")!;
const shownStep = () => host.querySelector("[data-setup-step]")?.getAttribute("data-setup-step");
const agreement = "a".repeat(64);
const recoveryAgreement = "b".repeat(64);
const flow = (over: Partial<Parameters<typeof SetupFlow>[0]> = {}) => createElement(SetupFlow, {
  path: "dedicated", step: 1, country: "CA", prefill: PREFILL, agreement, recoveryAgreement, ...over,
});
const sentBy = (action: typeof calls.select) => Object.fromEntries(action.mock.calls.at(-1)![1] as FormData);
const visible = () => {
  const copy = host.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll("[hidden], .sr-only, details > :not(summary)")) hidden.remove();
  return copy.textContent ?? "";
};
const CANDIDATE = { phoneNumber: "+16045550102", formatted: "(604) 555-0102", locality: "Vancouver", region: "BC" };
const OTHER = { phoneNumber: "+16045550103", formatted: "(604) 555-0103", locality: "Vancouver", region: "BC" };
const TOLL_FREE = { phoneNumber: "+18445550123", formatted: "(844) 555-0123", locality: null, region: null };
const OTHER_TOLL_FREE = { phoneNumber: "+18445550124", formatted: "(844) 555-0124", locality: null, region: null };
const finds = (...candidates: object[]) => calls.search.mockResolvedValue({ ok: true, message: null, candidates, areaCode: null, page: 0, hasMore: false });

describe("step 1: choose your number", () => {
  it("a dedicated number has no choice of a way, only of a number", async () => {
    await show(flow());
    expect(field("numberChoice")).toBeNull();
    expect(heading().textContent).toBe("Choose your number");
    expect(button("Find numbers")).toBeTruthy();
  });
  it.each(["US", "CA"] as const)("a studio's own number in %s: the owner picks it from a list, with no area code and no shared number", async (country) => {
    finds(TOLL_FREE, OTHER_TOLL_FREE);
    await show(flow({ path: "toll_free", country }));
    expect(heading().textContent).toBe("Choose your number");
    for (const name of ["numberChoice", "areaCode", "phoneNumber"]) expect(field(name), name).toBeNull();
    expect(host.textContent).toContain("Choose a toll-free number.");
    expect(host.textContent).not.toMatch(/shared|Canadian/i);
    expect(calls.search, "opening the page asks Twilio for nothing").not.toHaveBeenCalled();
    await press("Find numbers");
    expect([...host.querySelectorAll<HTMLInputElement>('input[name="phoneNumber"]')].map((i) => i.value)).toEqual([TOLL_FREE.phoneNumber, OTHER_TOLL_FREE.phoneNumber]);
    await act(async () => host.querySelector<HTMLInputElement>(`input[value="${OTHER_TOLL_FREE.phoneNumber}"]`)!.click());
    await press("Continue");
    expect(shownStep()).toBe("2");
    expect(visible()).toContain(OTHER_TOLL_FREE.formatted);
  });
  it("a bad area code is refused beside the field before any search", async () => {
    await show(flow({ path: "dedicated" }));
    await fill("areaCode", "60");
    await press("Find numbers");
    expect(calls.search).not.toHaveBeenCalled();
    expect(errorOf(field("areaCode"))).toMatch(/3-digit/);
    expect(field("areaCode").value).toBe("60");
  });
});

describe("what the owner agrees to", () => {
  it.each<[SetupPath, "CA" | "US", string]>([["dedicated", "CA", "consentTestText"], ["toll_free", "US", "consentTestText"]])("%s: two unticked statements in the recorded wording, and every disclosure under Learn more", async (path, country, second) => {
    finds(CANDIDATE);
    await show(flow({ path, country }));
    await press("Find numbers");
    await press("Continue");
    const data = new FormData(host.querySelector<HTMLFormElement>('form[data-picker-step="confirm"]')!);
    expect(data.getAll("consentVersion")).toEqual([SETUP_CONSENT[path].version]);
    expect(data.getAll("setupAgreement")).toEqual([agreement]);
    expect(field("consentVersion").type).toBe("hidden");
    expect(field("setupAgreement").type).toBe("hidden");
    for (const key of ["studioId", "ownerId", "ownerUserId", "user_id", "studio_id"]) expect(data.has(key)).toBe(false);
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
  it.each<[SetupPath, "CA" | "US", string]>([
    ["dedicated", "CA", "Client texts start once the phone carrier approves the number."],
    ["toll_free", "US", "No texts go to clients until the phone carrier approves this number."],
  ])("%s: client texts wait for the phone carrier", async (path, country, line) => {
    finds(path === "dedicated" ? CANDIDATE : TOLL_FREE);
    await show(flow({ path, country }));
    await press("Find numbers");
    await press("Continue");
    for (const text of [PUBLIC_CONTACT, AGREED, line]) expect(visible()).toContain(text);
    if (path === "dedicated") expect(field("testDestination").closest("label")!.textContent).toContain("Message and data rates may apply.");
  });
});


describe("an own local number, with the mobile check", () => {
  const reachDetails = async (...candidates: object[]) => {
    finds(...(candidates.length ? candidates : [CANDIDATE]));
    await show(flow({ path: "dedicated" }));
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
      consentVersion: SETUP_CONSENT.dedicated.version, setupAgreement: agreement,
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
  it.each(["US", "CA"] as const)("%s: no mobile check, and one press after the details gets the chosen number", async (country) => {
    calls.select.mockResolvedValue({ ok: true, message: "Reserved." });
    finds(TOLL_FREE);
    await show(flow({ path: "toll_free", country }));
    await press("Find numbers");
    await press("Continue");
    expect(field("testDestination")).toBeNull();
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(sentBy(calls.select)).toMatchObject({
      consentClientsOptIn: "yes", consentTestText: "yes", phoneNumber: TOLL_FREE.phoneNumber,
      consentVersion: SETUP_CONSENT.toll_free.version, setupAgreement: agreement,
    });
    expect(host.textContent).not.toContain("Request submitted");
    expect(calls.refresh).toHaveBeenCalledTimes(1);
  });
  it.each<[PickerResume["method"], typeof calls.retry]>([["saved", calls.retry], ["claimed", calls.select]])("a %s setup resumes on the same number with no search and no technical field", async (method, action) => {
    action.mockResolvedValue({ ok: false, message: "Not yet." });
    await show(flow({ path: "toll_free", step: 2, country: "US", resume: { phoneNumber: TOLL_FREE.phoneNumber, country: "US", areaCode: null, method } }));
    expect(host.textContent).toContain("Finish setting up (844) 555-0123");
    expect(button("Find numbers")).toBeUndefined();
    expect(button("Back")).toBeUndefined();
    expect(host.innerHTML).not.toMatch(/messagingServiceSid|MG[0-9a-f]{32}/i);
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(action).toHaveBeenCalledTimes(1);
    expect(sentBy(action)).toMatchObject({
      phoneNumber: TOLL_FREE.phoneNumber, consentVersion: SETUP_CONSENT.toll_free.version, setupAgreement: recoveryAgreement,
    });
    expect((method === "saved" ? calls.select : calls.retry)).not.toHaveBeenCalled();
  });
  it("a resumed number that was taken leaves the owner a way forward", async () => {
    calls.select.mockResolvedValue({ ok: false, message: "That number was just taken.", taken: TOLL_FREE.phoneNumber });
    await show(flow({ path: "toll_free", step: 2, country: "US", resume: { phoneNumber: TOLL_FREE.phoneNumber, country: "US", areaCode: null, method: "claimed" } }));
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(visible()).not.toContain("Finish setting up");
    expect(host.textContent).toContain("That number was just taken.");
    expect(button("Find numbers")).toBeTruthy();
    expect(sentBy(calls.select).setupAgreement).toBe(recoveryAgreement);
    finds(OTHER_TOLL_FREE);
    await press("Find numbers");
    await press("Continue");
    expect(field("setupAgreement").value).toBe(agreement);
    expect(field("consentVersion").value).toBe(SETUP_CONSENT.toll_free.version);
  });
  it("a chosen number that was taken goes from the list, the others stay, and none is picked silently", async () => {
    calls.select.mockResolvedValue({ ok: false, message: "That number was just taken, choose another.", taken: TOLL_FREE.phoneNumber });
    finds(TOLL_FREE, OTHER_TOLL_FREE);
    await show(flow({ path: "toll_free", country: "US" }));
    await press("Find numbers");
    await press("Continue");
    await tick("consentClientsOptIn");
    await tick("consentTestText");
    await press("Continue");
    expect(shownStep()).toBe("1");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("That number was just taken, choose another.");
    expect([...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((i) => i.value)).toEqual([OTHER_TOLL_FREE.phoneNumber]);
    expect(calls.select).toHaveBeenCalledTimes(1);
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
    await press("Find numbers");
    await press("Continue");
    for (const box of ["consentClientsOptIn", "consentTestText"]) await tick(box);
  };
  it("confirmations and the 24-hour reminder are ticked, the 2-hour one not, and the owner's ticks go with the details, also on a second try", async () => {
    calls.select.mockResolvedValue({ ok: false, message: "That didn't save. Try again." });
    finds(TOLL_FREE);
    await show(flow({ path: "toll_free", country: "US", texts: TEXTS }));
    await fillDetails();
    expect(Object.keys(TEXTS).map((name) => field(name).checked)).toEqual([true, true, false]);
    expect(visible()).toContain("These start once your number is approved and Hone has turned texts on, for clients who agreed to texts.");
    await tick("send_24h_sms_reminders");
    for (let i = 0; i < 2; i++) await press("Continue");
    expect(calls.select).toHaveBeenCalledTimes(2);
    const sent = sentBy(calls.select);
    expect(sent).toMatchObject({ textKindsShown: "yes", send_confirmation_sms: "yes" });
    expect(sent).not.toHaveProperty("send_24h_sms_reminders");
    expect(sent).not.toHaveProperty("send_2h_sms_reminders");
  });
  it.each<[string, SetupPath, typeof TEXTS | null]>([["a studio that may not choose", "toll_free", null]])("is not asked for %s", async (_name, path, texts) => {
    finds(TOLL_FREE);
    await show(flow({ path, texts }));
    await press("Find numbers");
    await press("Continue");
    expect(host.querySelector('[data-testid="text-kinds"]')).toBeNull();
    expect(field("textKindsShown")).toBeNull();
  });
});

// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountFact, StudioFact } from "@/lib/legal/terms-notice";

const h = vi.hoisted(() => ({ gate: vi.fn(async () => undefined), plan: null as unknown, stop: null as string | null, send: vi.fn<(input: unknown) => Promise<unknown>>(async () => ({ status: "dry_run", would: ["ana@studio.ca"], stop: null })), read: vi.fn(), choose: vi.fn<(input: unknown) => Promise<string>>(async () => "saved") }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: h.gate }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/legal/terms-notice-server", () => ({ loadTermsNotice: async () => h.plan, currentTermsNoticeStop: () => h.stop }));
vi.mock("@/app/admin/terms-notice/actions", () => ({ termsNoticeAction: h.send, termsNoticeDeliveryAction: h.read, termsNoticeChoiceAction: h.choose }));

import TermsNoticePage from "@/app/admin/terms-notice/page";
import { TermsNoticeForm } from "@/app/admin/terms-notice/terms-notice-form";
import { PREVIOUS_POLICY } from "@/lib/legal/policy-dates";
import { planTermsNotice } from "@/lib/legal/terms-notice";

const owner = (email: string): AccountFact => ({ user_id: "u-" + email, email, role: "owner", active: true, confirmed: true, blocked: false, first_name: "Ana", display_name: "Ana", accepted_on: "2026-05-01", left_out: null });
const studio = (name: string, email: string, arrangement: string | null = null): StudioFact => ({ id: name, name, arrangement, invited: false, people: [owner(email)] });
const page = async () => new DOMParser().parseFromString(renderToStaticMarkup(await TermsNoticePage()), "text/html").body;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  h.stop = null;
  h.plan = planTermsNotice([studio("Real One", "ana@studio.ca"), studio("Demo Two", "demo@studio.ca"), studio("Ours", "us@studio.ca", "internal")], [], { live: true, staff: [], allowed: () => true }, "2026-12-24", "2026-12-24");
  vi.clearAllMocks();
  document.body.append((host = document.createElement("div")));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("the page", () => {
  it("asks who it is first, then shows the words, the version, the day, both lists and the reasons", async () => {
    const body = await page();
    expect(h.gate).toHaveBeenCalledTimes(1);
    for (const words of ["Updates to Hone’s Terms and Privacy Policy", "December 24, 2026", "January 24, 2027", "Can get the email (2)", "count as one person", "ana@studio.ca", "demo@studio.ca", "Left out by Hone (1)", "us@studio.ca", "Internal: its agreement with Hone says internal."]) expect(body.textContent + body.innerHTML, words).toContain(words);
    expect(body.querySelector("pre")?.textContent).toContain("What this email is not.");
    expect([...body.querySelectorAll("iframe")].map((frame) => frame.title)).toEqual(["Email to an owner", "Email to the team"]);
    expect(body.textContent).toContain("Owner, Real One. Begins with");
  });
  it("shows apart who joined on the publish day, the second address of one mailbox, and an email for another day", async () => {
    const late = studio("Late Three", "late@studio.ca");
    late.people[0].accepted_on = "2026-12-24";
    h.plan = planTermsNotice([studio("One", "jane+a@studio.ca"), studio("Two", "jane+b@studio.ca"), late], [{ id: "n", version: "2026-12-10", userId: "u-jane+b@studio.ca", recipient: "jane+b@studio.ca", state: "sent", errorCode: null, providerId: "re", sentOn: "2026-12-10" }], { live: true, staff: [], allowed: () => true }, "2026-12-24", "2026-12-24");
    const text = (await page()).textContent;
    expect(text).not.toMatch(/agreed to the new version|already applies/);
    for (const words of ["Can get the email (1)", "Same person as jane+b@studio.ca.", "Email for the publish day December 10, 2026: Sent.", "Accepted on or after the publish day (1)", "Decide about 1 person who accepted on the publish day. Until then no email can be sent.", "not which version they saw", "late@studio.ca", "Accepted Hone's terms on December 24, 2026.", "write to the other one by hand", "Also send to the 1 who may already have the email"]) expect(text, words).toContain(words);
  });
  it("names each person's own day, and lists who was not reached with the version that still applies", async () => {
    const names = ["sent", "bounced", "uncertain"] as const;
    const late = studio("Late", "late@studio.ca");
    late.people[0].accepted_on = "2026-12-24";
    h.plan = planTermsNotice([...names.map((s) => studio(s, s + "@studio.ca")), studio("Nobody wrote", "none@studio.ca"), late], names.map((state) => ({ id: state, version: "2026-12-24", userId: "u-" + state + "@studio.ca", recipient: state + "@studio.ca", state, errorCode: null, providerId: "re", sentOn: "2027-01-10" })), { live: true, staff: [], allowed: () => true }, "2027-01-12", "2026-12-24");
    const body = await page();
    expect(body.textContent).toContain("The new version applies to them from February 10, 2027.");
    const missed = [...body.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "Not reached (3)")!;
    expect(missed.textContent).toContain(`The version of ${PREVIOUS_POLICY}, still applies to these people.`);
    expect([...missed.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["bounced@studio.ca, bouncedBounced", "none@studio.ca, Nobody wroteNo email sent yet", "uncertain@studio.ca, uncertainUnknown"]);
  });
  it("says why sending is not possible, and shows no form when the list could not be read", async () => {
    h.stop = "off";
    expect((await page()).textContent).toContain("Sending is switched off on this site.");
    h.plan = null;
    const body = await page();
    expect(body.querySelector("form")).toBeNull();
    expect(body.textContent).toContain("could not be read");
  });
  it("a person who is no operator sees nothing", async () => {
    h.gate.mockRejectedValueOnce(new Error("NOT_FOUND"));
    await expect(page()).rejects.toThrow("NOT_FOUND");
  });
});

describe("the form", () => {
  const rest = { sameMailbox: "", leftOutAs: "", late: null as string | null, undecided: false, again: false, otherDay: null, open: true, state: null, applies: null as string | null };
  const people = [{ ...rest, id: "a", email: "ana@studio.ca", greeting: "Hi Ana,", role: "Owner", studios: "Real One", looksLikeTest: false, leftOut: false }, { ...rest, id: "d", email: "demo@studio.ca", greeting: "Hi,", role: "Team member", studios: "Demo Two", looksLikeTest: true, leftOut: true }];
  const mount = (stop: string | null = null, list: typeof people = people) => act(() => root.render(createElement(TermsNoticeForm, { shown: "print", version: "2026-12-24", stop, people: list })));
  const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const radio = (value: string) => host.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  const type = (value: string) => act(() => {
    const input = host.querySelector<HTMLInputElement>('input[autocomplete="off"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("starts as a dry run with the demo left out", async () => {
    mount();
    expect(radio("dry_run").checked).toBe(true);
    expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map((box) => box.checked)).toEqual([false, true]);
    await act(async () => submit().click());
    expect(h.send).toHaveBeenCalledWith({ mode: "dry_run", shown: "print", again: false, phrase: "" });
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Dry run. Nothing was sent. It would go to 1: ana@studio.ca.");
  });
  it("sends only after the exact words", async () => {
    mount();
    act(() => radio("send").click());
    expect(submit().disabled).toBe(true);
    type("SEND 2 NOTICES 2026-12-24");
    expect(submit().disabled).toBe(true);
    type("SEND 1 NOTICE 2026-12-24");
    expect(submit().disabled).toBe(false);
    await act(async () => submit().click());
    expect(h.send).toHaveBeenCalledWith({ mode: "send", shown: "print", again: false, phrase: "SEND 1 NOTICE 2026-12-24" });
  });
  it("saves a choice at once and shows what the server holds, not what the page remembers", async () => {
    mount();
    const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await act(async () => boxes()[0].click());
    expect(h.choose).toHaveBeenCalledWith({ userId: "a", leaveOut: true });
    expect(boxes()[0].checked).toBe(false);
    mount(null, people.map((p) => ({ ...p, leftOut: true })));
    expect(boxes()[0].checked).toBe(true);
    expect(host.textContent).toContain("Send to 0");
  });
  it("a later owner has a box to include them, off until it is chosen", async () => {
    const later = { ...people[0], id: "l", email: "late@studio.ca", late: "Accepted Hone's terms on December 24, 2026.", leftOut: true };
    mount(null, [people[0], later]);
    const box = () => host.querySelector<HTMLInputElement>('input[aria-label="Include late@studio.ca"]')!;
    expect(box().checked).toBe(false);
    expect(host.textContent).toContain("Send to 1");
    await act(async () => box().click());
    expect(h.choose).toHaveBeenCalledWith({ userId: "l", leaveOut: false });
    mount(null, [people[0], { ...later, leftOut: false }]);
    expect(box().checked).toBe(true);
    expect(host.textContent).toContain("Send to 2");
  });
  it("names the closed login that keeps somebody out", () => {
    mount(null, [{ ...people[0], leftOut: true, leftOutAs: "jane+old@studio.ca" }]);
    expect(host.textContent).toContain("Left out as jane+old@studio.ca, a login of the same mailbox. Clearing the box takes that back too.");
  });
  it("skips who had an email for another day until the box is ticked, and then asks for other words", () => {
    mount(null, people.map((p) => ({ ...p, leftOut: false, again: p.id === "a" })));
    act(() => radio("send").click());
    expect(host.textContent).toContain("SEND 1 NOTICE 2026-12-24 to confirm");
    act(() => host.querySelector<HTMLInputElement>('input[name="again"]')!.click());
    expect(host.textContent).toContain("SEND 2 NOTICES 2026-12-24 1 AGAIN to confirm");
  });
  it("cannot choose sending while it is stopped", () => {
    mount("off");
    expect(radio("send").disabled).toBe(true);
  });
});

// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ create: vi.fn(), save: vi.fn(), revise: vi.fn(), offer: vi.fn(), link: vi.fn(async (): Promise<unknown> => ({ status: "free" })), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@/app/admin/studios/new/actions", () => ({ createStudioAction: h.create, saveStudioDraftAction: h.save }));
vi.mock("@/app/admin/studios/new/booking-link-action", () => ({ checkBookingLinkAction: h.link }));
vi.mock("@/app/admin/studios/[id]/agreement-actions", () => ({ reviseOfferAction: h.revise, offerToCurrentOwnerAction: h.offer }));
import { OfferWizard, type WizardMode } from "@/app/admin/studios/offer-wizard";
import type { FrontDeskState } from "@/app/admin/studios/front-desk-note";
import { wizardZones } from "@/app/admin/studios/wizard-zones";
import { EMPTY_FORM, type StudioForm } from "@/lib/commercial/offer";
import { buildStatement, type ClientFee } from "@/lib/commercial/statement";
import { buildStudioInvitationEmail } from "@/lib/email/templates/studio-invitation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ID = "11111111-1111-4111-8111-111111111111", ORIGIN = "https://twin.example.test";
const full: StudioForm = {
  ...EMPTY_FORM, name: "Example Studio", slug: "example-studio", ownerFirstName: "Test", ownerLastName: "Owner", ownerEmail: "owner@example.test",
  country: "CA", region: "BC", timezone: "America/Vancouver", plan: "studio", arrangement: "complimentary", internalNotes: "Only for Hone",
};
const zones = wizardZones();
let host: HTMLDivElement, root: Root;
const mount = (initial: StudioForm, mode: WizardMode = { kind: "create", draftId: ID, revision: 0 }, over: { planPage?: boolean; frontDesk?: FrontDeskState; payable?: { standard: boolean; dollar: boolean }; clientFee?: ClientFee } = {}) =>
  act(async () => root.render(createElement(OfferWizard, { mode, title: "New studio", initial, origin: ORIGIN, zones, planPage: true, payable: { standard: true, dollar: true }, frontDesk: "off", ...over })));
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name && !b.closest("ol")) as HTMLButtonElement;
const click = (target: HTMLElement) => act(async () => target.click());
const title = () => document.querySelector("#step-title")?.textContent;
const type = (id: string, value: string) => act(async () => {
  const input = document.getElementById(id) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
  input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
});
const radio = (name: string, value: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!;
const preview = () => document.querySelector('[aria-label="Owner preview"]')!.textContent;
const toStep = (n: number) => click([...document.querySelectorAll<HTMLButtonElement>("ol button")][n]);
const toReview = () => click([...document.querySelectorAll<HTMLButtonElement>("ol button")][4]);

beforeEach(() => { host = document.body.appendChild(document.createElement("div")); root = createRoot(host); vi.clearAllMocks(); });
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });

describe("the five steps", () => {
  it("stay on the step whose answers are missing, and name each one", async () => {
    await mount(EMPTY_FORM);
    await click(button("Continue to plan"));
    expect(title()).toBe("Studio information");
    expect(document.getElementById("name-error")?.textContent).toBeTruthy();
    expect(document.getElementById("ownerEmail")?.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("plan-error")).toBeNull();
  });

  it("jumping to the review from the first step still lands on the first missing answer", async () => {
    await mount({ ...full, arrangement: "" });
    await toReview();
    expect(title()).toBe("What will this studio pay?");
    expect(document.body.textContent).toContain("Choose an arrangement.");
  });

  it("suggest the booking link until the operator types one, and clear the state when the country changes", async () => {
    await mount({ ...EMPTY_FORM, country: "CA", region: "BC", timezone: "America/Vancouver" });
    await type("name", "North & Co");
    expect((document.getElementById("slug") as HTMLInputElement).value).toBe("north-and-co");
    await type("slug", "north");
    await type("name", "North Two");
    expect((document.getElementById("slug") as HTMLInputElement).value).toBe("north");
    await type("country", "US");
    expect((document.getElementById("region") as HTMLSelectElement).value).toBe("");
    expect((document.getElementById("timezone") as HTMLSelectElement).value).toBe("");
  });

  it("shows timezone names exactly as the server wrote them, so an older browser draws the same page", async () => {
    const listed = zones.all.find((zone) => zone.value === "America/Vancouver")!, name = listed.label;
    listed.label = "Named by the server, Vancouver";
    try {
      await mount(full);
      expect(document.querySelector('#timezone option[value="America/Vancouver"]')?.textContent).toBe("Named by the server, Vancouver");
      await toReview();
      expect(document.body.textContent).toContain("TimezoneNamed by the server, Vancouver");
    } finally {
      listed.label = name;
    }
  });

  it("names a missing booking link with the words of its field", async () => {
    await mount({ ...full, name: "", slug: "" });
    await click(button("Continue to plan"));
    expect(document.getElementById("slug-error")?.textContent).toBe("Booking link is required.");
  });

  it("shows the real booking link, says when it is taken and offers a free one", async () => {
    vi.useFakeTimers();
    try {
      h.link.mockResolvedValue({ status: "taken", instead: "example-studio-2" });
      await mount(full);
      expect(document.body.textContent).toContain("twin.example.test/book/example-studio");
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(document.body.textContent).toContain("Another studio uses this link.");
      h.link.mockResolvedValue({ status: "free" });
      await click(button("Use example-studio-2"));
      expect((document.getElementById("slug") as HTMLInputElement).value).toBe("example-studio-2");
      expect(document.body.textContent).not.toContain("Another studio uses this link.");
    } finally { vi.useRealTimers(); }
  });

  it("suggest the timezone of the place, keep one the operator chose, and find any zone by city", async () => {
    await mount({ ...full, region: "", timezone: "" });
    await type("region", "ON");
    expect((document.getElementById("timezone") as HTMLSelectElement).value).toBe("America/Toronto");
    expect(document.body.textContent).toMatch(/It is \d{1,2}:\d\d [AP]M there now\. Suggested from the location\./);
    await type("timezone-search", "Honolulu");
    expect(document.querySelector('#timezone option[value="Pacific/Honolulu"]')).toBeTruthy();
    await type("timezone", "Pacific/Honolulu");
    await type("region", "BC");
    expect((document.getElementById("timezone") as HTMLSelectElement).value).toBe("Pacific/Honolulu");
  });

  it("changing the plan returns the team to that plan's own size", async () => {
    await mount(full);
    await toStep(1);
    await click(document.querySelector<HTMLElement>('[role="switch"], input[type="checkbox"]')!);
    expect((document.getElementById("practitioners") as HTMLInputElement).value).toBe("3");
    await click(radio("plan", "solo"));
    expect(document.getElementById("practitioners")).toBeNull();
    expect(preview()).toContain("1 practitioner, no receptionist");
    expect(preview()).not.toContain("Up to 3 practitioners");
  });

  it("$1 asks how long, and the owner preview names the later price before anything is sent", async () => {
    await mount({ ...full, plan: "solo", arrangement: "" });
    await toStep(2);
    expect(preview()).toContain("The price appears here");
    await click(radio("pays", "one_dollar"));
    expect(radio("duration", "ongoing").checked).toBe(true);
    expect(document.body.textContent).toContain("Renews at $1 until cancelled.");
    expect(preview()).toMatch(/\$1USD \/ monthPlus applicable tax.*RenewsMonthly at \$1EndsWhen cancelled/);
    await click(radio("duration", "3"));
    expect(document.body.textContent).toContain("Then $49 USD per month, from the fourth payment.");
    expect(preview()).toContain("Then$49 from the fourth payment");
    await click(radio("pays", "free"));
    expect(radio("arrangement", "complimentary").checked).toBe(true);
    expect(preview()).toContain("$0USD / month");
    await click(radio("pays", "internal"));
    await click(button("Continue to payment"));
    expect(document.body.textContent).toContain("Payment methodNot required");
  });

  it("closes a price that no owner could pay, and says why", async () => {
    await mount(full, undefined, { payable: { standard: false, dollar: false } });
    await toStep(2);
    expect([...document.querySelectorAll<HTMLInputElement>('input[name="pays"]')].filter((i) => i.disabled).map((i) => i.value)).toEqual(["standard", "one_dollar"]);
    expect(document.body.textContent).toContain("only free access can be offered");
  });
});

describe("the review", () => {
  it("shows the whole agreement and exactly the email that is sent, without the internal notes in it", async () => {
    await mount(full);
    await toReview();
    const statement = buildStatement({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null }, true);
    for (const row of statement.rows) expect(document.body.textContent).toContain(row.label + row.value);
    const frame = document.querySelector("iframe")!;
    expect(frame.getAttribute("srcdoc")).toBe(buildStudioInvitationEmail({ studioId: ID, studioName: "Example Studio", ownerFirstName: "Test", statement, origin: ORIGIN }).html);
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).not.toContain("Only for Hone");
    for (const name of ["Save draft", "Create without sending", "Create studio and send invitation", "Cancel"]) expect(button(name), name).toBeTruthy();
  });

  it("names the page for choosing a plan only while owners can use it", async () => {
    const year = new Date().getUTCFullYear() + 1;
    const until = { ...full, arrangement: "free_until" as const, freeThrough: year + "-06-30" };
    await mount(until);
    await toReview();
    expect(document.body.textContent).toContain(`To continue after June 30, ${year}, choose a plan in Settings, Subscription, or write to hello@hone.care.`);
    await mount(until, undefined, { planPage: false });
    expect(document.body.textContent).toContain(`To continue after June 30, ${year}, write to hello@hone.care.`);
    expect(document.body.textContent).not.toContain("Settings, Subscription");
  });

  it("shows the operator the same words about Hone's fee that the owner will read", async () => {
    await mount(full);
    await toReview();
    expect(document.body.textContent).toContain("starts for your studio only after its owner accepts it in Hone");
    await mount(full, undefined, { clientFee: "running" });
    expect(document.body.textContent).toContain("which its owner accepted. This offer does not change that fee.");
    expect(document.body.textContent).not.toContain("only after its owner accepts it");
  });

  it("says that Front Desk is still off when the team has a receptionist, until it is on", async () => {
    await mount(full);
    await toReview();
    expect(document.body.textContent).toContain("Front Desk is still off for this studio, so the owner cannot invite a receptionist yet.");
    await mount(full, undefined, { frontDesk: "available" });
    expect(document.body.textContent).not.toContain("Front Desk is still off");
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount({ ...full, plan: "solo" });
    await toReview();
    expect(document.body.textContent).not.toContain("Front Desk is still off");
  });

  it("two fast clicks create one studio, and the operator lands on it", async () => {
    let answer!: (value: unknown) => void;
    h.create.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await mount(full);
    await toReview();
    const send = button("Create studio and send invitation");
    await click(send);
    await click(send);
    expect(h.create).toHaveBeenCalledExactlyOnceWith({ draftId: ID, revision: 0, form: full, send: true, secondStudio: false });
    await act(async () => answer({ status: "created", studioId: ID, mail: "sent" }));
    expect(h.push).toHaveBeenCalledWith("/admin/studios/" + ID);
  });

  it("asks before one more studio for the same person, and keeps the choice not to send", async () => {
    h.create.mockResolvedValueOnce({ status: "needs_confirmation", revision: 1 }).mockResolvedValueOnce({ status: "created", studioId: ID, mail: null });
    await mount(full);
    await toReview();
    await click(button("Create without sending"));
    expect(document.body.textContent).toContain("This person already has a studio");
    expect(h.push).not.toHaveBeenCalled();
    await click(button("Create one more"));
    expect(h.create.mock.calls[1][0]).toMatchObject({ send: false, secondStudio: true, revision: 1 });
  });

  it("a refused answer goes back to its field, and a lost answer says a retry is safe", async () => {
    h.create.mockResolvedValueOnce({ status: "invalid", errors: { slug: "Another studio uses this booking link." }, revision: 1 }).mockRejectedValueOnce(new Error("offline"));
    await mount(full);
    await toReview();
    await click(button("Create studio and send invitation"));
    expect(title()).toBe("Studio information");
    expect(document.getElementById("slug-error")?.textContent).toContain("Another studio");
    await toReview();
    await click(button("Create studio and send invitation"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("never creates a second studio");
    expect(h.create.mock.calls.map((c) => c[0].revision)).toEqual([0, 1]);
  });

  it("waits while the owner is paying for a plan, and the next try follows on", async () => {
    h.create.mockResolvedValueOnce({ status: "checkout_open", revision: 1 }).mockResolvedValueOnce({ status: "created", studioId: ID, mail: "sent" });
    await mount(full);
    await toReview();
    await click(button("Create studio and send invitation"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Wait 35 minutes");
    expect(h.push).not.toHaveBeenCalled();
    await click(button("Create studio and send invitation"));
    expect(h.create.mock.calls[1][0]).toMatchObject({ revision: 1, secondStudio: false });
  });
});

describe("a draft", () => {
  it("is saved half filled, with no studio and no email, and the next save follows on from it", async () => {
    h.save.mockResolvedValueOnce({ status: "saved", revision: 1 }).mockResolvedValueOnce({ status: "changed" });
    await mount({ ...EMPTY_FORM, name: "Half" });
    await click(button("Save draft"));
    expect([...document.querySelectorAll('[role="status"]')].map((s) => s.textContent).join()).toContain("no email was sent");
    expect(window.location.search).toBe("?draft=" + ID);
    await click(button("Save draft"));
    expect(h.save.mock.calls.map((c) => c[1])).toEqual([0, 1]);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("another tab");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("Cancel asks first when something is not saved", async () => {
    await mount(full);
    await click(button("Cancel"));
    expect(h.push).toHaveBeenCalledWith("/admin/onboarding");
    h.push.mockClear();
    await type("name", "Changed");
    await click(button("Cancel"));
    expect(h.push).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Leave without saving?");
  });
});

it("changing an existing offer keeps the studio fixed and has no draft", async () => {
  h.revise.mockResolvedValue({ status: "revised", mail: "sent" });
  await mount(full, { kind: "revise", studioId: ID, base: "b1" });
  expect(document.getElementById("slug")).toBeNull();
  expect(document.getElementById("country")).toBeNull();
  expect(document.getElementById("ownerEmail")).toBeTruthy();
  expect(button("Save draft")).toBeUndefined();
  await toReview();
  await click(button("Save and send invitation"));
  expect(h.revise).toHaveBeenCalledWith({ studioId: ID, base: "b1", form: full, send: true, secondStudio: false });
  expect(h.create).not.toHaveBeenCalled();
});

describe("an offer for a studio that has an owner", () => {
  const current = (subscriber: boolean): WizardMode => ({ kind: "current", studioId: ID, subscriber });
  it("starts at the plan, needs a reason, sends no email and says where the owner accepts", async () => {
    h.offer.mockResolvedValue({ status: "offered" });
    await mount({ ...full, region: "", country: "", ownerFirstName: "" }, current(false));
    expect(title()).toBe("Subscription plan");
    expect(document.querySelectorAll("ol button")).toHaveLength(4);
    await toStep(3);
    expect(title()).toBe("Review and offer");
    expect(document.querySelector("iframe")).toBeNull();
    await click(button("Make this offer"));
    expect(document.body.textContent).toContain("Write down why.");
    expect(h.offer).not.toHaveBeenCalled();
    await type("reason", "Agreed by phone");
    await click(button("Make this offer"));
    expect(h.offer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ studioId: ID, reason: "Agreed by phone" }));
    expect(h.push).toHaveBeenCalledWith("/admin/studios/" + ID);
  });
  it("a paying studio keeps its plan, cannot be made free here, and hears a refusal in words", async () => {
    h.offer.mockResolvedValue({ status: "same" });
    await mount({ ...full, arrangement: "standard" }, current(true));
    expect(radio("plan", "solo").disabled).toBe(true);
    await click(button("Continue to arrangement"));
    expect(radio("pays", "free").disabled && radio("pays", "internal").disabled).toBe(true);
    await toStep(3);
    await type("reason", "Test");
    await click(button("Make this offer"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("This is the price the studio pays already.");
  });
});

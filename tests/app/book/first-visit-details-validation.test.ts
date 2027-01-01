// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Service } from "@/lib/types/database";
import type { FirstVisitSetup } from "@/lib/booking/first-visit-setup";
import { addDays } from "@/lib/booking/tz";

const actions = vi.hoisted(() => ({ practitioners: vi.fn(), slots: vi.fn(), start: vi.fn(), finish: vi.fn(), push: vi.fn() }));
vi.mock("@/app/book/[slug]/first-visit-actions", () => ({
  firstVisitPractitionersAction: actions.practitioners,
  firstVisitSlotsAction: actions.slots,
  startFirstVisitBookingAction: actions.start,
}));
vi.mock("@/app/book/[slug]/visit/finish/actions", () => ({ finishBookingAction: actions.finish }));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: actions.push, refresh: vi.fn() }) }));

import { FirstVisitBooking } from "@/app/book/[slug]/FirstVisitBooking";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TODAY = "2027-01-12";
const treatment = { id: "t1", title: "Treatment consent", body: "Synthetic consent text.", form_type: "treatment_consent", templateHash: "h1" };
const card = { id: "t2", title: "Card authorization", body: "Synthetic card text.", form_type: "card_authorization", templateHash: "h2" };
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const frame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))); });
const field = (id: string) => container.querySelector<HTMLInputElement>(`#${id}`);
async function type(id: string, value: string) {
  const input = field(id)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = () => act(async () => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

async function mount(setup: Partial<FirstVisitSetup> = {}, chooseSlot = true) {
  await act(async () => root.render(createElement(FirstVisitBooking, {
    slug: "studio",
    studioName: "Synthetic Studio",
    services: [{ id: "service", name: "Synthetic Consult", default_duration_minutes: 30, price_cents: 0 } as unknown as Service],
    setup: { consents: [], cardAuthorization: null, cardPolicy: "disabled", intakePolicy: "after_booking", policyText: null, ...setup },
    defaultDate: TODAY,
    minDate: TODAY,
    maxDate: "2027-04-30",
    onChangeClientType: () => {},
    portalEnabled: true,
  })));
  if (!chooseSlot) return;
  const slot = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "10:00 AM");
  await act(async () => slot!.click());
}

beforeEach(() => {
  vi.resetAllMocks();
  actions.practitioners.mockResolvedValue({ ok: true, practitioners: [{ id: "p1", name: "Synthetic Practitioner" }] });
  actions.slots.mockImplementation(async ({ from, days }: { from: string; days: number }) => ({
    ok: true,
    days: Array.from({ length: days }, (_, i) => {
      const date = addDays(from, i);
      return { date, slots: [{ start: `${date}T15:00:00Z`, end: `${date}T15:30:00Z`, startLabel: "10:00 AM" }] };
    }),
  }));
  actions.start.mockResolvedValue({ ok: false, error: "stop here" });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("marks email and phone as required on the first details screen", async () => {
  await mount();
  for (const id of ["first-visit-name", "first-visit-email", "first-visit-phone"]) {
    expect(field(id)?.getAttribute("aria-required")).toBe("true");
    expect(field(id)?.closest("label")?.textContent).toContain("Required");
  }
});

it("stops on the first missing contact field with an inline error, focuses it and keeps the other answers", async () => {
  await mount();
  await type("first-visit-name", "Synthetic Client");
  await type("first-visit-phone", "12");
  await submit();
  expect(actions.start).not.toHaveBeenCalled();
  expect(field("first-visit-email")?.getAttribute("aria-invalid")).toBe("true");
  expect(container.querySelector("#first-visit-email-error")?.textContent).toBe("Enter your email address.");
  expect(container.querySelector("#first-visit-phone-error")?.textContent).toBe("Enter a phone number with at least 7 digits.");
  await frame();
  expect(document.activeElement).toBe(field("first-visit-email"));
  expect(field("first-visit-name")?.value).toBe("Synthetic Client");

  await type("first-visit-email", "client@example.test");
  expect(container.querySelector("#first-visit-email-error")).toBeNull();
  await type("first-visit-phone", "416 555 0100");
  await submit();
  expect(actions.start).toHaveBeenCalledOnce();
});

it("only retries the first visit with the actual forms and policy the client reviewed", async () => {
  const setup = { consents: [treatment, studioAgreement], policyText: "First terms", policyHash: "v1" };
  actions.start.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await mount(setup);
  await type("first-visit-name", "Synthetic Client");
  await type("first-visit-email", "client@example.test");
  await type("first-visit-phone", "416 555 0100");
  for (const id of ["agree-t1", "agree-t3", "policy"]) {
    await act(async () => field(`first-visit-${id}`)!.click());
  }
  await type("first-visit-signature", "Synthetic Client");
  await submit();
  expect(actions.start).toHaveBeenCalledTimes(1);
  await mount({ ...setup }, false);
  expect(field("first-visit-signature")!.value).toBe("Synthetic Client");
  expect(field("first-visit-agree-t1")!.checked).toBe(true);
  expect(field("first-visit-policy")!.checked).toBe(true);
  await mount({
    ...setup, policyText: "Revised terms", policyHash: "v2",
    consents: [{ ...treatment, body: "New agreement", templateHash: "updated" }, studioAgreement],
  }, false);
  expect(field("first-visit-name")!.value).toBe("Synthetic Client");
  expect(field("first-visit-agree-t3")!.checked).toBe(true);
  expect(field("first-visit-agree-t1")!.checked).toBe(false);
  expect(field("first-visit-policy")!.checked).toBe(false);
  expect(field("first-visit-signature")!.value).toBe("");
  await submit();
  expect(actions.start).toHaveBeenCalledTimes(1);
  for (const id of ["agree-t1", "policy"]) {
    await act(async () => field(`first-visit-${id}`)!.click());
  }
  await type("first-visit-signature", "Synthetic Client");
  await submit();
  expect(actions.start).toHaveBeenCalledTimes(2);
  const retry = actions.start.mock.calls[1]![0] as FormData;
  expect(retry.getAll("template")).toEqual(["t1:updated", "t3:h3"]);
  expect(retry.get("policy_accepted")).toBe("true");
});

it("points at the unchecked form and the missing signature instead of a generic message", async () => {
  await mount({ consents: [treatment] });
  await type("first-visit-name", "Synthetic Client");
  await type("first-visit-email", "client@example.test");
  await type("first-visit-phone", "416 555 0100");
  await submit();
  expect(actions.start).not.toHaveBeenCalled();
  expect(container.querySelector("#first-visit-agree-t1-error")).not.toBeNull();
  await frame();
  expect(document.activeElement).toBe(field("first-visit-agree-t1"));
});

const studioAgreement = { id: "t3", title: "Studio agreement", body: "Synthetic admin text.", form_type: "policy_acknowledgement", templateHash: "h3" };

it("before the intake signs the policy, admin agreements and card authorization once, and leaves treatment consent for after the answers", async () => {
  await mount({ consents: [treatment, studioAgreement], cardAuthorization: card, cardPolicy: "required", intakePolicy: "before_confirmation", policyText: "Synthetic policy." });
  expect(container.textContent).not.toContain("Treatment consent");
  expect(container.textContent).toContain("Studio agreement");
  expect(container.textContent).toContain("Booking policy");
  expect(container.textContent).toContain("Card authorization");
  expect(container.querySelectorAll('input[autocomplete="name"]:not(#first-visit-name)')).toHaveLength(1);
  expect(container.querySelector("#first-visit-signature-hint")?.textContent).toMatch(/after your intake/i);
});

it("asks for no signature before the intake when only treatment consent is owed and no card is saved", async () => {
  await mount({ consents: [treatment], cardAuthorization: card, cardPolicy: "optional", intakePolicy: "before_confirmation", policyText: "Synthetic policy." });
  expect(field("first-visit-signature")).toBeNull();
  await type("first-visit-name", "Synthetic Client");
  await type("first-visit-email", "client@example.test");
  await type("first-visit-phone", "416 555 0100");
  await act(async () => field("first-visit-policy")!.click());
  await submit();
  expect(actions.start).toHaveBeenCalledOnce();
  const sent = actions.start.mock.calls[0]![0] as FormData;
  expect(sent.getAll("template")).toEqual([]);
  expect(sent.get("policy_accepted")).toBe("true");
});

it("keeps contact and time choices fixed while the first visit is being booked", async () => {
  const request = Promise.withResolvers<{ ok: false; error: string }>();
  actions.start.mockReturnValueOnce(request.promise);
  await mount();
  await type("first-visit-name", "Synthetic Client");
  await type("first-visit-email", "client@example.test");
  await type("first-visit-phone", "4165550100");
  await submit();
  const locked = field("first-visit-email")?.matches(":disabled");
  await act(async () => request.resolve({ ok: false, error: "Try again" }));
  expect(locked).toBe(true);
  expect(field("first-visit-email")?.matches(":disabled")).toBe(false);
});

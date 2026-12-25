// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/admin/studios/[id]/agreement-actions", () => ({ extendFreeAccessAction: vi.fn(), sendOfferAction: vi.fn(), withdrawInvitationAction: vi.fn() }));
vi.mock("@/app/admin/studios/[id]/access-ending-actions", () => ({ startAccessEndingAction: vi.fn(), resendAccessEndingAction: vi.fn(), withdrawAccessEndingAction: vi.fn() }));
import { AgreementSection } from "@/app/admin/studios/[id]/agreement-section";
import { EndAccessForm } from "@/app/admin/studios/[id]/end-access/end-access-form";
import type { FrontDeskState } from "@/app/admin/studios/front-desk-note";
import type { Agreement } from "@/lib/commercial/agreement";
import { canEndAccess, type StudioCommercial } from "@/lib/commercial/server";
import type { Offer } from "@/lib/commercial/offer";
import { buildStatement } from "@/lib/commercial/statement";
import { ADMIN_ROLLOUTS } from "@/lib/rollouts/rollout-keys";

const ID = "11111111-1111-4111-8111-111111111111";
const agreement = (over: Partial<Offer> = {}): Agreement => {
  const offer: Offer = { plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null, ...over };
  return {
    id: "a1", version: 1, state: "accepted", ...offer, statement: buildStatement(offer, true), basis: "accepted_by_owner", acceptedAt: "2026-12-01T00:00:00Z",
    createdAt: "2026-12-01T00:00:00Z", createdByEmail: "operator@example.test", reason: null,
  } as unknown as Agreement;
};
const nothing: StudioCommercial = { paidPlan: null, canceled: null, inForce: null, open: null, waiting: null, history: [], unreadable: [], messages: [], account: null, invitedUntil: null, ending: null };
const canceled = { plan: "solo", at: "2026-12-20T12:00:00Z" } as const;
const show = (over: Partial<StudioCommercial>, frontDesk: FrontDeskState = "available") => {
  const box = document.createElement("div");
  box.innerHTML = renderToStaticMarkup(createElement(AgreementSection, { studioId: ID, commercial: { ...nothing, ...over }, frontDesk }));
  return box;
};
const text = (box: HTMLElement) => box.textContent ?? "";
const buttons = (box: HTMLElement) => [...box.querySelectorAll("button, a")].map((b) => b.textContent);

describe("a canceled plan", () => {
  it("is shown as canceled, not as paid, and more free time can be given", () => {
    const box = show({ canceled, inForce: agreement({ arrangement: "free_until", freeThrough: "2027-06-30" }) });
    expect(text(box)).toContain("Solo, canceled");
    expect(text(box)).toContain("New bookings and new charts are stopped.");
    expect(text(box)).not.toContain("Solo, paid");
    expect(buttons(box)).toEqual(expect.arrayContaining(["Extend free time", "Make complimentary"]));
  });
  it("offers no end of complimentary access, and says so for an older studio without an agreement", () => {
    expect(canEndAccess({ ...nothing, canceled })).toBe(false);
    const box = show({ canceled });
    expect(text(box)).toContain("subscription was canceled on");
    expect(text(box)).not.toContain("Its access is complimentary");
    expect(buttons(box)).not.toContain("End complimentary access");
  });
  it("a running plan cannot be extended", () => {
    const box = show({ paidPlan: "solo", inForce: agreement({ arrangement: "free_until", freeThrough: "2027-06-30" }) });
    expect(buttons(box)).not.toContain("Extend free time");
  });
});

it("an old version that cannot be read stays in the list and says so, below the one in force", () => {
  const inForce = { ...agreement(), version: 2 };
  const box = show({ inForce, history: [inForce], unreadable: [{ id: "old", version: 1, state: "superseded", createdAt: "2026-11-01T00:00:00Z", createdByEmail: "operator@example.test" }] });
  expect(text(box)).toContain("Version 1Could not read");
  expect(text(box)).not.toContain("The agreement could not be read");
});

describe("the end of complimentary access", () => {
  const ending = (state: "announced" | "ended") => ({
    id: "e1", lastDay: "2027-04-30", endsAt: "2027-05-01T04:00:00Z", reason: "The pilot is over", messageId: "m1", createdByEmail: "operator@example.test", state,
    message: { id: "m1", recipient: "owner@example.test", state: "sent", errorCode: null, attempts: 1, lastAttemptAt: null, settledAt: "2026-12-24T00:00:00Z", createdAt: "2026-12-24T00:00:00Z" },
  }) as unknown as NonNullable<StudioCommercial["ending"]>;
  it.each(["announced", "ended"] as const)("%s: the Arrangement row names the last day, not no end date", (state) => {
    const box = show({ inForce: agreement(), ending: ending(state) });
    expect(text(box)).toContain("Complimentary through April 30, 2027");
    expect(text(box)).not.toContain("with no end date");
  });
  it("without a notice the row is what the owner accepted", () => {
    expect(text(show({ inForce: agreement() }))).toContain("Complimentary, with no end date");
  });
});

describe("Front Desk", () => {
  const OFF = "Front Desk is still off for this studio";
  it("is named as off for every kind of Studio plan until it is on", () => {
    for (const over of [{ paidPlan: "studio" as const }, { inForce: agreement() }, { open: { ...agreement(), state: "sent" as const } }]) {
      const box = show(over, "off");
      expect(text(box)).toContain(OFF);
      // The link shows only while Feature rollouts has the switch; the note is true with and without it.
      const listed = ADMIN_ROLLOUTS.some((r) => (r.key as string) === "front_desk");
      expect(box.querySelector('a[href="/admin/rollouts"]') !== null).toBe(listed);
      expect(text(box).includes("Admin has no switch for it.")).toBe(!listed);
      expect(text(show(over, "available"))).not.toContain("Front Desk");
      expect(text(show(over, "unknown"))).toContain("could not read whether Front Desk is on");
    }
  });
  it("is not named for a plan without a receptionist or a studio without a plan", () => {
    for (const over of [{ paidPlan: "solo" as const }, { inForce: agreement({ plan: "solo", practitioners: 1, receptionists: 0 }) }, {}]) {
      expect(text(show(over, "off"))).not.toContain("Front Desk");
    }
  });
});

describe("the dialog that ends access", () => {
  let host: HTMLDivElement, root: Root;
  beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });
  const open = async (noAgreement: boolean) => {
    await act(async () => root.render(createElement(EndAccessForm, { studioId: ID, studioName: "Example Studio", ownerEmail: "owner@example.test", earliest: "2027-04-30", origin: "https://twin.example.test", noAgreement })));
    await act(async () => {
      const reason = document.getElementById("reason") as HTMLInputElement;
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(reason), "value")!.set!.call(reason, "The pilot is over");
      reason.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => ([...document.querySelectorAll("button")].find((b) => b.textContent === "Send the notice") as HTMLButtonElement).click());
    return document.querySelector('[role="dialog"], [role="alertdialog"], dialog')?.textContent ?? "";
  };
  it("warns about an internal studio only when the studio has no agreement", async () => {
    expect(await open(true)).toContain("Never end an internal studio.");
    await act(async () => root.unmount());
    root = createRoot(host);
    const plain = await open(false);
    expect(plain).toContain("Type Example Studio to confirm");
    expect(plain).not.toContain("internal studio");
  });
});

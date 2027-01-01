// @vitest-environment jsdom
import { act, createElement, useState, type ComponentProps, type FormEvent, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CancelForm } from "@/app/cancel/[token]/CancelForm";
import { IntakeWizard } from "@/app/intake/[token]/IntakeWizard";
import { InvitationContainer } from "@/app/invitation/[token]/InvitationContainer";
import { PortalLoginForm } from "@/app/portal/login/LoginForm";
import { PortalNotificationsForm } from "@/app/portal/PortalNotificationsForm";
import { PortalProfileForm } from "@/app/portal/PortalProfileForm";
import { PortalRebookCard } from "@/app/portal/PortalRebookCard";
import { PortalReplyForm } from "@/app/portal/PortalReplyForm";
import { RescheduleForm } from "@/app/reschedule/[token]/RescheduleForm";
import { IntakeQuestionField } from "@/components/intake/intake-question-field";
import { HOLD_EARLY_SENDS } from "@/lib/forms/early-send";
import type { QuestionType } from "@/lib/intake/questions";
import { field, leavePage, page, press, send, startAfter, strictBoxes, takesNoTap } from "@/tests/helpers/slow-page";

const DAY = "2030-01-07";
const LATER = "2030-01-15";
const NEXT_WEEK = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
const { sent, action, slots, rebookSlots } = vi.hoisted(() => {
  const sent: Record<string, unknown[]> = {};
  const slots = [{ start: "2030-01-07T15:00:00.000Z", end: "2030-01-07T15:30:00.000Z", startLabel: "10:00 am" }];
  const plain = (value: unknown) => (value instanceof FormData ? Object.fromEntries(value.entries()) : value);
  const action = (name: string, answer: unknown = { ok: false, error: "Recorded." }) => async (...args: unknown[]) => {
    (sent[name] ??= []).push(args.length === 1 ? plain(args[0]) : args.map(plain));
    return typeof answer === "function" ? answer(args[0]) : answer;
  };
  return { sent, action, slots, rebookSlots: vi.fn<(query: { date: string }) => unknown>() };
});

vi.mock("next/navigation", () => {
  const router = { push: () => {}, refresh: () => {} };
  return { useRouter: () => router };
});
vi.mock("@/app/portal/rebook-actions", () => ({
  loadPortalRebookSlotsAction: action("rebookSlots", rebookSlots),
  loadPortalRebookNextAvailableAction: action("rebookNext"),
  bookAnotherAppointmentAction: action("rebook"),
}));
vi.mock("@/app/intake/[token]/actions", () => ({ saveIntakeStepAction: action("intakeStep"), submitIntakeAction: action("intake") }));
vi.mock("@/app/cancel/[token]/actions", () => ({ publicCancelAppointmentAction: action("cancel") }));
vi.mock("@/app/reschedule/[token]/actions", () => ({
  fetchRescheduleSlotsAction: action("rescheduleSlots", { ok: true, slots }),
  fetchNextAvailableDateForRescheduleAction: action("rescheduleNext"),
  rescheduleAppointmentViaTokenAction: action("reschedule"),
}));
vi.mock("@/app/portal/login/actions", () => ({ requestPortalMagicLinkAction: action("login") }));
vi.mock("@/app/portal/portal-message-actions", () => ({ createPortalMessageReplyAction: action("reply") }));
vi.mock("@/app/portal/notification-actions", () => ({ saveReminderChoice: action("reminder", { ok: true }) }));
vi.mock("@/app/portal/profile-actions", () => ({ saveProfile: action("profile", { error: "Recorded." }) }));
vi.mock("@/app/portal/profile-photo-actions", () => ({ changeProfilePhoto: action("photo") }));
vi.mock("@/app/invitation/[token]/actions", () => ({
  bookInvitationSlotAction: action("inviteBook", { kind: "error", retryable: true }),
  timesDontWorkAction: action("inviteNote", { kind: "error", retryable: true }),
  declineInvitationAction: action("inviteDecline"),
  loadInvitationAction: action("inviteLoad"),
  noTimesWorkAction: action("inviteNoTimes"),
  noLongerNeedAction: action("inviteNoNeed"),
  requestInvitationProofAction: action("inviteCode"),
  submitInvitationProofAction: action("inviteProof"),
}));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView ??= () => {};
  for (const key of Object.keys(sent)) delete sent[key];
});
afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

const cancelling = (requiresAcknowledgement: boolean) => createElement(CancelForm, {
  token: "t", requiresAcknowledgement, presentedPolicyHash: "policy", freeConsultationWaitlistOnly: false,
  waitlistBookingSlug: null, rescheduleEnabled: true, portalHref: null,
});
const moving = (requiresAcknowledgement: boolean) => createElement(RescheduleForm, {
  token: "t", durationMinutes: 30, studioTimezone: "America/Toronto", studioPublicBookingHorizonMonths: 3,
  requiresAcknowledgement, presentedPolicyHash: "policy",
});
const answering = (type: QuestionType, value: unknown, onChange: (v: unknown) => void, notesValue?: unknown) => createElement(IntakeQuestionField, {
  q: { key: "answer", type, label: "Answer", followUpNotesPrompt: "Tell us more" }, value, notesValue, onChange, onNotesChange: onChange,
});
const profileWith = (address: string | null) => createElement(PortalProfileForm, {
  revision: "1",
  profile: {
    name: "Test Person", phone: null, email: null, date_of_birth: null, preferred_name: null, pronouns: null,
    address, emergency_contact_name: null, emergency_contact_phone: null,
  },
});
function type(box: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
}
const reminders = { email_24h: true, email_2h: false, sms_24h: true, sms_2h: false, email_rebooking: true };
const offered = { email_24h: true, email_2h: true, sms_24h: true, sms_2h: true, email_rebooking: true };
const reminderPage = () => createElement(PortalNotificationsForm, { clientId: "c", choices: reminders, offered, smsNotice: "" });

describe("what a person types or chooses before the page works is what Hone receives", () => {
  it("the intake: a line, a date and a longer answer", async () => {
    await startAfter(
      createElement(IntakeWizard, {
        token: "t", studioName: "Studio", initialStep: 1, initialResponses: { phone: "4165550100" }, initialRevision: null,
        questionnaireSnapshot: null, alreadySubmitted: false, consentForms: [],
      }),
      () => {
        field("#legal_name").value = "Test Person";
        field("#date_of_birth").value = "1990-02-03";
        field<HTMLTextAreaElement>("#address").value = "1 Test Street";
      },
    );
    await press("Continue");
    for (const key of ["legal_name", "date_of_birth", "address"]) expect(page().querySelector(`#${key}_error`), key).toBeNull();
    expect(field("#legal_name").value).toBe("Test Person");
    expect(field("#phone").value).toBe("4165550100");
  });

  it("booking again in the portal: the treatment, the day and the note", async () => {
    const first = Promise.withResolvers<void>();
    rebookSlots.mockImplementation(async ({ date }) => {
      if (date === DAY) await first.promise;
      return { ok: true, slots: [{
        start: `${date}T15:00:00.000Z`, end: `${date}T16:00:00.000Z`, startLabel: "10:00 am",
      }] };
    });
    const services = [
      { id: "first", name: "First treatment", default_duration_minutes: 30 },
      { id: "second", name: "Second treatment", default_duration_minutes: 60 },
    ];
    await startAfter(
      createElement(PortalRebookCard, { pageOwner: "current-client", services, timezone: "America/Toronto", minDate: DAY, maxDate: "2030-03-07", studioName: "Studio" }),
      () => {
        field<HTMLSelectElement>("select").value = "second";
        field("input[type=date]").value = LATER;
        field<HTMLTextAreaElement>("textarea").value = "Chin";
      },
    );
    await act(async () => { first.resolve(); });
    expect(sent.rebookSlots.at(-1)).toEqual({ serviceId: "second", date: LATER });
    await press("10:00 am");
    await press("Book appointment");
    expect(sent.rebook).toEqual([{ page_owner: "current-client", serviceId: "second", startsAt: `${LATER}T15:00:00.000Z`, notes: "Chin" }]);
  });

  it("cancelling: the reason and the note", async () => {
    await startAfter(cancelling(false), () => {
      field<HTMLSelectElement>("select").value = "not_ready";
      field<HTMLTextAreaElement>("textarea").value = "Away";
    });
    await send();
    expect(sent.cancel).toEqual([{ token: "t", reason: "not_ready", note: "Away", presented_policy_hash: "policy" }]);
  });

  it("moving a visit: the day", async () => {
    await startAfter(moving(false), () => { field("input[type=date]").value = NEXT_WEEK; });
    expect(sent.rescheduleSlots.at(-1)).toEqual({ token: "t", date: NEXT_WEEK });
    await press("10:00 am");
    await press("Confirm new time");
    expect(sent.reschedule).toHaveLength(1);
  });

  it("signing in to the portal: the email", async () => {
    await startAfter(createElement(PortalLoginForm, { studioSlug: "studio" }), () => { field("input[type=email]").value = "early@example.test"; });
    await send();
    expect(sent.login).toEqual([{ email: "early@example.test", studio_slug: "studio" }]);
  });

  it("answering a message in the portal", async () => {
    await startAfter(createElement(PortalReplyForm, { messageId: "m", studioName: "Studio", replyCount: 0 }), () => {
      field<HTMLTextAreaElement>("textarea").value = "Thank you";
    });
    await send();
    expect(sent.reply).toEqual([{ message_id: "m", body: "Thank you" }]);
  });

  it("the preferred name in the portal stays in the box after saving", async () => {
    const profile = {
      name: "Test Person", phone: null, email: null, date_of_birth: null, preferred_name: "Tess", pronouns: null,
      address: null, emergency_contact_name: null, emergency_contact_phone: null,
    };
    await startAfter(createElement(PortalProfileForm, { profile, revision: "1" }), () => { field("input[name=preferred_name]").value = "Tessa"; });
    await send();
    expect(sent.profile).toEqual([["1", expect.objectContaining({ preferred_name: "Tessa" })]]);
    expect(field("input[name=preferred_name]").value).toBe("Tessa");
  });

  it("an invitation: the phone number and the note", async () => {
    const initial: ComponentProps<typeof InvitationContainer>["initial"] = {
      kind: "offer", phoneRequired: true, windowDescription: "Mondays",
      presentation: { studioName: "Studio", serviceName: "Consultation", serviceDurationMinutes: 30, studioTimezone: "America/Toronto" },
      days: [{ date: DAY, dateLabel: "Monday", slots: [slots[0]] }],
    };
    await startAfter(createElement(InvitationContainer, { token: "t", initial, timesFeedback: true }), () => {
      field("#invitation-phone").value = "4165550100";
      field<HTMLTextAreaElement>("#times-dont-work-note").value = "Evenings";
    });
    await press("10:00 am");
    expect([...page().querySelectorAll("button")].find((b) => b.textContent === "Book this time")?.disabled).toBe(false);
    await press("These times don’t work");
    expect(sent.inviteNote).toEqual([["t", "Evenings"]]);
  });

  const longerTexts: [string, (onChange: (v: unknown) => void) => ReactElement][] = [
    ["a longer intake answer", (onChange) => answering("long_text", "Saved text", onChange)],
    ["the notes under an intake answer", (onChange) => answering("yes_no", "yes", onChange, "Saved text")],
    ["the address in the portal", () => profileWith("Saved text")],
  ];
  it.each(longerTexts)("%s that is already saved: a change is never dropped without a word", async (_name, drawPage) => {
    const change = vi.fn();
    let shown = "Saved text";
    await startAfter(drawPage(change), () => {
      if (takesNoTap(field("textarea"))) return;
      shown = "Saved text and more";
      field<HTMLTextAreaElement>("textarea").value = shown;
    });
    expect(field<HTMLTextAreaElement>("textarea").value).toBe(shown);
    expect(takesNoTap(field("textarea"))).toBe(false);
    await act(async () => { type(field("textarea"), "A new text"); });
    if (!page().querySelector("form")) return expect(change.mock.calls).toEqual([["A new text"]]);
    await send();
    expect(sent.profile).toEqual([["1", expect.objectContaining({ address: "A new text" })]]);
  });

  it("an empty address and an empty longer answer take a text before the page works", async () => {
    await startAfter(profileWith(null), () => { field<HTMLTextAreaElement>("textarea").value = "1 Test Street"; });
    await send();
    expect(sent.profile).toEqual([["1", expect.objectContaining({ address: "1 Test Street" })]]);
    await leavePage();
    const change = vi.fn();
    await startAfter(answering("long_text", undefined, change), () => { field<HTMLTextAreaElement>("textarea").value = "Asthma"; });
    expect(change.mock.calls).toEqual([["Asthma"]]);
  });

  it("a longer answer stays in the same box from the first letter on", async () => {
    function Answer() {
      const [value, setValue] = useState<unknown>(undefined);
      return answering("long_text", value, setValue);
    }
    await startAfter(createElement(Answer));
    const box = field<HTMLTextAreaElement>("textarea");
    await act(async () => { type(box, "a"); });
    expect(field("textarea")).toBe(box);
    expect(box.value).toBe("a");
  });

  it("a saved intake answer the box cannot draw as it was stays as it was", async () => {
    const change = vi.fn();
    const saved = [["date", "about 1990"], ["long_text", "1 Test Street\r\nToronto"], ["short_text", "Test\nPerson"], ["checkbox", true]] as const;
    await startAfter(createElement("div", null, saved.map(([type, value]) => createElement(IntakeQuestionField, {
      key: type, q: { key: type, type, label: type }, value, notesValue: undefined, onChange: change, onNotesChange: change,
    }))));
    expect(page().querySelectorAll("input, textarea")).toHaveLength(4);
    expect(change).not.toHaveBeenCalled();
  });
});

describe("a consent, a health tick or a reminder choice counts only when the running page saw it", () => {
  const intakeTick = vi.fn();
  const pages: [string, () => ReactElement, number][] = [
    ["cancelling", () => cancelling(true), 2],
    ["moving a visit", () => moving(true), 1],
    ["an intake tick", () => createElement(IntakeQuestionField, {
      q: { key: "ack", type: "checkbox", label: "Accurate" }, value: undefined, notesValue: undefined, onChange: intakeTick, onNotesChange: intakeTick,
    }), 1],
    ["reminders", reminderPage, 5],
  ];

  it.each(pages)("%s: takes no tap before the page works, and drops what the browser put back", async (_name, drawPage, count) => {
    let drawn: boolean[] = [];
    await startAfter(drawPage(), () => {
      expect(strictBoxes()).toHaveLength(count);
      expect(strictBoxes().every(takesNoTap)).toBe(true);
      expect(strictBoxes().every((box) => box.autocomplete === "off")).toBe(true);
      drawn = strictBoxes().map((box) => box.checked);
      strictBoxes().forEach((box) => { box.checked = !box.checked; });
    });
    expect(strictBoxes().some(takesNoTap)).toBe(false);
    expect(strictBoxes().map((box) => box.checked)).toEqual(drawn);
    expect(intakeTick).not.toHaveBeenCalled();
    expect(sent.reminder).toBeUndefined();
  });

  it("cancelling: ticks on the running page are sent, and one the browser put back is not", async () => {
    await startAfter(cancelling(true), () => strictBoxes().forEach((box) => { box.checked = true; }));
    await act(async () => { strictBoxes()[1].click(); });
    await send();
    expect(sent.cancel).toEqual([{ token: "t", acknowledged_policy: "true", presented_policy_hash: "policy" }]);
  });
});

it("the line in the root layout that holds early sends changes nothing once the page works", async () => {
  new Function(HOLD_EARLY_SENDS).call(window);
  const saved = vi.fn();
  const ran = vi.fn();
  await startAfter(createElement("div", null,
    createElement("form", { onSubmit: (event: FormEvent) => { event.preventDefault(); saved(); } }, createElement("button", null, "Save")),
    createElement("form", { action: () => { ran("form"); } }, createElement("button", null, "Do")),
    createElement("form", null, createElement("button", { formAction: () => { ran("button"); } }, "Other")),
  ));
  await press("Save");
  await press("Do");
  await press("Other");
  expect(saved).toHaveBeenCalledTimes(1);
  expect(ran.mock.calls).toEqual([["form"], ["button"]]);
});

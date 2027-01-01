// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { INTAKE_STEPS, NONE_VALUE, type Question } from "@/lib/intake/questions";
import { APPOINTMENT_SMS_CONSENT_VERSION_FIELD, appointmentSmsConsentText, smsConsentShown } from "@/lib/sms/appointment-sms-copy";
import { FinishSign } from "@/app/book/[slug]/visit/finish/FinishSign";
import { clientAppointmentText } from "@/lib/sms/client-sms-availability";

const calls = vi.hoisted(() => ({ push: vi.fn(), release: vi.fn(), finish: vi.fn(), save: vi.fn(), submitIntake: vi.fn() }));
vi.mock("@/app/book/[slug]/visit/finish/actions", () => ({ finishBookingAction: calls.finish }));
vi.mock("@/app/intake/[token]/actions", () => ({ saveIntakeStepAction: calls.save, submitIntakeAction: calls.submitIntake }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: calls.push }) }));
vi.mock("@/app/portal/rebook-actions", () => ({ releasePortalHoldAction: calls.release }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function fixtureAnswer(question: Question) {
  switch (question.type) {
    case "checkbox": return true;
    case "yes_no": return "no";
    case "date": return "1990-01-01";
    case "single_select": return question.options?.[0]?.value;
    case "multi_select": return [question.options?.find((option) => option.value === NONE_VALUE)?.value ?? question.options?.[0]?.value];
    default: return question.key === "email" ? "synthetic@example.test" : "Synthetic answer";
  }
}

function harness() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const findButton = (text: string) => {
    const button = [...host.querySelectorAll("button")].filter((candidate) => candidate.textContent?.trim() === text).at(-1);
    if (!button) throw new Error(`Missing button: ${text}`);
    return button;
  };
  const hasButton = (text: string) => [...host.querySelectorAll("button")].some((candidate) => candidate.textContent?.trim() === text && !candidate.closest("[hidden]"));
  const click = async (target: HTMLButtonElement | HTMLInputElement) => { await act(async () => target.click()); };
  const edit = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    await act(async () => {
      const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const frame = () => act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))); });
  return { host, root, findButton, hasButton, click, edit, frame };
}

const completeResponses = () => Object.fromEntries(INTAKE_STEPS.flatMap((step) => step.questions).filter((q) => q.required).map((question) => [question.key, fixtureAnswer(question)]));
const intakeAt = (initialStep: number, initialResponses: Record<string, unknown>) => ({
  ok: true as const, token: "synthetic-intake", studioName: "Test studio", textingName: "Test studio", initialStep,
  initialResponses, initialRevision: "original", questionnaireSnapshot: null, alreadySubmitted: false, consentForms: [],
});

it("shows Review & sign only after the intake, as its own step, and lets the client go back and edit", async () => {
  calls.save.mockImplementation(async ({ step }: { step: number }) => ({ ok: true, revision: `new-${step}` }));
  calls.finish.mockReset().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const { host, root, findButton, hasButton, click, edit } = harness();
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: intakeAt(INTAKE_STEPS.length, completeResponses()),
      consents: [], policy: null, clientName: "Test client", reminders: null, dueLine: "Nothing is charged today.",
    })));
    expect(host.textContent).not.toContain("Review & sign");
    expect(hasButton("Confirm booking")).toBe(false);
    expect(hasButton("Done with intake")).toBe(false);

    await click(findButton("Continue to review"));
    expect(host.textContent).toContain("Review & sign");
    expect(host.querySelector("#finish-intake")?.hasAttribute("hidden")).toBe(true);
    expect(host.querySelector('input[name="accuracy"]')).toBeNull();
    expect(host.querySelector('input[autocomplete="name"]')).toBeNull();

    await click(findButton("Edit intake answers"));
    expect(host.textContent).not.toContain("Review & sign");
    for (let step = INTAKE_STEPS.length; step > 1; step -= 1) await click(findButton("Back"));
    expect((host.querySelector<HTMLInputElement>("#legal_name"))?.value).toBe("Synthetic answer");
    await edit(host.querySelector<HTMLInputElement>("#legal_name")!, "Updated test client");
    for (let step = 1; step < INTAKE_STEPS.length; step += 1) await click(findButton("Continue"));
    await click(findButton("Continue to review"));
    const note = "Please treat my chin and upper lip.";
    await edit(host.querySelector<HTMLTextAreaElement>('textarea[aria-describedby="booking-finish-note-help"]')!, note);
    await click(findButton("Confirm booking"));

    expect(calls.submitIntake).not.toHaveBeenCalled();
    expect(calls.finish).toHaveBeenCalledOnce();
    const sent = calls.finish.mock.calls[0][0] as FormData;
    expect(sent.get("notes")).toBe(note);
    expect(sent.get("accuracy_confirmed")).toBe("true");
    expect(sent.get("intake_revision")).toBe(`new-${INTAKE_STEPS.length}`);
    expect(JSON.parse(String(sent.get("intake_responses"))).legal_name).toBe("Updated test client");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("sends the client to the first unanswered intake question on an earlier step, keeping every other answer", async () => {
  calls.finish.mockReset();
  const { host, root, findButton, click, frame } = harness();
  const responses = completeResponses();
  delete responses.date_of_birth;
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: intakeAt(INTAKE_STEPS.length, responses),
      consents: [], policy: null, clientName: "Test client", reminders: null, dueLine: "Nothing is charged today.",
    })));
    await click(findButton("Continue to review"));
    expect(host.textContent).not.toContain("Review & sign");
    expect(host.querySelector("#date_of_birth_error")).not.toBeNull();
    await frame();
    expect(document.activeElement?.id).toBe("date_of_birth");
    expect(host.querySelector<HTMLInputElement>("#legal_name")?.value).toBe("Synthetic answer");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("does not ask again for contact details already given on the booking page", async () => {
  const { host, root } = harness();
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: intakeAt(1, { legal_name: "Booked Name", email: "booked@example.test", phone: "416 555 0100" }),
      consents: [], policy: null, clientName: "Test client", reminders: null, dueLine: "Nothing is charged today.",
      hiddenIntakeKeys: ["email", "phone", "referral_source"],
    })));
    expect(host.querySelector("#legal_name")).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>("#legal_name")?.value).toBe("Booked Name");
    expect(host.querySelector("#email")).toBeNull();
    expect(host.querySelector("#phone")).toBeNull();
    expect(host.querySelector("#referral_source")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("asks how they heard about the studio once and keeps that answer on the intake too", async () => {
  calls.finish.mockReset().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const { host, root, findButton, click } = harness();
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: intakeAt(INTAKE_STEPS.length, completeResponses()),
      consents: [], policy: null, clientName: "Test client", reminders: null, dueLine: "$0 due today",
      firstBooking: { smsText: appointmentSmsConsentText("Test studio"), smsFingerprint: null }, hiddenIntakeKeys: ["referral_source"],
    })));
    expect(host.querySelectorAll('select[name="referral_source"], #referral_source')).toHaveLength(0);
    await click(findButton("Continue to review"));
    const referral = host.querySelectorAll<HTMLSelectElement>('select[name="referral_source"]');
    expect(referral).toHaveLength(1);
    await act(async () => {
      referral[0]!.value = "instagram";
      referral[0]!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click(findButton("Confirm booking"));
    const sent = calls.finish.mock.calls[0][0] as FormData;
    expect(sent.get("referral_source")).toBe("instagram");
    expect(JSON.parse(String(sent.get("intake_responses"))).referral_source).toBe("Instagram");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("points at the first unchecked form or missing signature with an inline error instead of a generic message", async () => {
  calls.finish.mockReset().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const { host, root, findButton, click, edit, frame } = harness();
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: null, clientName: "Test client", reminders: null, dueLine: "$0 due today",
      consents: [{ id: "t1", title: "Treatment consent", body: "Synthetic text.", templateHash: "h1" }], policy: "Synthetic policy.",
    })));
    await click(host.querySelector<HTMLInputElement>('input[name="accuracy"]')!);
    await click(findButton("Sign & confirm booking"));
    expect(calls.finish).not.toHaveBeenCalled();
    expect(host.querySelector("#finish-agree-t1-error")?.textContent).toBe("Check the box to agree to “Treatment consent”.");
    expect(host.querySelector("#finish-policy-error")).not.toBeNull();
    expect(host.querySelector("#finish-signature-error")).not.toBeNull();
    await frame();
    expect(document.activeElement?.id).toBe("finish-agree-t1");

    await click(host.querySelector<HTMLInputElement>("#finish-agree-t1")!);
    await click(host.querySelector<HTMLInputElement>("#finish-policy")!);
    await edit(host.querySelector<HTMLInputElement>("#finish-signature")!, "Test client");
    await click(findButton("Sign & confirm booking"));
    expect(calls.finish).toHaveBeenCalledOnce();
    const sent = calls.finish.mock.calls[0][0] as FormData;
    expect(sent.getAll("template")).toEqual(["t1:h1"]);
    expect(sent.get("signature_name")).toBe("Test client");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([
  { firstBooking: null, sms: false },
  { firstBooking: { smsText: appointmentSmsConsentText("Test studio"), smsFingerprint: "synthetic-fingerprint" }, sms: false },
  { firstBooking: { smsText: appointmentSmsConsentText("Test studio"), smsFingerprint: "synthetic-fingerprint" }, sms: true },
])("collects optional choices only for verified first visits ($firstBooking / $sms)", async ({ firstBooking, sms }) => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  calls.finish.mockClear().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: null, consents: [], policy: null, clientName: "Test client",
      reminders: firstBooking ? null : "Saved reminder choices", dueLine: "$0 due today", firstBooking,
    })));
    const textConsent = host.querySelector<HTMLInputElement>('input[name="sms_consent_checkbox"]');
    const referral = host.querySelector<HTMLSelectElement>('select[name="referral_source"]');
    expect(textConsent?.checked).toBe(firstBooking ? false : undefined);
    expect(host.textContent?.includes("Saved reminder choices")).toBe(!firstBooking);
    expect(Boolean(referral)).toBe(Boolean(firstBooking));
    const preferences = host.querySelector('[data-testid="communication-preferences"]');
    if (textConsent) expect(preferences?.contains(textConsent)).toBe(true);
    expect(preferences?.textContent?.includes("Saved reminder choices") ?? false).toBe(!firstBooking);
    expect(referral ? preferences?.contains(referral) : false).toBe(false);
    if (sms) {
      await act(async () => textConsent!.click());
      await act(async () => {
        referral!.value = "instagram";
        referral!.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    await act(async () => {
      host.querySelector<HTMLInputElement>('input[name="accuracy"]')!.click();
    });
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Confirm booking")!.click());
    expect(calls.finish).toHaveBeenCalledOnce();
    const payload = calls.finish.mock.calls[0][0] as FormData;
    expect(payload.get("sms_phone_fingerprint")).toBe(sms ? "synthetic-fingerprint" : null);
    expect(payload.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD)).toBe(sms ? smsConsentShown(firstBooking!.smsText) : null);
    expect(payload.get("marketing_analytics_consent")).toBe(firstBooking ? "false" : null);
    expect(payload.get("referral_source")).toBe(sms ? "instagram" : null);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("first-visit review never carries a checked text choice to a new purpose or phone", async () => {
  const { host, root, findButton, click } = harness();
  calls.finish.mockReset().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const render = (reminder: boolean, smsFingerprint: string | null) => act(async () => {
    const smsText = clientAppointmentText(appointmentSmsConsentText("Test studio"), {
      confirmations: !reminder, reminder_24h: reminder, reminder_2h: false,
    }, "Test studio")!;
    root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: null, consents: [], policy: null, clientName: "Test client",
      reminders: null, dueLine: "$0 due today", firstBooking: { smsText, smsFingerprint },
    }));
  });
  const box = () => host.querySelector<HTMLInputElement>('input[name="sms_consent_checkbox"]')!;
  try {
    await render(false, "first");
    expect(box().checked).toBe(false);
    expect(host.textContent).toContain("only booking confirmations by text.");
    expect(host.textContent).toContain("I agree to receive only booking confirmations by text from Test studio through Hone.");
    expect(host.textContent).not.toContain("requested waitlist notifications");
    await click(box());
    await click(host.querySelector<HTMLInputElement>('input[name="accuracy"]')!);
    await render(true, "first");
    expect(host.textContent).toContain("only 24-hour reminders by text.");
    expect(box().checked).toBe(false);
    await click(box());
    await render(true, "second");
    expect(box().checked).toBe(false);
    await render(true, null);
    expect(box()).toBeNull();
    await click(findButton("Confirm booking"));
    expect(calls.finish).toHaveBeenCalledOnce();
    const payload = calls.finish.mock.calls[0][0] as FormData;
    expect(payload.get("sms_phone_fingerprint")).toBeNull();
    expect(payload.get(APPOINTMENT_SMS_CONSENT_VERSION_FIELD)).toBeNull();
    expect(payload.get("marketing_analytics_consent")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("replaces the reserved-time banner with the confirmed visit once booked", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  calls.finish.mockReset().mockResolvedValue({
    ok: true, serviceName: "Synthetic consult", manageUrl: "/manage/synthetic", confirmationEmail: null,
    confirmationEmailStatus: null, confirmationEmailQueued: false,
  });
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold",
      hold: { slug: "synthetic", title: "Synthetic consult", when: "Tue, Dec 15 · 4:00 p.m. · New York", expiresAt: new Date(Date.now() + 600_000).toISOString() },
      intake: null, consents: [], policy: null, clientName: "Test client", reminders: null, dueLine: "$0 due today", scopedFirstVisit: true,
    })));
    expect(host.querySelector('[data-testid="booking-hold"]')?.textContent).toContain("Time reserved");
    await act(async () => host.querySelector<HTMLInputElement>('input[name="accuracy"]')!.click());
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Confirm appointment")!.click());
    expect(host.textContent).toContain("You're booked.");
    expect(host.querySelector('[data-testid="booking-hold"]')).toBeNull();
    expect(host.textContent).not.toContain("Time reserved");
    expect(host.textContent).not.toContain("Change time");
    expect(host.querySelector('[data-testid="booking-confirmed-visit"]')?.textContent).toContain("Tue, Dec 15 · 4:00 p.m. · New York");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("asks for no second typed name when every form was signed at the start", async () => {
  calls.finish.mockReset().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const { host, root, findButton, click, frame } = harness();
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: null, consents: [], policy: null, clientName: "Test client", reminders: null,
      dueLine: "$0 due today", scopedFirstVisit: true,
    })));
    expect(host.querySelector('input[autocomplete="name"]')).toBeNull();
    expect(host.textContent).not.toContain("Type your name");
    await click(findButton("Confirm appointment"));
    expect(calls.finish).not.toHaveBeenCalled();
    await frame();
    expect(document.activeElement).toBe(host.querySelector('input[name="accuracy"]'));
    await click(host.querySelector<HTMLInputElement>('input[name="accuracy"]')!);
    await click(findButton("Confirm appointment"));
    expect(calls.finish).toHaveBeenCalledOnce();
    const sent = calls.finish.mock.calls[0][0] as FormData;
    expect(sent.get("accuracy_confirmed")).toBe("true");
    expect(sent.getAll("template")).toEqual([]);
    expect(sent.get("signature_name")).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("explains why it asks for a signature when a form is still owed at the review", async () => {
  const { host, root } = harness();
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: null, clientName: "Test client", reminders: null, dueLine: "$0 due today", scopedFirstVisit: true,
      consents: [{ id: "t1", title: "Treatment consent", body: "Synthetic text.", templateHash: "h1" }], policy: null,
    })));
    expect(host.querySelector("#finish-signature")).not.toBeNull();
    expect(host.querySelector("#finish-signature-hint")?.textContent).toMatch(/after your intake/i);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("requires fresh agreement when the policy changes during a scoped visit", async () => {
  calls.finish.mockReset().mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const { host, root, findButton, click, frame } = harness();
  const renderTerms = async (policy: string, displayedPolicyHash: string) => {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold", intake: null, consents: [], policy, policyHash: "a".repeat(64),
      displayedPolicyHash, clientName: "Test client", reminders: null, dueLine: "$0 due today", scopedFirstVisit: true,
    })));
  };
  try {
    await renderTerms("Updated terms", "b".repeat(64));
    await click(host.querySelector<HTMLInputElement>('input[name="accuracy"]')!);
    await click(findButton("Confirm appointment"));
    await frame();
    expect(calls.finish).not.toHaveBeenCalled();
    expect(host.querySelector("#finish-policy-error")).not.toBeNull();
    await click(host.querySelector<HTMLInputElement>("#finish-policy")!);
    await renderTerms("Revised again", "c".repeat(64));
    await click(findButton("Confirm appointment"));
    await frame();
    expect(calls.finish).not.toHaveBeenCalled();
    await click(host.querySelector<HTMLInputElement>("#finish-policy")!);
    await click(findButton("Confirm appointment"));
    expect(calls.finish).toHaveBeenCalledOnce();
    expect(calls.finish.mock.calls[0][0].get("policy_hash")).toBe("c".repeat(64));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("lets the client choose whether to leave after a released hold loses its response and the retry is refused", async () => {
  const { host, root, click, findButton, edit } = harness();
  calls.push.mockClear();
  calls.finish.mockClear();
  let released = false;
  calls.release.mockReset().mockImplementation(async (request: FormData) => {
    expect(request.get("holdId")).toBe("test");
    if (released) return { ok: false };
    released = true;
    throw new TypeError("network error");
  });
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "test", intake: null, consents: [], policy: null, clientName: "Test client",
      reminders: null, dueLine: "$0 due today",
      hold: { slug: "studio", title: "Visit", when: "Tuesday", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    })));
    const note = host.querySelector("textarea")!;
    await edit(note, "Keep this note");
    await click(findButton("Change time"));
    expect(released).toBe(true);
    expect(host.querySelector('[data-testid="booking-hold"]')?.textContent).not.toMatch(/Time reserved|holding this time/);
    await click(findButton("Change time"));
    expect(calls.release).toHaveBeenCalledTimes(2);
    expect(calls.push).not.toHaveBeenCalled();
    expect(note.value).toBe("Keep this note");
    expect(host.querySelector('[data-testid="booking-hold"]')?.textContent).toMatch(/unconfirmed/i);
    await click(findButton("Return to available times"));
    expect(host.textContent).toMatch(/lose.*unsaved/i);
    await click(findButton("Stay on this page"));
    expect(calls.push).not.toHaveBeenCalled();
    expect(host.querySelector("textarea")!.value).toBe("Keep this note");
    await click(findButton("Return to available times"));
    await act(async () => {
      const leave = findButton("Discard unsaved answers and leave");
      leave.click();
      leave.click();
    });
    expect(calls.push).toHaveBeenCalledOnce();
    expect(calls.push).toHaveBeenCalledWith("/book/studio/visit");
    expect(calls.finish).not.toHaveBeenCalled();
    expect(calls.release).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps the review and notes on a refused hold release, then permits a confirmed retry", async () => {
  const { host, root, click, findButton } = harness();
  calls.push.mockClear();
  calls.release.mockReset().mockResolvedValueOnce({ ok: false, error: "Synthetic refusal." }).mockResolvedValue({ ok: true });
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "test", intake: null, consents: [], policy: null, clientName: "Test client",
      reminders: null, dueLine: "$0 due today",
      hold: { slug: "studio", title: "Visit", when: "Tuesday", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    })));
    const note = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Keep this note");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(findButton("Change time"));
    expect(calls.push).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="booking-hold"] [role=alert]')?.textContent).toBeTruthy();
    expect(host.querySelector("textarea")!.value).toBe("Keep this note");
    await click(findButton("Change time"));
    expect(calls.release).toHaveBeenCalledTimes(2);
    expect(calls.push).toHaveBeenCalledOnce();
    expect(calls.push).toHaveBeenCalledWith("/book/studio/visit");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("requires fresh agreement to changed forms after a lost response and keeps other answers", async () => {
  const { host, root, click, findButton, edit } = harness();
  const render = (hash: string) => act(async () => root.render(createElement(FinishSign, {
    holdId: "test", intake: null, policy: null, clientName: "Test client", reminders: null, dueLine: "$0 due today",
    consents: [
      { id: "t1", title: "Consent", body: "Version " + hash, templateHash: hash },
      { id: "t2", title: "Other", body: "Unchanged", templateHash: "unchanged" },
    ],
  })));
  const agree = (id: string) => host.querySelector<HTMLInputElement>("#finish-agree-" + id)!;
  const accuracy = () => host.querySelector<HTMLInputElement>('input[name="accuracy"]')!;
  calls.finish.mockReset().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ ok: false, error: "Not available" });
  try {
    await render("h1");
    await click(accuracy());
    await click(agree("t1"));
    await click(agree("t2"));
    await edit(host.querySelector<HTMLInputElement>("#finish-signature")!, "Test client");
    await click(findButton("Sign & confirm booking"));
    expect(calls.finish).toHaveBeenCalledOnce();
    await render("h2");
    expect(agree("t1").checked).toBe(false);
    expect(agree("t2").checked).toBe(true);
    expect(accuracy().checked).toBe(true);
    await click(findButton("Sign & confirm booking"));
    expect(calls.finish).toHaveBeenCalledOnce();
    await click(agree("t1"));
    await edit(host.querySelector<HTMLInputElement>("#finish-signature")!, "Test client");
    await click(findButton("Sign & confirm booking"));
    expect(calls.finish).toHaveBeenCalledTimes(2);
    expect((calls.finish.mock.calls[1][0] as FormData).getAll("template")).toEqual(["t1:h2", "t2:unchanged"]);
    const refusal = host.querySelector('[role="alert"]')!.textContent;
    expect(refusal).toContain("Not available");
    expect(refusal).toMatch(/earlier attempt may have gone through.*before choosing another time/i);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["Confirm booking", "Change time"])("stays on review when %s loses the server reply", async (label) => {
  const { host, root, click, findButton } = harness();
  calls.push.mockClear();
  calls.release.mockReset().mockResolvedValue({ ok: true });
  calls.finish.mockReset().mockResolvedValue({ ok: false, error: "Not available" });
  const action = label === "Confirm booking" ? calls.finish : calls.release;
  const request = Promise.withResolvers<never>();
  action.mockReset().mockReturnValueOnce(request.promise);
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "test", intake: null, consents: [], policy: null, clientName: "Test client",
      reminders: null, dueLine: "$0 due today",
      hold: { slug: "studio", title: "Visit", when: "Tuesday", expiresAt: new Date(Date.now() + 600_000).toISOString() },
    })));
    const accuracy = host.querySelector<HTMLInputElement>('input[name="accuracy"]')!;
    await click(accuracy);
    await act(async () => {
      findButton(label).click();
      findButton(label === "Confirm booking" ? "Change time" : "Confirm booking").click();
    });
    expect(action).toHaveBeenCalledOnce();
    const competingButton = findButton(label === "Confirm booking" ? "Change time" : "Confirm booking");
    await click(competingButton);
    const locked = accuracy.matches(":disabled");
    await act(async () => request.reject(new TypeError("Failed to fetch")));
    expect(locked).toBe(true);
    expect(label === "Confirm booking" ? calls.release : calls.finish).not.toHaveBeenCalled();
    expect(host.textContent).toMatch(/connection/i);
    expect(accuracy.checked).toBe(true);
    expect(calls.push).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

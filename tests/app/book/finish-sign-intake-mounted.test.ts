// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { INTAKE_STEPS, NONE_VALUE, type Question } from "@/lib/intake/questions";
import { FinishSign } from "@/app/book/[slug]/visit/finish/FinishSign";

const calls = vi.hoisted(() => ({ finish: vi.fn(), save: vi.fn(), submitIntake: vi.fn() }));
vi.mock("@/app/book/[slug]/visit/finish/actions", () => ({ finishBookingAction: calls.finish }));
vi.mock("@/app/intake/[token]/actions", () => ({ saveIntakeStepAction: calls.save, submitIntakeAction: calls.submitIntake }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/portal/rebook-actions", () => ({ releasePortalHoldAction: vi.fn() }));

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

it("requires a completed intake again after Edit answers and signs only the updated revision", async () => {
  calls.save.mockImplementation(async ({ step }: { step: number }) => ({ ok: true, revision: `new-${step}` }));
  calls.finish.mockResolvedValue({ ok: false, error: "Synthetic booking reply" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const findButton = (text: string) => {
    const button = [...host.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === text);
    if (!button) throw new Error(`Missing button: ${text}`);
    return button;
  };
  const click = async (target: HTMLButtonElement | HTMLInputElement) => { await act(async () => target.click()); };
  const edit = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    await act(async () => {
      const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const responses = Object.fromEntries(INTAKE_STEPS.flatMap((step) => step.questions).filter((q) => q.required).map((question) => [question.key, fixtureAnswer(question)]));
  try {
    await act(async () => root.render(createElement(FinishSign, {
      holdId: "synthetic-hold",
      intake: { ok: true, token: "synthetic-intake", studioName: "Test studio", initialStep: INTAKE_STEPS.length,
        initialResponses: responses, initialRevision: "original", questionnaireSnapshot: null, alreadySubmitted: false, consentForms: [] },
      consents: [], policy: null, clientName: "Test client", reminders: null, dueLine: "Nothing is charged today.",
    })));
    const sign = () => findButton("Sign & confirm booking");
    expect(sign().disabled).toBe(true);
    await click(findButton("Done with intake"));
    expect(sign().disabled).toBe(false);
    await click(host.querySelector<HTMLInputElement>('input[name="accuracy"]')!);
    await edit(host.querySelector<HTMLInputElement>('input[autocomplete="name"]')!, "Test client");

    await click(findButton("Edit answers"));
    expect(sign().disabled).toBe(true);
    await click(sign());
    expect(calls.finish).not.toHaveBeenCalled();
    await edit(host.querySelector<HTMLInputElement>("#legal_name")!, "Updated test client");
    for (let step = 1; step < INTAKE_STEPS.length; step += 1) await click(findButton("Continue"));
    await click(findButton("Done with intake"));
    const note = "Please treat my chin and upper lip.";
    await edit(host.querySelector<HTMLTextAreaElement>('textarea[aria-describedby="booking-finish-note-help"]')!, note);
    await click(host.querySelector<HTMLInputElement>('input[name="accuracy"]')!);
    await click(sign());

    expect(calls.submitIntake).not.toHaveBeenCalled();
    expect(calls.finish).toHaveBeenCalledOnce();
    const sent = calls.finish.mock.calls[0][0] as FormData;
    expect(sent.get("notes")).toBe(note);
    expect(sent.get("intake_revision")).toBe(`new-${INTAKE_STEPS.length}`);
    expect(JSON.parse(String(sent.get("intake_responses"))).legal_name).toBe("Updated test client");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([
  { firstBooking: null, sms: false },
  { firstBooking: { studioName: "Test studio", smsFingerprint: "synthetic-fingerprint" }, sms: false },
  { firstBooking: { studioName: "Test studio", smsFingerprint: "synthetic-fingerprint" }, sms: true },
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
    if (sms) {
      await act(async () => textConsent!.click());
      await act(async () => {
        referral!.value = "instagram";
        referral!.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    await act(async () => {
      host.querySelector<HTMLInputElement>('input[name="accuracy"]')!.click();
      const signature = host.querySelector('input[autocomplete="name"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(signature, "Test client");
      signature.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Sign & confirm booking")!.click());
    expect(calls.finish).toHaveBeenCalledOnce();
    const payload = calls.finish.mock.calls[0][0] as FormData;
    expect(payload.get("sms_phone_fingerprint")).toBe(sms ? "synthetic-fingerprint" : null);
    expect(payload.get("marketing_analytics_consent")).toBe(firstBooking ? "false" : null);
    expect(payload.get("referral_source")).toBe(sms ? "instagram" : null);
  } finally {
    act(() => root.unmount());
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
    await act(async () => {
      host.querySelector<HTMLInputElement>('input[name="accuracy"]')!.click();
      const signature = host.querySelector('input[autocomplete="name"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(signature, "Test client");
      signature.dispatchEvent(new Event("input", { bubbles: true }));
    });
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

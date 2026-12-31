// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { INTAKE_CONSENT_RESPONSES } from "@/lib/intake/consent-forms";
import type { RenderedConsentForm } from "@/app/intake/[token]/IntakeConsentForms";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IntakeWizard } from "@/app/intake/[token]/IntakeWizard";
import { INTAKE_STEPS } from "@/lib/intake/questions";
import { INTAKE_CONFLICT } from "@/lib/intake/revision";
import { field, leavePage, page, press, startAfter } from "@/tests/helpers/slow-page";

const { save, submit, push } = vi.hoisted(() => ({ save: vi.fn(), submit: vi.fn(), push: vi.fn() }));
vi.mock("@/app/intake/[token]/actions", () => ({ saveIntakeStepAction: save, submitIntakeAction: submit }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

it.each(["treatment_consent", "photo_consent"] as const)("requires a new choice after a changed %s even when the template ID did not change", async (formType) => {
  const hiddenKeys = INTAKE_STEPS.flatMap((step) => step.questions.map((q) => q.key))
    .filter((key) => key !== "ack_accurate");
  const original: RenderedConsentForm = {
    templateId: "a", formType, title: "Test", description: null, body: "First version", version: 1,
    renderedTemplateHash: "hash1", portalCompletion: null,
  };
  const unchanged = { ...original, templateId: "b", formType: "treatment_consent" as const };
  let refresh!: (current: RenderedConsentForm) => void;
  function Wrapper() {
    const [current, setCurrent] = useState(original);
    refresh = setCurrent;
    return createElement(IntakeWizard, {
      token: "synthetic", studioName: "Studio", initialStep: INTAKE_STEPS.length, initialRevision: "4",
      initialResponses: { address: "Old address" }, hiddenKeys,
      questionnaireSnapshot: null, alreadySubmitted: false, consentForms: [current, unchanged],
    });
  }
  save.mockResolvedValue({ ok: true, revision: "5" });
  submit.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ ok: true, revision: "6" });
  await startAfter(createElement(Wrapper));
  await act(async () => field("input[type=checkbox]").click());
  await press("Continue");
  const photo = formType === "photo_consent";
  const first = () => field(photo ? '[data-testid="intake-consent-photo-denied"][data-template-id="a"]' : 'input[data-template-id="a"]');
  const second = () => field('input[data-template-id="b"]');
  await act(async () => first().click());
  await act(async () => second().click());
  await press("Submit intake");
  expect(submit).toHaveBeenCalledTimes(1);
  await act(async () => refresh({ ...original }));
  expect(first().checked).toBe(true);
  await act(async () => refresh({ ...original, body: "Revised version", version: 2, renderedTemplateHash: "hash2" }));
  expect(first().checked).toBe(false);
  expect(second().checked).toBe(true);
  await press("Submit intake");
  expect(submit).toHaveBeenCalledTimes(1);
  await act(async () => first().click());
  await press("Submit intake");
  expect(submit).toHaveBeenCalledTimes(2);
  const sent = submit.mock.calls[1]![0];
  expect(sent.responses.ack_accurate).toBe(true);
  expect(sent.responses[INTAKE_CONSENT_RESPONSES.id].forms).toEqual([
    expect.objectContaining({ template_id: "a", rendered_template_hash: "hash2", response: photo ? "denied" : "accepted" }),
    expect.objectContaining({ template_id: "b", rendered_template_hash: "hash1", response: "accepted" }),
  ]);
  expect(push).toHaveBeenCalledWith("/intake/thank-you");
});

async function answer(initialStep: number) {
  const hiddenKeys = INTAKE_STEPS.flatMap((step) => step.questions.map((q) => q.key))
    .filter((key) => !["address", "outcome_hoped", "ack_accurate"].includes(key));
  await startAfter(createElement(IntakeWizard, {
    token: "synthetic", studioName: "Studio", initialStep, initialRevision: "4",
    initialResponses: { address: "Old address" }, hiddenKeys,
    questionnaireSnapshot: null, alreadySubmitted: false, consentForms: [],
  }));
  if (initialStep === INTAKE_STEPS.length) {
    await act(async () => field("input[type=checkbox]").click());
  } else {
    await act(async () => {
      const box = field<HTMLTextAreaElement>("textarea");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "Unsaved answer");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
}

it.each([
  { step: 1, button: "Continue", key: "address", target: 2 },
  { step: 2, button: "Back", key: "outcome_hoped", target: 1 },
])("keeps the edited answer available after a lost $button save and retries with the same revision", async ({ step, button, key, target }) => {
  save.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ ok: true, revision: "5" });
  await answer(step);
  await press(button);
  expect(field('[role="alert"]').textContent).toMatch(/connection/i);
  expect(field<HTMLTextAreaElement>("textarea").value).toBe("Unsaved answer");
  await press(button);
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    expectedRevision: "4", step: target, responses: expect.objectContaining({ [key]: "Unsaved answer" }),
  }));
  expect(field("h2").textContent).toBe(INTAKE_STEPS[target - 1].title);
  expect(page().querySelector('[role="alert"]')).toBeNull();
});

it("keeps the answer visible if another tab saved before Back and blocks stale writes", async () => {
  save.mockResolvedValue({ ok: false, code: "conflict", error: INTAKE_CONFLICT });
  await answer(2);
  await press("Back");
  expect(page().textContent).toContain(INTAKE_CONFLICT);
  expect(field<HTMLTextAreaElement>("textarea").value).toBe("Unsaved answer");
  await press("Continue");
  await press("Back");
  expect(save).toHaveBeenCalledTimes(1);
});

it.each([new TypeError("Failed to fetch"), new TypeError("network error"), new Error("An unexpected response was received from the server.")])("keeps acknowledgments after an interrupted final submission and navigates only on success (%s)", async failure => {
  submit.mockRejectedValueOnce(failure).mockResolvedValueOnce({ ok: true, revision: "5" });
  await answer(INTAKE_STEPS.length);
  await press("Submit intake");
  expect(field('[role="alert"]').textContent).toMatch(/connection/i);
  expect(field("input[type=checkbox]").checked).toBe(true);
  expect(push).not.toHaveBeenCalled();
  await press("Submit intake");
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit).toHaveBeenLastCalledWith(expect.objectContaining({
    expectedRevision: "4", responses: expect.objectContaining({ ack_accurate: true }),
  }));
  expect(push).toHaveBeenCalledWith("/intake/thank-you");
});

it("submits once before the acknowledgment controls can become disabled", async () => {
  const request = Promise.withResolvers<{ ok: boolean; revision: string }>();
  submit.mockReturnValue(request.promise);
  await answer(INTAKE_STEPS.length);
  const send = [...page().querySelectorAll("button")].find(button => button.textContent === "Submit intake")!;
  await act(async () => {
    send.click();
    send.click();
  });
  await act(async () => request.resolve({ ok: true, revision: "5" }));
  expect(submit).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledOnce();
  expect(push).toHaveBeenCalledWith("/intake/thank-you");
});

it("prevents a second send or a change to the acknowledgment while submission is pending", async () => {
  const request = Promise.withResolvers<{ ok: boolean; error: string }>();
  submit.mockReturnValue(request.promise);
  await answer(INTAKE_STEPS.length);
  const send = [...page().querySelectorAll("button")].find((button) => button.textContent === "Submit intake")!;
  const acknowledgment = field("input[type=checkbox]");
  await act(async () => send.click());
  await act(async () => {
    send.click();
    acknowledgment.click();
  });
  const pendingAnswer = acknowledgment.checked;
  await act(async () => request.resolve({ ok: false, error: "Try again." }));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(pendingAnswer).toBe(true);
  await act(async () => acknowledgment.click());
  expect(acknowledgment.checked).toBe(false);
});

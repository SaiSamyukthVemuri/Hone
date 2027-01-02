// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { INTAKE_STEPS, NONE_VALUE, type Question } from "@/lib/intake/questions";
import { IntakeWizard } from "@/app/intake/[token]/IntakeWizard";

const calls = vi.hoisted(() => ({ save: vi.fn(), submit: vi.fn(), scrolled: [] as Element[] }));
vi.mock("@/app/intake/[token]/actions", () => ({ saveIntakeStepAction: calls.save, submitIntakeAction: calls.submit }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function answer(question: Question) {
  switch (question.type) {
    case "checkbox": return true;
    case "yes_no": return "no";
    case "date": return "1990-01-01";
    case "single_select": return question.options?.[0]?.value;
    case "multi_select": return [question.options?.find((o) => o.value === NONE_VALUE)?.value ?? question.options?.[0]?.value];
    default: return question.key === "email" ? "synthetic@example.test" : "Synthetic answer";
  }
}

const complete = () => Object.fromEntries(INTAKE_STEPS.flatMap((s) => s.questions).filter((q) => q.required && !q.conditional).map((q) => [q.key, answer(q)]));
const stepOf = (key: string) => INTAKE_STEPS.find((s) => s.questions.some((q) => q.key === key))!.id;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  calls.scrolled.length = 0;
  calls.save.mockReset().mockImplementation(async ({ step }: { step: number }) => ({ ok: true, revision: `r-${step}` }));
  Element.prototype.scrollIntoView = function (this: Element) { calls.scrolled.push(this); };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(initialStep: number, responses: Record<string, unknown>, onDeferredChange?: () => void) {
  await act(async () => root.render(createElement(IntakeWizard, {
    questionnaireSnapshot: null, token: "synthetic", studioName: "Test studio", initialStep,
    initialResponses: responses, initialRevision: "r0", alreadySubmitted: false, consentForms: [], onDeferredChange,
  })));
}

const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const press = async (text: string) => {
  await act(async () => button(text).click());
  await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => resolve(null))); });
};

function expectRevealed(key: string) {
  const question = host.querySelector(`#${key}`);
  expect(question, `#${key} is in the page`).not.toBeNull();
  expect(question!.getAttribute("aria-invalid")).toBe("true");
  expect(question!.contains(document.activeElement)).toBe(true);
  expect(calls.scrolled.at(-1)).toBe(question!.closest("[data-question]"));
}

const missingOneOfEachType = (["short_text", "long_text", "date", "yes_no", "single_select", "multi_select", "checkbox"] as const).map((type) => {
  const q = INTAKE_STEPS.flatMap((s) => s.questions).find((x) => x.type === type && x.required && !x.conditional)!;
  return { type, key: q.key };
});

it.each([...missingOneOfEachType, { type: "hair growth", key: "hair_growth_duration" }, { type: "scarring", key: "scarring_tendency" }])(
  "Continue on a page with an unanswered $type question highlights, scrolls to and focuses that exact question ($key)",
  async ({ key }) => {
    const responses = complete();
    delete responses[key];
    await render(stepOf(key), responses);
    await press(stepOf(key) === INTAKE_STEPS.length ? "Submit intake" : "Continue");
    expectRevealed(key);
  },
);

it("goes to each next missing answer in order and keeps every answer given", async () => {
  const responses = complete();
  delete responses.hair_growth_duration;
  delete responses.other_methods;
  await render(stepOf("hair_growth_duration"), responses);
  await press("Continue");
  expectRevealed("hair_growth_duration");
  await act(async () => button("Less than 6 months").click());
  await press("Continue");
  expectRevealed("other_methods");
  expect(host.querySelector("#hair_growth_duration")?.getAttribute("aria-invalid")).toBeNull();
  expect(button("Less than 6 months").getAttribute("aria-pressed")).toBe("true");
  expect(calls.save).not.toHaveBeenCalled();
});

it("Continue to review from the last page jumps back to the missing scarring question on an earlier page", async () => {
  const responses = complete();
  delete responses.scarring_tendency;
  const onDeferredChange = vi.fn();
  await render(INTAKE_STEPS.length, responses, onDeferredChange);
  await press("Continue to review");
  expect(onDeferredChange).not.toHaveBeenCalled();
  expectRevealed("scarring_tendency");
});

it("starts the next page at the top after a successful Continue", async () => {
  await render(1, complete());
  await press("Continue");
  expect(host.querySelector("h2")?.textContent).toBe(INTAKE_STEPS[1]!.title);
  const top = calls.scrolled.at(-1);
  expect(top?.matches("[data-intake-top]")).toBe(true);
  expect(document.activeElement).toBe(host.querySelector("[data-intake-top] h2"));
});

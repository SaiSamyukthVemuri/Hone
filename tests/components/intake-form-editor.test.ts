// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioQuestion } from "@/lib/intake/studio-questions";
import { ISSUED_QUESTIONNAIRE, questionnaireForRow } from "@/lib/intake/questionnaire";
import { editableForm } from "@/lib/intake/intake-form-edit";

const publish = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/settings/forms/intake-preview/actions", () => ({ publishIntakeForm: publish }));
import { IntakeFormEditor } from "@/app/(app)/settings/forms/intake-preview/IntakeFormEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = questionnaireForRow(ISSUED_QUESTIONNAIRE).steps;
const q = (n: number, label: string): StudioQuestion =>
  ({ key: `studio_00000000-0000-4000-8000-00000000000${n}`, label, type: "short_text", required: false });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  publish.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(customizable: boolean, current: unknown = null) {
  act(() => root.render(createElement(IntakeFormEditor, {
    base, baseVersion: ISSUED_QUESTIONNAIRE.catalogue_version, initial: editableForm(current, base), version: 3, customizable,
  })));
}
const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const byText = (text: string) => [...host.querySelectorAll("button")].find(b => b.textContent === text)!;
const submit = () => act(async () => host.querySelector("form")!.requestSubmit());

it("without the rollout, reorders only the owner's own questions and publishes them in the new order", async () => {
  publish.mockResolvedValue({ version: 4 });
  render(false, { schema_version: 2, base_version: ISSUED_QUESTIONNAIRE.catalogue_version, catalogue_version: "studio_x", studio_questions: [q(1, "First"), q(2, "Second")] });
  expect(host.querySelector('[data-testid="intake-question-address"]')).toBeNull();
  expect(host.querySelector('[data-testid="intake-section-medical"]')).toBeNull();
  expect(byText("Restore defaults")).toBeUndefined();
  expect(button("Move First up").disabled).toBe(true);

  act(() => button("Move Second up").click());
  await submit();
  const [form, version, action] = publish.mock.calls[0]!;
  expect(form.questions.treatment.filter((i: { key: string }) => i.key.startsWith("studio_")).map((i: StudioQuestion) => i.label)).toEqual(["Second", "First"]);
  expect([version, action]).toEqual([3, "publish"]);
  expect(host.textContent).toContain("Published for new intakes.");
});

it("with the rollout, hides an open question, shows locked reasons, and previews the draft", async () => {
  publish.mockResolvedValue({ version: 4 });
  render(true);
  expect(host.querySelector('[data-testid="intake-lock-has_allergies"]')?.textContent).toMatch(/Locked/);
  expect(host.querySelector('[data-testid="intake-question-has_allergies"] input')).toBeNull();

  const hide = host.querySelector<HTMLInputElement>('[data-testid="intake-question-address"] input[type=checkbox]')!;
  act(() => hide.click());
  act(() => byText("Preview").click());
  const preview = host.querySelector('[data-testid="intake-draft-preview"]')!;
  const addressLabel = base[0]!.questions.find(x => x.key === "address")!.label;
  expect(preview.textContent).not.toContain(addressLabel);

  act(() => button("Move Medical section up").click());
  await submit();
  const [form] = publish.mock.calls[0]!;
  expect(form.section_order).toEqual(["personal", "medical", "treatment", "skin", "acknowledgements"]);
  expect(form.questions.personal.find((i: { key: string }) => i.key === "address")).toEqual({ key: "address", hidden: true });
});

it("restores defaults only after confirmation, keeping the owner's questions", async () => {
  publish.mockResolvedValue({ version: 4 });
  render(true, { schema_version: 2, base_version: ISSUED_QUESTIONNAIRE.catalogue_version, catalogue_version: "studio_x", studio_questions: [q(1, "Mine")] });
  act(() => host.querySelector<HTMLInputElement>('[data-testid="intake-question-address"] input[type=checkbox]')!.click());
  act(() => byText("Restore defaults").click());
  expect(publish).not.toHaveBeenCalled();
  await act(async () => byText("Restore and publish").click());
  const [form, , action] = publish.mock.calls[0]!;
  expect(action).toBe("restore_defaults");
  expect(form.questions.personal.find((i: { key: string }) => i.key === "address")).toEqual({ key: "address" });
  expect(form.questions.treatment.at(-1)).toEqual(q(1, "Mine"));
});

it("shows the server's refusal", async () => {
  publish.mockResolvedValue({ error: "Someone updated this form. Refresh to see the latest version." });
  render(false);
  await submit();
  expect(host.textContent).toContain("Someone updated this form.");
});

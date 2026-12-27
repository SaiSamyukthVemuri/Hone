// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { IntakeQuestionField } from "@/components/intake/intake-question-field";
import { revealField } from "@/lib/forms/reveal-first-invalid";
import type { Question } from "@/lib/intake/questions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const options = [{ value: "first", label: "First synthetic option" }, { value: "second", label: "Second synthetic option" }];

it.each<[Question["type"], string]>([
  ["yes_no", "Yes"],
  ["single_select", "First synthetic option"],
  ["multi_select", "First synthetic option"],
])("an unanswered %s question can be revealed and its first choice gets focus", async (type, firstLabel) => {
  const q = { key: "synthetic_choice", type, label: "Synthetic choice", required: true, options } as Question;
  await act(async () => root.render(createElement(IntakeQuestionField, {
    q, value: undefined, notesValue: undefined, onChange: () => {}, onNotesChange: () => {}, error: "Required",
  })));
  expect(revealField("synthetic_choice")).toBe(true);
  expect(document.activeElement?.textContent).toBe(firstLabel);
});

it.each<[Question["type"], unknown, string[]]>([
  ["yes_no", "no", ["false", "true"]],
  ["single_select", "second", ["false", "true"]],
  ["multi_select", ["second"], ["false", "true"]],
])("the chosen answer of a %s question is announced as chosen, not only drawn dark", async (type, value, pressed) => {
  const q = { key: "synthetic_choice", type, label: "Synthetic choice", required: true, options } as Question;
  await act(async () => root.render(createElement(IntakeQuestionField, {
    q, value, notesValue: undefined, onChange: () => {}, onNotesChange: () => {},
  })));
  expect([...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-pressed"))).toEqual(pressed);
});

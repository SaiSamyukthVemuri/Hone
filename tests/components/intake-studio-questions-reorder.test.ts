// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { StudioQuestion } from "@/lib/intake/studio-questions";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/settings/forms/intake-preview/actions", () => ({ saveStudioQuestions: save }));
import { StudioQuestions } from "@/app/(app)/settings/forms/intake-preview/StudioQuestions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const q = (n: number, label: string): StudioQuestion =>
  ({ key: `studio_00000000-0000-4000-8000-00000000000${n}`, label, type: "short_text", required: false });

it("reorders owner questions and saves them in the new order", async () => {
  save.mockResolvedValue({ revision: "33333333-3333-4333-8333-333333333333" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    act(() => root.render(createElement(StudioQuestions, {
      initial: [q(1, "First question"), q(2, "Second question")], version: null,
    })));
    const labels = () => [...host.querySelectorAll<HTMLInputElement>("input[type=text], input:not([type])")].map(i => i.value);
    const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;

    expect(button("Move question 1 up").disabled).toBe(true);
    expect(button("Move question 2 down").disabled).toBe(true);

    act(() => button("Move question 2 up").click());
    expect(labels()).toEqual(["Second question", "First question"]);
    expect(host.textContent).toContain("Unsaved changes");

    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(save).toHaveBeenCalledWith([q(2, "Second question"), q(1, "First question")], null);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

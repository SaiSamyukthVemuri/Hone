// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";
import { field, leavePage, startAfter, takesNoTap } from "@/tests/helpers/slow-page";

afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

it("restores the saved radio choice on hydration and accepts the next deliberate choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const choice = (value: string) => createElement("input", {
    key: value, type: "radio", name: "choice", value, defaultChecked: value === "saved",
  });
  const form = createElement("form", null,
    createElement(OnlyOnceStarted, null, choice("saved"), choice("other")),
  );
  const answer = () => new FormData(field<HTMLFormElement>("form")).get("choice");
  const other = () => field('input[value="other"]');

  await startAfter(form, () => {
    expect(takesNoTap(other())).toBe(true);
    other().checked = true;
    expect(answer()).toBe("other");
  });
  expect(answer()).toBe("saved");
  expect(takesNoTap(other())).toBe(false);
  await act(async () => other().click());
  expect(answer()).toBe("other");
});

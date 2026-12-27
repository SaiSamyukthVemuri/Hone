// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { StudioChoice } from "@/app/(auth)/no-access/StudioChoice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("identifies the chosen studio while the action waits, blocks repeats and restores the chooser", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const received: FormDataEntryValue[][] = [];
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  const action = async (form: FormData) => {
    received.push(form.getAll("studio_id"));
    await wait;
  };
  try {
    await act(async () => root.render(createElement("form", { action },
      ...["North", "South"].map((studio) => createElement(StudioChoice, {
        key: studio, name: "studio_id", value: studio.toLowerCase(), studio, roleLabel: "Owner",
      })))));
    const [first, second] = host.querySelectorAll("button");
    await act(async () => second.click());
    expect(second.getAttribute("aria-busy")).toBe("true");
    expect(second.querySelector('[role="status"]')?.textContent).toContain("Opening… South");
    expect(first.textContent).not.toContain("Opening");
    expect(first.disabled && second.disabled).toBe(true);
    await act(async () => { first.click(); second.click(); });
    expect(received).toEqual([["south"]]);
    await act(async () => finish());
    expect(host.textContent).not.toContain("Opening");
    expect(first.disabled || second.disabled).toBe(false);
    await act(async () => first.click());
    expect(received).toEqual([["south"], ["north"]]);
  } finally {
    finish();
    await act(async () => root.unmount());
    host.remove();
  }
});

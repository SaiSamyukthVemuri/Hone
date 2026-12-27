// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DemoForm } from "@/app/_components/DemoForm";
import { WALKTHROUGH } from "@/lib/marketing/content";
import { submitDemoRequest, type DemoResult } from "@/app/actions/demo";

vi.mock("@/app/actions/demo", () => ({ submitDemoRequest: vi.fn() }));
vi.mock("@vercel/analytics", () => ({ track: vi.fn() }));

it("allows retry after refusal, ignores another submit in flight and confirms without a timer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  let confirm!: (result: DemoResult) => void;
  vi.mocked(submitDemoRequest)
    .mockResolvedValueOnce({ ok: false, error: "Please retry." })
    .mockReturnValueOnce(new Promise<DemoResult>((resolve) => { confirm = resolve; }));
  try {
    await act(async () => { root.render(createElement(DemoForm)); });
    const form = host.querySelector("form")!;
    const button = form.querySelector("button")!;
    const write = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const [name, value] of [["name", "Demo"], ["email", "demo@example.org"]]) {
      const input = form.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
      act(() => {
        write.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await act(async () => { button.click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Please retry.");
    expect(button.disabled).toBe(false);
    act(() => { button.click(); });
    expect(button.disabled).toBe(true);
    expect(host.textContent).not.toContain(WALKTHROUGH.successMessage);
    act(() => { form.requestSubmit(); });
    expect(submitDemoRequest).toHaveBeenCalledTimes(2);
    await act(async () => { confirm({ ok: true }); });
    expect(host.textContent).toContain(WALKTHROUGH.successMessage);
    expect(host.querySelector("form")).toBeNull();
  } finally {
    act(() => { root.unmount(); });
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { AREAS } from "@/lib/constants";

// CLINICAL. The legacy electrolysis entry form is not mounted today, but a second Add after a lost or unverified answer would DUPLICATE a clinical
// entry. An "unverified" result (the row was inserted but could not be read back) and a thrown/lost answer both mean the entry MAY have saved: Add locks,
// what was typed stays, and the submit handler itself refuses a second press (Enter in a field bypasses the disabled button).
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { LogElectrolysisEntryForm } = await import("@/components/log-electrolysis-entry-form");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounts: HTMLElement[] = [];
afterEach(() => { mounts.splice(0).forEach((m) => m.remove()); });

type Act = (fd: FormData) => Promise<{ ok: true } | { ok: false; error: string; code?: string } | void>;
function mount(action: Act) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() => createRoot(host).render(createElement(LogElectrolysisEntryForm, {
    sessionId: "s1", clientId: "c1", probeLots: [], lastEntry: null, stickyDefaults: { probe_type: "", machine_frequency: "" }, action,
  })));
  return host;
}
const addButton = (h: HTMLElement) => [...h.querySelectorAll("button")].find((b) => /Add entry|Adding/.test(b.textContent ?? ""))! as HTMLButtonElement;
const tick = async () => { await act(async () => { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); }); };
async function fillAndSubmit(h: HTMLElement) {
  const area = AREAS.find((a) => a !== "Other")!;
  const chip = [...h.querySelectorAll("button")].find((b) => b.textContent === area)!;
  await act(async () => { chip.click(); });
  const comments = h.querySelector("textarea") as HTMLTextAreaElement | null;
  if (comments) {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(comments, "typed note");
      comments.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await act(async () => { addButton(h).click(); });
  await tick();
  return area;
}
const submitForm = async (h: HTMLElement) => { await act(async () => { h.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await tick(); };

describe("legacy electrolysis entry form: a possibly-saved entry cannot be added twice", () => {
  it("an unverified result locks Add, shows the sentence and keeps what was typed", async () => {
    const action = vi.fn<Act>().mockResolvedValue({ ok: false, code: "unverified", error: "The entry may have saved. Reload the session before adding it again." });
    const h = mount(action);
    await fillAndSubmit(h);
    expect(action).toHaveBeenCalledTimes(1);
    expect(addButton(h).disabled, "Add is disabled").toBe(true);
    expect(h.textContent).toContain("Reload the session before adding it again");
    expect((h.querySelector("textarea") as HTMLTextAreaElement | null)?.value ?? "typed note", "typed values are kept").toBe("typed note");
    await submitForm(h); // Enter in a field
    expect(action, "the handler itself refuses a second submit").toHaveBeenCalledTimes(1);
  });

  it("a thrown or lost answer locks Add too (the request may have reached the server)", async () => {
    const action = vi.fn<Act>().mockRejectedValue(new Error("network down"));
    const h = mount(action);
    await fillAndSubmit(h);
    expect(action).toHaveBeenCalledTimes(1);
    expect(addButton(h).disabled, "Add is disabled after a throw").toBe(true);
    expect(h.textContent).toMatch(/may not have saved/);
    await submitForm(h);
    expect(action, "no second call after a throw").toHaveBeenCalledTimes(1);
  });

  it("control: an ordinary refusal does NOT lock Add (nothing was written, so a retry is safe)", async () => {
    const action = vi.fn<Act>().mockResolvedValue({ ok: false, error: "Choose an area." });
    const h = mount(action);
    await fillAndSubmit(h);
    expect(addButton(h).disabled).toBe(false);
    await submitForm(h);
    expect(action).toHaveBeenCalledTimes(2);
  });
});

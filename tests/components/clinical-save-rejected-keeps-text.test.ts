// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Component, act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { notFound, redirect } from "next/navigation";
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: () => undefined }) }));
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");
const { ClientBudgetCard } = await import("@/components/client-budget-card");
const { ClientPersonalNotesEditor } = await import("@/components/client-personal-notes-editor");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CLIENT = "33333333-3333-4333-8333-333333333333";
const TEXT = "Synthetic: mild redness at the chin";

class Boundary extends Component<{ children?: ReactNode }, { error: { digest?: string } | null }> {
  state = { error: null as { digest?: string } | null };
  static getDerivedStateFromError(error: { digest?: string }) { return { error }; }
  render() { return this.state.error ? createElement("p", { "data-boundary": this.state.error.digest ?? "crash" }) : this.props.children; }
}

type Save = () => Promise<never>;
const forms = {
  "clinical note": { open: "Add note", el: (save: Save) => createElement(ClinicalNotesSection, {
    clientId: CLIENT, sections: [{ kind: "consultation", label: "Consultation", description: "d", placeholder: "p", notes: [], total: 0 }] as never,
    addAction: save as never, reviseAction: save as never,
  }) },
  budget: { open: "Edit", el: (save: Save) => createElement(ClientBudgetCard, { clientId: CLIENT, initial: { budgetLevel: null, budgetNotes: "stored" }, action: save as never }) },
  "personal notes": { open: "Edit", el: (save: Save) => createElement(ClientPersonalNotesEditor, { clientId: CLIENT, initial: { personal_notes: "stored", private_warnings: "" }, action: save as never }) },
};

let unmount: (() => Promise<void>) | null = null;
afterEach(async () => { await unmount?.(); unmount = null; });

async function saveTyped(form: keyof typeof forms, save: () => Promise<unknown>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  unmount = async () => { await act(async () => root.unmount()); host.remove(); };
  await act(async () => root.render(createElement(Boundary, null, forms[form].el(save as Save))));
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === forms[form].open)!.click());
  const text = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(text, TEXT);
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector("form")!.requestSubmit());
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return host;
}

describe.each(Object.keys(forms) as (keyof typeof forms)[])("%s: a save that never gets an answer", (form) => {
  it.each([
    ["a lost connection", new TypeError("Failed to fetch"), /may not have saved/],
    ["a sign-in page instead of an answer", new Error("An unexpected response was received from the server."), /did not save.*signed in/],
  ])("keeps the typed text and says so after %s", async (_name, error, message) => {
    const save = vi.fn(async () => { throw error; });
    const host = await saveTyped(form, save);
    expect(save).toHaveBeenCalledTimes(1);
    expect(host.querySelector("[data-boundary]")).toBeNull();
    expect(host.querySelector("textarea")!.value).toBe(TEXT);
    expect(host.querySelector('[role="alert"]')!.textContent).toMatch(message);
    expect([...host.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].every((b) => !b.disabled)).toBe(true);
  });

  it("keeps the typed text after a refusal", async () => {
    const host = await saveTyped(form, async () => ({ ok: false, code: "error", error: "Refused." }));
    expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/Refused\./);
    expect(host.querySelector("textarea")!.value).toBe(TEXT);
  });

  it.each([
    ["redirect", () => redirect("/login"), /^NEXT_REDIRECT;.*\/login/],
    ["not-found", () => notFound(), /^NEXT_HTTP_ERROR_FALLBACK;404/],
  ])("lets a Next.js %s through", async (_name, control, digest) => {
    const host = await saveTyped(form, async () => control());
    expect(host.querySelector<HTMLElement>("[data-boundary]")?.dataset.boundary).toMatch(digest);
  });
});

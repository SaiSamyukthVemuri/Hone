// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
import { ClientForm, EMPTY_CLIENT_FORM, type ClientFormActionResult, type ClientFormSavedResult } from "@/components/client-form";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

async function save(result: ClientFormActionResult | ClientFormSavedResult) {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => {
    root!.render(createElement(ClientForm, { initialValues: { ...EMPTY_CLIENT_FORM, name: "Test Person" }, submitLabel: "Save", pendingLabel: "Saving…", cancelHref: "/clients", softSave: true, action: async () => result }));
  });
  await act(async () => {
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

describe("the client form's saved tick", () => {
  it("draws beside the word Saved once the server confirms", async () => {
    await save({ ok: true, redirectTo: "/clients/11111111-1111-4111-8111-111111111111" });
    const status = document.querySelector('[data-testid="client-saved"]')!;
    expect(status.textContent).toBe("Saved.");
    expect(status.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it("never draws on a refused save, and what was typed stays", async () => {
    await save({ ok: false, error: "Not saved." });
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Not saved.");
    expect(document.querySelector("form svg")).toBeNull();
    expect(document.querySelector<HTMLInputElement>("input")!.value).toBe("Test Person");
  });
});

it("does not update an empty conflict panel when the editor mounts", async () => {
  const { Profiler } = await import("react");
  const commits = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => {
    root!.render(createElement(Profiler, { id: "client", onRender: commits },
      createElement(ClientForm, { initialValues: EMPTY_CLIENT_FORM, submitLabel: "Save", pendingLabel: "Saving…",
        cancelHref: "/clients", action: vi.fn() })));
  });
  expect(document.querySelector("form")).not.toBeNull();
  expect(commits).toHaveBeenCalledOnce();
});

it("requires a fresh review of both clipped values when a new conflict arrives", async () => {
  const middle = "x".repeat(3000);
  await save({ ok: false, error: "Review these changes.", conflicts: [{
    key: "allergies", label: "Allergies", current: "first" + middle + "end", yours: "start" + middle + "last",
  }] });
  const apply = () => [...document.querySelectorAll("button")].find(b => b.textContent === "Apply my change")!;
  expect(apply().disabled).toBe(true);
  const sides = document.querySelectorAll<HTMLDetailsElement>('[data-testid="client-save-conflict"] details');
  expect(sides).toHaveLength(2);
  for (const side of sides) {
    await act(async () => {
      side.open = true;
      side.dispatchEvent(new Event("toggle"));
    });
  }
  expect(apply().disabled).toBe(false);
  await act(async () => {
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(apply().disabled).toBe(true);
});

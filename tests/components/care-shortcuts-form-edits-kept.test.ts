// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
import { createElement, act } from "react";
import { createRoot } from "react-dom/client";
import { CareShortcutsForm } from "@/app/(app)/settings/care-shortcuts/CareShortcutsForm";

type Result = { ok: true } | { ok: false; error: string };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const row = { id: "s1", label: "Aloe applied", archived: false, updatedAt: "2026-12-22T15:00:00Z" };
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
});

function held() {
  let finish!: (r: Result) => void;
  const action = vi.fn<(fd: FormData) => Promise<Result>>(() => new Promise((resolve) => { finish = resolve; }));
  return { action, finish: (r: Result) => act(async () => finish(r)) };
}

async function mount(actions: { create?: (fd: FormData) => Promise<Result>; rename?: (fd: FormData) => Promise<Result> }) {
  const unused = async (): Promise<Result> => ({ ok: true });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root!.render(createElement(CareShortcutsForm, {
      rows: [row], create: actions.create ?? unused, rename: actions.rename ?? unused, setArchived: unused, reorder: unused,
    } as Parameters<typeof CareShortcutsForm>[0])),
  );
}

const inputs = () => [...host!.querySelectorAll("input")];
const button = (text: string) => [...host!.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Care shortcuts: typing while a save is running is kept", () => {
  it("keeps newer wording when an earlier rename finishes", async () => {
    const save = held();
    await mount({ rename: save.action });
    await type(inputs()[0], "Aloe gel applied");
    await act(async () => button("Save wording")!.click());
    await type(inputs()[0], "Aloe gel applied twice");
    await save.finish({ ok: true });
    expect(save.action.mock.calls[0][0].get("label")).toBe("Aloe gel applied");
    expect(inputs()[0].value).toBe("Aloe gel applied twice");
    expect(button("Save wording")).toBeDefined();
  });

  it("keeps a newer new-shortcut entry when an earlier add finishes", async () => {
    const save = held();
    await mount({ create: save.action });
    await type(inputs()[1], "Ice pack given");
    await act(async () => button("Add shortcut")!.click());
    await type(inputs()[1], "Ice pack given for 5 minutes");
    await save.finish({ ok: true });
    expect(inputs()[1].value).toBe("Ice pack given for 5 minutes");
  });

  it("clears both fields when nothing was typed after the save began", async () => {
    await mount({});
    await type(inputs()[1], "Ice pack given");
    await act(async () => button("Add shortcut")!.click());
    expect(inputs()[1].value).toBe("");
    await type(inputs()[0], "Aloe gel applied");
    await act(async () => button("Save wording")!.click());
    expect(button("Save wording")).toBeUndefined();
  });
});

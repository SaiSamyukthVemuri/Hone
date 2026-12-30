// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { CategoriesPanel } from "@/components/practice-finance/categories-panel";
import { DEFAULT_CATEGORIES, type CategorySet } from "@/lib/practice-finance/categories";
import { memoryApi } from "@/preview/financials/memory-api";
import { syntheticStudio } from "@/preview/financials/synthetic";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;

function mount(categories: CategorySet = DEFAULT_CATEGORIES.slice(0, 3)) {
  const { data, visits } = syntheticStudio({ multi: false, taxKnown: false });
  const api = memoryApi({ ...data, categories }, visits, {
    categories: () => categories,
    expenses: () => data.expenses,
    income: () => data.income,
  }, vi.fn());
  const saveCategories = vi.spyOn(api, "saveCategories");
  const onSaved = vi.fn();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(CategoriesPanel, { api, categories, onSaved })));
  return { saveCategories, onSaved };
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const editor = () => host.querySelector<HTMLInputElement>("li form input")!;
const click = async (control: HTMLElement) => { await act(async () => control.click()); };
const submit = async () => { await act(async () => editor().form!.requestSubmit()); };

function typeName(value: string) {
  const input = editor();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  act(() => { input.dispatchEvent(new Event("input", { bubbles: true })); });
}

it("edits without reading sibling labels and saves against the reordered list", async () => {
  const readLabel = vi.fn(() => "Networking");
  const insurance = DEFAULT_CATEGORIES[0]!;
  const networking = { ...DEFAULT_CATEGORIES[1]!, get label() { return readLabel(); } };
  const { saveCategories, onSaved } = mount([insurance, networking]);
  await click(button("Rename Insurance"));
  expect(readLabel).toHaveBeenCalled();
  readLabel.mockClear();
  typeName("Travel");
  typeName("  Travel costs  ");
  expect(readLabel).not.toHaveBeenCalled();
  expect(saveCategories).not.toHaveBeenCalled();

  const input = editor();
  await click(button("Move Networking up"));
  expect(editor()).toBe(input);
  expect(editor().value).toBe("  Travel costs  ");
  expect(button("Move Networking up").disabled).toBe(true);
  await submit();
  const renamed = [networking, { ...insurance, label: "Travel costs" }];
  expect(saveCategories).toHaveBeenLastCalledWith(renamed);
  expect(onSaved).toHaveBeenLastCalledWith(renamed);
  expect(button("Rename Travel costs")).toBeTruthy();
});

it("restores the focused draft when a pending archive hides the row and when toggled again", async () => {
  const { saveCategories } = mount();
  let finish!: () => void;
  saveCategories.mockImplementationOnce((set) => new Promise((resolve) => {
    finish = () => resolve({ ok: true, set });
  }));
  await click(button("Archive Networking"));
  await click(button("Rename Networking"));
  typeName("Edited name");
  await act(async () => finish());
  const toggle = host.querySelector<HTMLInputElement>('label > input[type="checkbox"]')!;
  expect(editor()).toBeNull();
  await click(toggle);
  expect(document.activeElement).toBe(editor());
  expect(editor().value).toBe("Edited name");
  typeName("Another edit");
  await click(toggle);
  expect(editor()).toBeNull();
  await click(toggle);
  expect(document.activeElement).toBe(editor());
  expect(editor().value).toBe("Another edit");
  await click(toggle);
  await click(button("Rename Insurance"));
  expect(editor().value).toBe("Insurance");
  await click(toggle);
  expect(button("Rename Networking")).toBeTruthy();
  expect(saveCategories).toHaveBeenCalledTimes(1);
});

it("retains edits during a failed save and retries with the current draft", async () => {
  const { saveCategories, onSaved } = mount();
  let fail!: () => void;
  saveCategories.mockImplementationOnce(() => new Promise((resolve) => {
    fail = () => resolve({ ok: false, message: "Categories couldn't be saved. Try again." });
  }));
  await click(button("Rename Insurance"));
  typeName("Travel");
  await submit();
  const add = host.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
  expect(add.disabled).toBe(true);
  typeName("New travel");
  await act(async () => fail());
  expect(host.textContent).toContain("Categories couldn't be saved. Try again.");
  expect(add.disabled).toBe(false);
  expect(onSaved).not.toHaveBeenCalled();
  expect(editor().value).toBe("New travel");
  await submit();
  expect(saveCategories.mock.calls.map(([set]) => set[0]!.label)).toEqual(["Travel", "New travel"]);
  expect(onSaved).toHaveBeenCalledTimes(1);
  expect(editor()).toBeNull();
});

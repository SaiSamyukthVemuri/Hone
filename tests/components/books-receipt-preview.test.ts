// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { uploadReceiptAction } from "@/app/(app)/financials/books/actions";
import { BooksClient } from "@/app/(app)/financials/books/books-client";
import { syntheticStudio } from "@/preview/financials/synthetic";
import { syntheticReads } from "@/preview/financials/synthetic-overview";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/financials/books/overview-actions", () => ({}));
vi.mock("@/app/(app)/financials/books/actions", () => ({ uploadReceiptAction: vi.fn() }));

const saved = { ok: true, receiptId: "saved", sha256: "hash", read: { status: "off" } } as const;
const upload = vi.mocked(uploadReceiptAction);
const active = new Map<string, Blob | MediaSource>();
const createUrl = vi.fn((file: Blob | MediaSource) => {
  const url = `blob:${crypto.randomUUID()}`;
  active.set(url, file);
  return url;
});
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = createUrl;
    static revokeObjectURL(url: string) { active.delete(url); }
  });
  upload.mockResolvedValue(saved);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const { data, visits } = syntheticStudio({ multi: false, taxKnown: false });
  const { reads } = syntheticReads(data, visits, false);
  act(() => root.render(createElement(StrictMode, null, createElement(BooksClient, { data, reads, studioId: "demo" }))));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  active.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function click(label: string) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
  await act(async () => button.click());
}

async function pick(file: File) {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Receipt file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

const image = () => host.querySelector<HTMLImageElement>('img[alt="The receipt you added"]');
const photo = new File(["photo"], "receipt.jpg", { type: "image/jpeg" });
const pdf = new File(["%PDF"], "receipt.pdf", { type: "application/pdf" });

it("keeps the last saved photo on failure and releases it on replacement", async () => {
  await click("Add expense");
  await pick(photo);
  const first = image()!.src;
  expect(active.get(first)).toBe(photo);
  expect(active.size).toBe(1);
  const next = new File(["second"], "second.png", { type: "image/png" });
  upload.mockRejectedValueOnce(new Error("offline"));
  await pick(next);
  expect(host.textContent).toContain("Could not confirm the upload");
  expect(image()!.src).toBe(first);
  expect(active.get(first)).toBe(photo);
  upload.mockResolvedValueOnce({ ok: false, message: "Upload refused" });
  await pick(next);
  expect(host.textContent).toContain("Upload refused");
  expect(image()!.src).toBe(first);
  await pick(next);
  expect(active.has(first)).toBe(false);
  expect(active.get(image()!.src)).toBe(next);
  await pick(pdf);
  expect(image()).toBeNull();
  expect(active.size).toBe(0);
});

it("releases the open expense preview when leaving Books", async () => {
  await click("Add expense");
  await pick(photo);
  expect(active.get(image()!.src)).toBe(photo);
  act(() => root.render(null));
  expect(active.size).toBe(0);
});

it.each(["Save for later", "Add details now", "Close"])("releases the saved receipt preview on %s", async (label) => {
  await click("Add receipt");
  await pick(photo);
  expect(active.get(image()!.src)).toBe(photo);
  await click(label);
  expect(image()).toBeNull();
  expect(active.size).toBe(0);
  if (label === "Add details now") expect(host.textContent).toContain("Using the receipt you just added");
});

it.each(["Add receipt", "Add expense"])("creates no URL when %s closes before the upload finishes", async (label) => {
  const pending = Promise.withResolvers<typeof saved>();
  upload.mockReturnValueOnce(pending.promise);
  await click(label);
  await pick(photo);
  expect(upload.mock.calls[0][0].get("file")).toBe(photo);
  await click("Close");
  await act(async () => { pending.resolve(saved); await pending.promise; });
  expect(image()).toBeNull();
  expect(createUrl).not.toHaveBeenCalled();
});

it("confirms a saved PDF without creating an image URL", async () => {
  await click("Add receipt");
  await pick(pdf);
  expect(host.textContent).toContain("PDF saved.");
  expect(image()).toBeNull();
  expect(createUrl).not.toHaveBeenCalled();
});

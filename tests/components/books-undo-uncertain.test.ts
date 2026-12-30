// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BooksClient } from "@/app/(app)/financials/books/books-client";
import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { syntheticStudio } from "@/preview/financials/synthetic";

const reverse = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/financials/books/actions", () => ({ reverseBatchAction: reverse }));
let captured: PracticeFinanceApi;
vi.mock("@/components/practice-finance/practice-finance-app", () => ({
  PracticeFinanceApp: ({ api }: { api: PracticeFinanceApi }) => { captured = api; return "Books ready"; },
}));

it.each(["disconnected", "uncertain"])("blocks reuse of stale Books totals after a %s undo response", async (failure) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  reverse.mockClear();
  if (failure === "disconnected") reverse.mockRejectedValueOnce(new Error("private detail"));
  else reverse.mockResolvedValueOnce({ ok: false, incomplete: true, message: "Reload Books" });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(BooksClient, { studioId: "demo", data: syntheticStudio({ multi: false, taxKnown: false }).data })));
    await act(async () => { expect((await captured.reverseBatch("batch")).ok).toBe(false); });
    expect(reverse).toHaveBeenCalledExactlyOnceWith("batch");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Reload Books");
    expect(host.textContent).not.toMatch(/private detail|Books ready/);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

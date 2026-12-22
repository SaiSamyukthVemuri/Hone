// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BooksClient } from "@/app/(app)/financials/books/books-client";
import type { PracticeFinanceApi } from "@/components/practice-finance/api";
import { syntheticStudio } from "@/preview/financials/synthetic";

const submit = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/financials/books/actions", () => ({ importBatchAction: submit }));
vi.mock("@/app/(app)/financials/books/rules-actions", () => ({}));
let api: PracticeFinanceApi;
vi.mock("@/components/practice-finance/practice-finance-app", () => ({
  PracticeFinanceApp: (props: { api: PracticeFinanceApi }) => {
    api = props.api;
    return "Financial reports";
  },
}));

it.each(["partial", "disconnected"])("withholds stale reports after a %s import until reload", async (failure) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  try {
    act(() => root.render(createElement(BooksClient, { data: syntheticStudio({ multi: false, taxKnown: false }).data, reads: { service: Promise.resolve({ ok: false as const, reason: "read_failed" as const }), owed: Promise.resolve({ status: "off" as const }) }, studioId: "demo" })));
    const input = { clientRequestId: "request", source: "CSV", expenses: [], income: [] };
    submit.mockResolvedValueOnce({ ok: false, message: "Invalid date" });
    await act(async () => { await api.importBatch(input); });
    expect(el.textContent).toBe("Financial reports");
    if (failure === "partial") submit.mockResolvedValueOnce({ ok: false, incomplete: true, message: "Reload Books" });
    else submit.mockRejectedValueOnce(new Error("network"));
    await act(async () => { await api.importBatch(input); });
    expect(el.textContent).toContain("Reload Books");
    expect(el.textContent).not.toContain("Financial reports");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

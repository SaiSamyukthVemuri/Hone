// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QuickImport } from "@/app/(app)/settings/import/QuickImport";
import { buildImportPlan, parseImportText } from "@/lib/import/quick-import";
import { confirmImportAction } from "@/app/(app)/settings/import/actions";
import { field, leavePage, page, press, startAfter } from "@/tests/helpers/slow-page";

vi.mock("next/link", () => ({
  default: ({ href, prefetch, children }: { href: string; prefetch?: boolean; children: ReactNode }) =>
    createElement("a", { href, "data-prefetch": prefetch ?? "auto" }, children),
}));
vi.mock("@/app/(app)/settings/import/actions", () => ({
  previewImportAction: async (text: string) => ({ ok: true, preview: buildImportPlan(parseImportText(text), []) }),
  confirmImportAction: vi.fn(),
}));

afterEach(async () => {
  await leavePage();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it.each([1, 100])("prefetches only the first profile and View clients for a batch of %i", async (count) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const clients = Array.from({ length: count }, (_, i) => ({ id: `c${i}`, name: `Sample ${i}` }));
  const text = ["Client name", ...clients.map((client) => client.name)].join("\n");
  vi.mocked(confirmImportAction).mockResolvedValueOnce({
    ok: true,
    summary: {
      batchId: "batch", clientsCreated: count, memoriesCreated: 0, duplicatesSkipped: 0,
      groupedClients: count, warningGroups: 0, rowsNotImported: 0, createdClients: clients,
    },
  });

  await startAfter(createElement(QuickImport, { template: "" }));
  const textarea = field<HTMLTextAreaElement>("textarea");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Preview import");
  expect(page().querySelector("a")).toBeNull();
  await press("Confirm import");

  const links = [...page().querySelectorAll("a")];
  expect(links.map((a) => [a.getAttribute("href"), a.textContent])).toEqual([
    ...clients.map(({ id, name }) => [`/clients/${id}`, name]),
    ["/clients", "View clients"],
  ]);
  expect(links.map((a) => a.dataset.prefetch)).toEqual([
    "auto", ...Array(count - 1).fill("false"), "auto",
  ]);
  expect(confirmImportAction).toHaveBeenCalledOnce();
});

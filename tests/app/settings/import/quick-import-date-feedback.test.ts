// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { QuickImport } from "@/app/(app)/settings/import/QuickImport";
import { confirmImportAction, previewImportAction } from "@/app/(app)/settings/import/actions";

vi.mock("@/components/settings/unsaved-changes", () => ({ useUnsavedChangesGuard: vi.fn() }));
vi.mock("@/app/(app)/settings/import/actions", () => ({
  confirmImportAction: vi.fn(),
  previewImportAction: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows each invalid field and keeps confirmation unavailable until corrected rows are previewed", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find((item) => item.textContent === label);
  const paste = (value: string) => act(() => {
    const textarea = host.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(previewImportAction)
    .mockResolvedValueOnce({
      ok: false,
      error: "Correct the dates listed below, then preview again. Use YYYY-MM-DD.",
      dateErrors: [
        { rowNumber: 1, field: "date_of_birth" },
        { rowNumber: 1, field: "last_visit_date" },
        { rowNumber: 2, field: "last_visit_date" },
      ],
    })
    .mockResolvedValueOnce({
      ok: true,
      preview: {
        totalSourceRows: 2, groupedClients: 2, readyGroups: 2, warningGroups: 0, duplicateGroups: 0,
        errorRows: 0, memoriesToCreate: 2, totalDataRows: 2, capped: false,
        detectedFields: [], ignoredColumns: [], treatmentAreas: [], groups: [],
      },
    });

  try {
    act(() => root.render(createElement(QuickImport, { template: "" })));
    const invalid = "Name,Date of birth,Last visit date\nOne,2023-02-29,31/04/2024\nTwo,,2024-06-31";
    paste(invalid);
    await act(async () => button("Preview import")!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Use YYYY-MM-DD");
    expect([...host.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      "Data row 1 · Date of birth",
      "Data row 1 · Last visit date",
      "Data row 2 · Last visit date",
    ]);
    expect(button("Confirm import")).toBeUndefined();
    expect(confirmImportAction).not.toHaveBeenCalled();

    const corrected = "Name,Date of birth,Last visit date\nOne,,2024-04-30\nTwo,,2024-06-30";
    paste(corrected);
    expect(button("Confirm import")).toBeUndefined();
    await act(async () => button("Preview import")!.click());
    expect(previewImportAction).toHaveBeenLastCalledWith(corrected);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Confirm import")?.disabled).toBe(false);
    vi.mocked(confirmImportAction)
      .mockRejectedValueOnce(new Error("lost response"))
      .mockResolvedValueOnce({ ok: false, error: "Still checking" });
    await act(async () => button("Confirm import")!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Retry here");
    await act(async () => button("Confirm import")!.click());
    const calls = vi.mocked(confirmImportAction).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual([corrected, "paper_card", expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    expect(calls[1]).toEqual(calls[0]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

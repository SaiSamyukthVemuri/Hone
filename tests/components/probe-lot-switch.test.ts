// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProbeLotSelect } from "@/components/probe-lot-select";
import { buildProbeLotOptions } from "@/lib/record-keeping/probe-lot-inventory";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each(["first", null])("browses other active lots without editing the current lot (link %s)", (linkedId) => {
  const options = buildProbeLotOptions([
    { id: "first", lotNumber: "LOT-A", dateDiscarded: null },
    { id: "second", lotNumber: "LOT-B", dateDiscarded: null },
    { id: "discarded", lotNumber: "LOT-C", dateDiscarded: "2026-01-01" },
  ].map(row => ({ ...row, probeKey: "synthetic-probe", expiryDate: null, itemDescription: "", manufacturerName: null })), "2026-11-28");
  const select = vi.fn();
  const edit = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(createElement(ProbeLotSelect, {
      value: "LOT-A", selectedInventoryItemId: linkedId, options,
      onSelectInventory: select, onManualChange: edit, inventoryHref: "/records",
    })));
    const input = host.querySelector("input")!;
    act(() => input.focus());
    expect(input.value).toBe("LOT-A");
    expect(edit).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="probe-lot-option-discarded"]')).toBeNull();
    const other = host.querySelector<HTMLButtonElement>('[data-testid="probe-lot-option-second"]');
    expect(other).not.toBeNull();
    act(() => other!.focus());
    act(() => other!.click());
    expect(select.mock.calls).toEqual([[options.find(o => o.id === "second")]]);
    expect(edit).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-expanded")).toBe("false");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

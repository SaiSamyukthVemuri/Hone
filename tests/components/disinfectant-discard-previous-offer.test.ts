// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const action = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => react.createElement("a", { href, ...rest }, children),
    useLinkStatus: () => ({ pending: false }),
  };
});

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { AddDisinfectantForm } = await import("@/app/(app)/records/record-forms");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OPEN = [
  { id: "prev-spray", disinfectant_name: "Synthetic Spray", concentration: "1:10", date_prepared: "2026-12-01", date_discarded: null },
  { id: "prev-wipe", disinfectant_name: "Synthetic Wipe", concentration: "ready to use", date_prepared: "2026-12-02", date_discarded: null },
  { id: "twin-a", disinfectant_name: "Twin Spray", concentration: "", date_prepared: "2026-12-10", date_discarded: null, reference: "Logged Dec 10, 2026, 9:00 AM · Ref AAAAAA" },
  { id: "twin-b", disinfectant_name: "Twin Spray", concentration: "", date_prepared: "2026-12-10", date_discarded: null, reference: "Logged Dec 10, 2026, 4:15 PM · Ref BBBBBB" },
];

const mounts: HTMLElement[] = [];
afterEach(() => {
  mounts.splice(0).forEach((m) => m.remove());
  action.fn.mockReset();
});

function mount(over: { openBatches?: typeof OPEN; openBatchesUnavailable?: boolean } = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() =>
    createRoot(host).render(
      createElement(AddDisinfectantForm, {
        action: action.fn,
        staff: [{ id: "p1", name: "Member A" }],
        currentPractitionerId: "p1",
        openBatches: OPEN,
        ...over,
      }),
    ),
  );
  return host;
}

function type(host: HTMLElement, name: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const offers = (host: HTMLElement) =>
  Array.from(host.querySelectorAll<HTMLInputElement>('input[name="discard_previous_id"]'));

describe("HON-304: offer to discard the previous batch", () => {
  it("offers nothing before a disinfectant is entered", () => {
    expect(offers(mount())).toEqual([]);
  });

  it("offers the open batch of the same disinfectant and concentration, unticked", () => {
    const host = mount();
    type(host, "date_prepared", "2026-12-17");
    type(host, "disinfectant_name", "synthetic spray");
    type(host, "concentration", "1:10");
    const boxes = offers(host);
    expect(boxes.map((b) => b.value)).toEqual(["prev-spray"]);
    expect(boxes[0].checked).toBe(false);
    expect(boxes[0].closest("label")?.textContent).toMatch(/1 Dec 2026|2026-12-01/);
  });

  it("labels two batches prepared on the same date differently, by logged time and reference", () => {
    const host = mount();
    type(host, "date_prepared", "2026-12-17");
    type(host, "disinfectant_name", "Twin Spray");
    const labels = offers(host).map((b) => b.closest("label")?.textContent ?? "");
    expect(labels).toHaveLength(2);
    expect(labels[0]).not.toBe(labels[1]);
    expect(labels.join("|")).toContain("Ref AAAAAA");
    expect(labels.join("|")).toContain("Logged Dec 10, 2026, 4:15 PM");
  });

  it("says how many older open batches are not listed", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...OPEN[0], id: `b${i}`, date_prepared: `2026-12-0${i + 1}` }));
    const host = mount({ openBatches: many });
    type(host, "date_prepared", "2026-12-17");
    type(host, "disinfectant_name", "Synthetic Spray");
    type(host, "concentration", "1:10");
    expect(offers(host)).toHaveLength(5);
    expect(host.textContent).toContain("2 older open batches are not listed here");
  });

  it("says when earlier batches could not be checked, and only then", () => {
    expect(mount({ openBatches: [], openBatchesUnavailable: true }).textContent).toContain("Could not check for earlier open batches");
    expect(mount({ openBatches: [] }).textContent).not.toContain("Could not check for earlier open batches");
  });

  it("never offers a different disinfectant", () => {
    const host = mount();
    type(host, "disinfectant_name", "Synthetic Gel");
    type(host, "concentration", "1:10");
    expect(offers(host)).toEqual([]);
  });

  it("never offers the same disinfectant at a different concentration", () => {
    const host = mount();
    type(host, "disinfectant_name", "Synthetic Spray");
    type(host, "concentration", "1:5");
    expect(offers(host)).toEqual([]);
  });

  it("submits the previous batch only when the practitioner ticks it", async () => {
    action.fn.mockResolvedValue({ ok: true });
    const host = mount();
    type(host, "date_prepared", "2026-12-17");
    type(host, "disinfectant_name", "Synthetic Spray");
    type(host, "concentration", "1:10");
    const form = host.querySelector("form")!;
    await act(async () => form.requestSubmit());
    expect((action.fn.mock.calls[0][0] as FormData).getAll("discard_previous_id")).toEqual([]);

    type(host, "date_prepared", "2026-12-17");
    type(host, "disinfectant_name", "Synthetic Spray");
    type(host, "concentration", "1:10");
    await act(async () => offers(host)[0].click());
    await act(async () => form.requestSubmit());
    expect((action.fn.mock.calls[1][0] as FormData).getAll("discard_previous_id")).toEqual(["prev-spray"]);
  });

  it("shows a warning when the new batch saved but the earlier one was not marked", async () => {
    action.fn.mockResolvedValue({ ok: true, warning: "The new batch was saved, but the earlier batch was not marked discarded." });
    const host = mount();
    type(host, "date_prepared", "2026-12-17");
    type(host, "disinfectant_name", "Synthetic Spray");
    await act(async () => host.querySelector("form")!.requestSubmit());
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(action.fn).toHaveBeenCalledTimes(1);
    expect(host.textContent).toMatch(/earlier batch was not marked discarded/);
  });
});

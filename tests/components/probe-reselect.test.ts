// @vitest-environment jsdom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProbePicker } from "@/components/probe-picker";
import { ProbeReselectNotice } from "@/components/probe-reselect-notice";
import { buildProbeLotOptions } from "@/lib/record-keeping/probe-lot-inventory";
import { PROBE_OPTIONS } from "@/lib/probes";

const probe = PROBE_OPTIONS[0];

function render(node: React.ReactElement) {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(node);
  return el;
}

describe("ProbePicker: Reselect this probe | Change | Clear", () => {
  it("shows the three compact actions in that order when a probe is selected", () => {
    const el = render(h(ProbePicker, { value: probe.key, onChange: vi.fn(), onReselect: vi.fn() }));
    const labels = Array.from(el.querySelectorAll("button"), (b) => b.textContent);
    expect(labels).toEqual(["Reselect this probe", "Change", "Clear"]);
    expect(el.querySelector('[data-testid="probe-reselect"]')).not.toBeNull();
  });

  it("keeps Change | Clear alone where reselect is not offered", () => {
    const el = render(h(ProbePicker, { value: probe.key, onChange: vi.fn() }));
    expect(Array.from(el.querySelectorAll("button"), (b) => b.textContent)).toEqual(["Change", "Clear"]);
  });

  it("offers no reselect before a probe is chosen", () => {
    const el = render(h(ProbePicker, { value: "", onChange: vi.fn(), onReselect: vi.fn() }));
    expect(el.querySelector('[data-testid="probe-reselect"]')).toBeNull();
  });
});

describe("ProbeReselectNotice", () => {
  const options = buildProbeLotOptions(
    [
      { id: "cur", probeKey: probe.key, lotNumber: "SYN-CUR", itemDescription: "", manufacturerName: null, expiryDate: "2027-01-31", dateDiscarded: null },
    ],
    "2026-12-17",
  );

  it("explains an ineligible lot inline and lists eligible lots as buttons", () => {
    const el = render(
      h(ProbeReselectNotice, {
        result: { kind: "ineligible", reason: "expired", lotNumber: "SYN-OLD", since: "2026-11-30", alternatives: options },
        onChooseLot: vi.fn(),
      }),
    );
    const status = el.querySelector('[data-testid="probe-reselect-notice"]')!;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toContain("Lot SYN-OLD expired on 2026-11-30, so it was not selected.");
    const choice = el.querySelector('[data-testid="probe-reselect-lot-cur"]')!;
    expect(choice.tagName).toBe("BUTTON");
    expect(choice.textContent).toContain("SYN-CUR");
    expect(el.querySelector("dialog, [role=dialog], a")).toBeNull();
  });

  it("confirms the same lot without any choice", () => {
    const el = render(h(ProbeReselectNotice, { result: { kind: "same-lot", option: options[0] }, onChooseLot: vi.fn() }));
    expect(el.textContent).toBe("New probe from the same lot, SYN-CUR.");
    expect(el.querySelector("button")).toBeNull();
  });
});

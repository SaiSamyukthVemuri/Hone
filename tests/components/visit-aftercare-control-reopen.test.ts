// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ setVisitAftercareAction: vi.fn(), sendPostcareEmailAction: vi.fn() }));

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { VisitAftercareControl } = await import("@/components/appointment/visit-aftercare-control");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BASE = { source: "studio" as const, skipped: false, autoSend: true, editable: true };

describe("reopening the visit aftercare editor", () => {
  it("starts from the aftercare the visit uses now, not text removed since the page loaded", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(VisitAftercareControl, { appointmentId: "a1", view: { ...BASE, source: "visit" as const, aftercareText: "Removed visit text.", visitText: "Removed visit text." } })));
    act(() => root.render(createElement(VisitAftercareControl, { appointmentId: "a1", view: { ...BASE, aftercareText: "Studio care.", visitText: null } })));
    const edit = [...host.querySelectorAll("button")].find((b) => b.textContent === "Edit for this visit")!;
    act(() => edit.click());
    expect(host.querySelector("textarea")!.value).toBe("Studio care.");
    act(() => root.unmount());
    host.remove();
  });
});

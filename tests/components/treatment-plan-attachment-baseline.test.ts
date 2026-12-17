// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { createElement, act } from "react";
import { TreatmentPlanAttachment } from "@/components/treatment-plan-attachment";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The shown plan can be missing (not found or not loaded) while the visit still
// stores a plan id. The stale-check baseline must be the stored id.
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = host = null; });

describe("treatment plan on a visit: the stale-check baseline", () => {
  it("sends the stored plan id even when no plan is shown", async () => {
    const attach = vi.fn<(fd: FormData) => Promise<{ ok: true }>>(async () => ({ ok: true }));
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () => root!.render(createElement(TreatmentPlanAttachment, {
      sessionId: "s1",
      clientId: "c1",
      attachedPlan: null,
      storedPlanId: "stored-plan",
      activePlans: [{ id: "p2", name: "Plan two" }],
      attachAction: attach,
      detachAction: vi.fn(),
    } as never)));
    const btn = Array.from(host.querySelectorAll("button")).find((b) => /attach|add|link/i.test(b.textContent ?? ""));
    await act(async () => void btn!.click());
    const fd = attach.mock.calls[0][0];
    expect([fd.get("plan_id"), fd.get("expected_plan_id")]).toEqual(["p2", "stored-plan"]);
  });
});

// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ markAppointmentCompleteAction: vi.fn(), markAppointmentNoShowAction: vi.fn() }));

import { AppointmentLifecycleActions } from "@/app/(app)/calendar/AppointmentLifecycleActions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PAGE = readFileSync("app/(app)/calendar/[id]/page.tsx", "utf8");
const past = new Date(Date.now() - 2 * 3_600_000).toISOString();
const ended = new Date(Date.now() - 3_600_000).toISOString();

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const labels = () => [...host.querySelectorAll("button")].map(b => b.textContent);
const render = (completeHere: boolean) => act(async () => root.render(h(AppointmentLifecycleActions, {
  appointmentId: "appt", status: "confirmed", startsAt: past, endsAt: ended, completeHere,
})));

describe("Calendar offers one way to complete a visit", () => {
  it("drops Mark completed from Outcome when the Payment section completes the visit, keeping Mark no-show", async () => {
    await render(false);
    expect(labels()).not.toContain("Mark completed");
    expect(labels()).toContain("Mark no-show");
  });

  it("keeps Mark completed for a viewer who has no Payment section", async () => {
    await render(true);
    expect(labels()).toContain("Mark completed");
  });

  it("the page completes from Outcome only when it renders no owner Payment section", () => {
    expect(PAGE).toMatch(/<AppointmentLifecycleActions[\s\S]*?completeHere=\{!isOwner\}/);
  });
});

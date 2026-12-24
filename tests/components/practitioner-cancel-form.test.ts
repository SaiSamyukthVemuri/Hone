// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ action: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: h.replace, refresh: vi.fn() }) }));
vi.mock("@/app/(app)/calendar/actions", () => ({ cancelAppointmentAction: h.action }));

import { PractitionerCancelForm } from "@/app/(app)/calendar/PractitionerCancelForm";
import { CancelledNotice } from "@/app/(app)/calendar/CancelledNotice";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  h.replace.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function cancelThroughDialog() {
  await act(async () => root.render(createElement(PractitionerCancelForm, { appointmentId: "a-1" })));
  await act(async () => { (host.querySelector('button[type="submit"]') as HTMLElement).click(); });
  await act(async () => { (document.querySelector('[data-testid="confirm-dialog-confirm"]') as HTMLElement).click(); });
}

describe("the result of a staff cancellation", () => {
  it("carries a failed client email to the appointment page", async () => {
    h.action.mockResolvedValue({ ok: true, clientEmail: "unconfirmed" });
    await cancelThroughDialog();
    expect(h.replace).toHaveBeenCalledWith(expect.stringContaining("cancelled=1&client_email=unconfirmed"));
  });

  it("says only that it was cancelled when the email went", async () => {
    h.action.mockResolvedValue({ ok: true });
    await cancelThroughDialog();
    expect(h.replace).toHaveBeenCalledWith(expect.not.stringContaining("client_email"));
  });

  it("reads plainly in both cases", () => {
    expect(renderToStaticMarkup(createElement(CancelledNotice, { clientEmailUnconfirmed: true }))).toContain("the email to the client was not confirmed");
    const ok = renderToStaticMarkup(createElement(CancelledNotice, { clientEmailUnconfirmed: false }));
    expect(ok).toContain("Appointment cancelled.");
    expect(ok).not.toContain("not confirmed");
  });
});

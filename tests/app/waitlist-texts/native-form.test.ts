// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { WAITLIST_SMS_RECONSENT_SENDER_FIELD, WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD } from "@/lib/waitlist/sms-reconsent-copy";

const steps = vi.hoisted(() => ({ start: vi.fn(), confirm: vi.fn(), emailOnly: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/rate-limit/public", () => ({ limitTokenRoute: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/waitlist/mobile-verification-flow", () => ({
  runStartMobileVerification: vi.fn(),
  runCheckMobileVerification: vi.fn(),
}));
vi.mock("@/lib/waitlist/sms-reconsent", () => ({
  requestWaitlistReconsentCode: steps.start,
  confirmWaitlistReconsentCode: steps.confirm,
  chooseWaitlistEmailOnly: steps.emailOnly,
}));

import { WaitlistTextsForm } from "@/app/waitlist-texts/[token]/WaitlistTextsForm";

test("the waitlist forms retain the agreed sender through a code retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const studioName = "Example Studio";
  const shownSender = "(604) 555-0101";
  const senderProof = "original-render-proof";
  const render = async (senderNumber: string | null, proof = senderProof) => act(async () => root.render(createElement(WaitlistTextsForm, {
    token: "waitlist-token",
    ready: senderNumber ? { studioName, senderNumber, senderProof: proof, lastFour: "9999" } : null,
  })));
  const submit = async (intent: string) => {
    const form = host.querySelector<HTMLInputElement>(`input[name='intent'][value='${intent}']`)!.form!;
    await act(async () => form.querySelector("button")!.click());
  };

  try {
    steps.start.mockResolvedValueOnce({ ok: true });
    steps.confirm.mockResolvedValueOnce({ ok: false, reason: "failed" }).mockResolvedValueOnce({ ok: true });
    await render(shownSender);
    host.querySelector<HTMLInputElement>("[name='waitlist_sms_reconsent_checkbox']")!.checked = true;
    const request = host.querySelector<HTMLFormElement>("#waitlist-texts-agree")!;
    expect(new FormData(request).get(WAITLIST_SMS_RECONSENT_SENDER_FIELD)).toBe(shownSender);
    expect(new FormData(request).get(WAITLIST_SMS_RECONSENT_SENDER_PROOF_FIELD)).toBe(senderProof);
    await submit("request");
    expect(steps.start).toHaveBeenCalledWith(expect.anything(), "waitlist-token", expect.objectContaining({ ticked: true, renderedSender: shownSender, senderProof }));

    await render("(416) 555-0102", "different-render-proof");
    host.querySelector<HTMLInputElement>("[name='code']")!.value = "111111";
    await submit("confirm");
    expect(host.querySelector("[role='alert']")?.textContent).toContain("Nothing was changed");
    host.querySelector<HTMLInputElement>("[name='code']")!.value = "222222";
    await submit("confirm");
    expect(steps.confirm.mock.calls.map((call) => call[2])).toEqual([
      expect.objectContaining({ renderedSender: shownSender, senderProof, code: "111111" }),
      expect.objectContaining({ renderedSender: shownSender, senderProof, code: "222222" }),
    ]);

    await render(null);
    const confirmation = host.querySelector("[data-testid='waitlist-texts-done']")?.textContent;
    expect(confirmation).toContain(shownSender);
    expect(confirmation).toContain("We saved your waitlist text preference");
    expect(confirmation).toContain("To resume after opting out, text START to this number.");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

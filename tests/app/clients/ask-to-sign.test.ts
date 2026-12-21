import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  practitioner: { id: "p1", role: "owner", active: true },
  request: vi.fn(),
  admin: vi.fn(() => ({})),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: h.practitioner, studio: { id: "s1", name: "Studio" } }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: h.admin }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/send-appointment", () => ({ sendEmailSafely: vi.fn() }));
vi.mock("@/lib/intake/queries", () => ({ generateIntakeLinkUrl: vi.fn(), stampIntakeLinkIssued: vi.fn() }));
vi.mock("@/lib/rate-limit/public", () => ({ limitPractitionerClientEmail: vi.fn() }));
vi.mock("@/lib/consent/consent-request-email", async (orig) => ({
  ...(await orig<typeof import("@/lib/consent/consent-request-email")>()),
  requestConsentSignatures: h.request,
}));

import { consentRequestEmailEnabled } from "@/lib/consent/consent-request-gate";
import { askClientToSignAction } from "@/app/(app)/clients/[id]/consent-request-actions";
import { ConsentSignaturesCard } from "@/components/consent-signatures-card";

const form = (clientId = "c1") => {
  const fd = new FormData();
  fd.set("client_id", clientId);
  return fd;
};

beforeEach(() => {
  vi.unstubAllEnvs();
  h.practitioner = { id: "p1", role: "owner", active: true };
  h.request.mockReset();
  h.admin.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("the ask-to-sign switch is off by default", () => {
  it("is on only for exactly the string true", () => {
    expect(consentRequestEmailEnabled()).toBe(false);
    for (const v of ["", "TRUE", "1", "yes", " true", "false"]) {
      vi.stubEnv("HONE_CONSENT_REQUEST_EMAIL_ENABLED", v);
      expect(consentRequestEmailEnabled(), JSON.stringify(v)).toBe(false);
    }
    vi.stubEnv("HONE_CONSENT_REQUEST_EMAIL_ENABLED", "true");
    expect(consentRequestEmailEnabled()).toBe(true);
  });
});

describe("askClientToSignAction", () => {
  it("refuses while the switch is off, before any service-role client exists", async () => {
    expect(await askClientToSignAction(form())).toEqual({ ok: false, error: "Asking clients to sign by email is not turned on." });
    expect(h.admin).not.toHaveBeenCalled();
    expect(h.request).not.toHaveBeenCalled();
  });

  it("refuses a practitioner and an inactive owner, before any service-role client exists", async () => {
    vi.stubEnv("HONE_CONSENT_REQUEST_EMAIL_ENABLED", "true");
    for (const p of [{ id: "p2", role: "practitioner", active: true }, { id: "p3", role: "owner", active: false }]) {
      h.practitioner = p;
      expect(await askClientToSignAction(form())).toEqual({ ok: false, error: "Only the studio owner can ask a client to sign." });
    }
    expect(h.admin).not.toHaveBeenCalled();
    expect(h.request).not.toHaveBeenCalled();
  });

  it("passes the server-derived studio, never one from the form", async () => {
    vi.stubEnv("HONE_CONSENT_REQUEST_EMAIL_ENABLED", "true");
    h.request.mockResolvedValue({ outcome: "sent", link: "portal", formCount: 2, leftOut: 0 });
    const fd = form("c9");
    fd.set("studio_id", "attacker-studio");
    const r = await askClientToSignAction(fd);
    expect(r).toEqual({ ok: true, message: "Email sent with a link to their client portal (2 forms to sign)." });
    expect(h.request.mock.calls[0][0]).toEqual({ studioId: "s1", clientId: "c9", actor: { role: "owner", active: true } });
  });

  it("tells staff when the email leaves out a form that link cannot present", async () => {
    vi.stubEnv("HONE_CONSENT_REQUEST_EMAIL_ENABLED", "true");
    h.request.mockResolvedValue({ outcome: "sent", link: "portal", formCount: 1, leftOut: 1 });
    const r = await askClientToSignAction(form());
    expect(r).toEqual({ ok: true, message: "Email sent with a link to their client portal (1 form to sign). 1 other form can't be signed from that link yet, so the email leaves it out." });
  });

  it("tells staff why nothing was sent when the email has nowhere to link", async () => {
    vi.stubEnv("HONE_CONSENT_REQUEST_EMAIL_ENABLED", "true");
    h.request.mockResolvedValue({ outcome: "no_link" });
    const r = await askClientToSignAction(form());
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/no open intake and the client portal is off/);
  });
});

describe("the consent card shows Ask to sign only when it applies", () => {
  const T = { id: "t1", title: "Treatment consent", form_type: "treatment_consent" as const, version: 2, is_live: true };
  const render = (props: Partial<Parameters<typeof ConsentSignaturesCard>[0]>) =>
    renderToStaticMarkup(createElement(ConsentSignaturesCard, {
      clientName: "Robin", activeTemplates: [T], latestSignatures: [], timeZone: "UTC", ...props,
    }));

  it("shows the button when a form needs attention and the viewer may ask", () => {
    expect(render({ askToSignClientId: "c1" })).toContain("Ask to sign");
  });

  it("hides it without permission, when nothing needs attention, or when the forms could not be read", () => {
    expect(render({})).not.toContain("Ask to sign");
    expect(render({ askToSignClientId: "c1", activeTemplates: [] })).not.toContain("Ask to sign");
    expect(render({ askToSignClientId: "c1", unavailable: true })).not.toContain("Ask to sign");
    expect(render({
      askToSignClientId: "c1",
      latestSignatures: [{ template_id: "t1", template_version: 2, signed_at: "2031-01-01T00:00:00Z", signature_name: "R", response: null } as never],
    })).not.toContain("Ask to sign");
  });

  it("never shows it for a draft template that is not live", () => {
    expect(render({ askToSignClientId: "c1", activeTemplates: [{ ...T, is_live: false }] })).not.toContain("Ask to sign");
  });

  it("does not count card authorization as needing a signature", () => {
    expect(render({ askToSignClientId: "c1", activeTemplates: [{ ...T, id: "card", form_type: "card_authorization" as never }] })).not.toContain("Ask to sign");
  });
});

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import {
  InvitationOutcomeNotice,
  type SubmittedInvitation,
} from "@/components/waitlist/invite-outcome-boundary";
import {
  INDETERMINATE_ADMISSION_COPY,
  INVITATION_DELIVERY_COPY,
  invitationNoticeFor,
  invitationRefusalCopy,
} from "@/lib/waitlist/invite-to-book-contract";
const submittedFor = (
  notice: ReturnType<typeof invitationNoticeFor>,
  entryName = "Sarah",
  entryId = "entry-1",
): SubmittedInvitation => ({ entryId, entryName, notice });
const html = (notice: ReturnType<typeof invitationNoticeFor> | null) =>
  renderToStaticMarkup(
    createElement(InvitationOutcomeNotice, {
      submitted: notice ? submittedFor(notice) : null,
    }),
  );
describe("the four distinctions stay apart", () => {
  it("committed + accepted — an invitation exists AND the provider took custody", () => {
    const n = invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "accepted" });
    expect(n.tone).toBe("success");
    expect(n.invitationExists).toBe(true);
    expect(n.message).toBe(INVITATION_DELIVERY_COPY.accepted);
  });
  it("committed + refused — the invitation EXISTS, the email did not go", () => {
    const n = invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "refused" });
    expect(n.invitationExists, "a committed invitation was reported as uncreated").toBe(true);
    expect(n.tone).not.toBe("success");
    expect(n.message).toBe(INVITATION_DELIVERY_COPY.refused);
  });
  it("committed + unknown — exists, custody undetermined, claims NEITHER", () => {
    const n = invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "unknown" });
    expect(n.invitationExists).toBe(true);
    expect(n.tone).not.toBe("success");
    expect(n.message).toBe(INVITATION_DELIVERY_COPY.unknown);
  });
  it("refused — nothing was created", () => {
    const n = invitationNoticeFor({ state: "refused", code: "already_invited" });
    expect(n.invitationExists).toBe(false);
    expect(n.tone).toBe("error");
    expect(n.message).toBe(invitationRefusalCopy("already_invited"));
    expect(n.message).toMatch(/No invitation was created/);
  });
  it("indeterminate — never 'failed', never a bare retry", () => {
    const n = invitationNoticeFor({ state: "indeterminate", code: "unavailable" });
    expect(n.message).toBe(INDETERMINATE_ADMISSION_COPY);
    expect(n.tone).not.toBe("error");
    expect(n.message).not.toMatch(/failed/i);
    expect(n.message).toMatch(/Check the waitlist/);
  });
  it("the three committed cases are MUTUALLY DISTINGUISHABLE", () => {
    const messages = (["accepted", "refused", "unknown"] as const).map(
      (delivery) =>
        invitationNoticeFor({ state: "committed", expiresAt: "x", delivery }).message,
    );
    expect(new Set(messages).size, "two committed cases read identically").toBe(3);
  });
});
describe("the forbidden claims are absent", () => {
  it("never describes provider acceptance as delivered or read", () => {
    const accepted = invitationNoticeFor({
      state: "committed", expiresAt: "x", delivery: "accepted",
    }).message;
    expect(accepted).not.toMatch(/\b(delivered|received|read|opened)\b/i);
    expect(accepted).toMatch(/accepted for delivery/i);
  });
  it("never calls a committed invitation uncreated when the email failed", () => {
    for (const delivery of ["refused", "unknown"] as const) {
      const m = invitationNoticeFor({ state: "committed", expiresAt: "x", delivery }).message;
      expect(m, delivery).toMatch(/Invitation created/i);
      expect(m, delivery).not.toMatch(/No invitation was created/i);
    }
  });
  it("does not infer delivery success where evidence is absent", () => {
    const notAccepted = [
      invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "unknown" }),
      invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "refused" }),
      invitationNoticeFor({ state: "indeterminate", code: "unavailable" }),
      invitationNoticeFor(null, "malformed_submission"),
    ];
    for (const n of notAccepted) {
      expect(n.message).not.toBe(INVITATION_DELIVERY_COPY.accepted);
      expect(n.tone).not.toBe("success");
    }
  });
});
describe("a submission the boundary would not forward", () => {
  it("says nothing was created, and points at the form", () => {
    const n = invitationNoticeFor(null, "malformed_submission");
    expect(n.invitationExists).toBe(false);
    expect(n.tone).toBe("error");
    expect(n.message).toMatch(/No invitation was created/);
    expect(n.message).toMatch(/form was incomplete/);
  });
});
describe("rendered output", () => {
  it("renders nothing before a submission — no premature claim", () => {
    expect(html(null)).toBe("");
  });
  it("announces the result politely, carrying tone and existence for the surface", () => {
    const markup = html(
      invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "refused" }),
    );
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain('data-tone="warning"');
    expect(markup).toContain('data-invitation-exists="true"');
    expect(markup).toContain(INVITATION_DELIVERY_COPY.refused);
  });
  it("every outcome renders a visible message", () => {
    const all = [
      invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "accepted" }),
      invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "refused" }),
      invitationNoticeFor({ state: "committed", expiresAt: "x", delivery: "unknown" }),
      invitationNoticeFor({ state: "refused", code: "not_owner" }),
      invitationNoticeFor({ state: "indeterminate", code: "unavailable" }),
      invitationNoticeFor(null, "malformed_submission"),
    ];
    for (const n of all) {
      const markup = html(n);
      expect(markup).toContain('data-testid="invite-outcome"');
      expect(markup.length).toBeGreaterThan(n.message.length);
    }
  });
});
import { readFileSync } from "node:fs";
import path from "node:path";
const ROOT = path.resolve(__dirname, "../../..");
const code = (rel: string) =>
  readFileSync(path.join(ROOT, rel), "utf8")
    .replace(/\/\/.*$/gm, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
const COMPOSER = code("components/waitlist/invite-composer.tsx");
const PAGE = code("app/(app)/settings/waitlist/page.tsx");
const ACTIONS = code("app/(app)/settings/waitlist/invite-actions.ts");
const BOUNDARY = code("components/waitlist/invite-outcome-boundary.tsx");

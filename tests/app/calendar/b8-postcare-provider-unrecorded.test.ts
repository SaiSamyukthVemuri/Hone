import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  POSTCARE_ERROR_PREFIX,
  POSTCARE_ERROR_SUFFIX,
  POSTCARE_SENT_NOTICE,
  POSTCARE_UNRECORDED_NOTICE,
  PostcareSendFooter,
  PostcareSendOutcomeNotice,
  classifyPostcareSendResult,
  postcareAutoCloses,
  postcareConfirmAvailable,
  runPostcareSend,
  type PostcareSendOutcome,
} from "@/app/(app)/calendar/postcare-send-presenter";

const UNRECORDED_ERROR =
  "The email provider accepted the message, but Hone could not record the send status. Refresh before trying again.";

const unrecordedResult = () =>
  ({
    ok: false as const,
    code: "provider_sent_status_unrecorded" as const,
    error: UNRECORDED_ERROR,
  });

function renderNotice(outcome: PostcareSendOutcome): string {
  return renderToStaticMarkup(
    createElement(PostcareSendOutcomeNotice, { outcome }),
  );
}

function renderFooter(
  outcome: PostcareSendOutcome,
  over: Partial<{ pending: boolean; canConfirm: boolean; isResend: boolean }> = {},
): string {
  return renderToStaticMarkup(
    createElement(PostcareSendFooter, {
      outcome,
      pending: over.pending ?? false,
      canConfirm: over.canConfirm ?? true,
      isResend: over.isResend ?? false,
      onCancel: () => undefined,
      onConfirm: () => undefined,
    }),
  );
}

describe("U1 — provider accepted, settlement unrecorded: the controller", () => {
  it("classifies it as its own outcome — never success, never a plain error", async () => {
    const send = vi.fn().mockResolvedValue(unrecordedResult());
    const refresh = vi.fn();

    const outcome = await runPostcareSend({ send, refresh }, new FormData());

    expect(outcome.kind).toBe("provider_unrecorded");
    expect(outcome.kind).not.toBe("sent");
    expect(outcome.kind).not.toBe("error");
  });

  it("calls the action EXACTLY ONCE and never retries", async () => {
    const send = vi.fn().mockResolvedValue(unrecordedResult());
    const refresh = vi.fn();

    await runPostcareSend({ send, refresh }, new FormData());

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("refreshes, so the fresh server-rendered claim state becomes visible", async () => {
    const send = vi.fn().mockResolvedValue(unrecordedResult());
    const refresh = vi.fn();

    await runPostcareSend({ send, refresh }, new FormData());

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("an ORDINARY failure is still an ordinary failure, and does not refresh", async () => {
    const send = vi
      .fn()
      .mockResolvedValue({ ok: false, error: "Appointment not found." });
    const refresh = vi.fn();

    const outcome = await runPostcareSend({ send, refresh }, new FormData());

    expect(outcome.kind).toBe("error");
    expect(refresh).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a real success is still a real success, and refreshes", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true });
    const refresh = vi.fn();

    const outcome = await runPostcareSend({ send, refresh }, new FormData());

    expect(outcome.kind).toBe("sent");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not auto-close — the practitioner is being asked to act", async () => {
    expect(postcareAutoCloses({ kind: "provider_unrecorded", message: "x" })).toBe(
      false,
    );
    expect(postcareAutoCloses({ kind: "sent" })).toBe(true);
  });
});

describe("U2 — provider accepted, settlement unrecorded: rendered copy", () => {
  const outcome = classifyPostcareSendResult(unrecordedResult());
  const html = renderNotice(outcome);

  it("renders the provider-accepted / unrecorded explanation", () => {
    expect(html).toContain("provider accepted");
    expect(html).toMatch(/could not confirm and record its send status/i);
    expect(html).toMatch(/refresh/i);
  });

  it("does NOT render the generic 'Could not send' copy", () => {
    expect(html).not.toContain(POSTCARE_ERROR_PREFIX);
    expect(html).not.toMatch(/could not send/i);
  });

  it("does NOT render 'Try again' or any other resend nudge", () => {
    expect(html).not.toMatch(/try again/i);
    expect(html).not.toMatch(/resend now/i);
    expect(html).not.toMatch(/send again now/i);
  });

  it("does NOT render the ordinary green 'Postcare sent' confirmation", () => {
    expect(html).not.toContain(POSTCARE_SENT_NOTICE);
    expect(html).not.toMatch(/postcare sent/i);
    expect(html).not.toMatch(/emerald/);
  });

  it("claims no delivery, receipt or open", () => {
    expect(html).not.toMatch(/\b(delivered|received|will receive|opened)\b/i);
  });

  it("is announced as an alert, not as a completed status", () => {
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('role="status"');
  });
});

describe("U3 — no enabled Confirm send/resend while the state is displayed", () => {
  it("withdraws the confirm button entirely for first send AND resend", () => {
    for (const isResend of [false, true]) {
      const html = renderFooter(
        { kind: "provider_unrecorded", message: UNRECORDED_ERROR },
        { isResend, canConfirm: true },
      );
      expect(html).not.toContain('data-testid="postcare-confirm"');
      expect(html).not.toMatch(/Confirm resend/);
      expect(html).not.toMatch(/Send postcare/);
      expect(html).not.toMatch(/<button(?![^>]*disabled)[^>]*>(?:Send|Confirm)/);
      expect(html).toContain('data-testid="postcare-cancel"');
      expect(html).toContain(">Close</button>");
    }
  });

  it("the same footer DOES offer confirm in the ordinary states", () => {
    for (const outcome of [
      { kind: "idle" } as const,
      { kind: "error" as const, message: "boom" },
    ]) {
      const html = renderFooter(outcome);
      expect(html).toContain('data-testid="postcare-confirm"');
      expect(html).toContain(">Send postcare</button>");
    }
    expect(postcareConfirmAvailable({ kind: "idle" })).toBe(true);
    expect(postcareConfirmAvailable({ kind: "error", message: "x" })).toBe(true);
    expect(
      postcareConfirmAvailable({ kind: "provider_unrecorded", message: "x" }),
    ).toBe(false);
    expect(postcareConfirmAvailable({ kind: "sent" })).toBe(false);
  });
});

describe("U4 — successful send copy is provider handoff, not delivery", () => {
  const html = renderNotice({ kind: "sent" });

  it("says the email was handed to the provider", () => {
    expect(POSTCARE_SENT_NOTICE).toBe(
      "Postcare was sent to the email provider. This window will close automatically.",
    );
    expect(html).toContain("sent to the email provider");
  });

  it("never claims delivery, receipt, reading, or a delivery window", () => {
    expect(html).not.toMatch(/\b(delivered|received|will receive|opened|read)\b/i);
    expect(html).not.toMatch(/within a minute/i);
  });
});

describe("U5 — ordinary failures keep their existing copy", () => {
  it("still renders 'Could not send. … Try again …'", () => {
    const html = renderNotice({
      kind: "error",
      message: "This client has no email on file.",
    });
    expect(html).toContain(POSTCARE_ERROR_PREFIX);
    expect(html).toContain("This client has no email on file.");
    expect(html).toContain(POSTCARE_ERROR_SUFFIX);
    expect(html).toContain("client’s email");
  });

  it("idle renders nothing at all", () => {
    expect(renderNotice({ kind: "idle" })).toBe("");
  });
});

describe("U6 — PostcareSendButton composes the presenter", () => {
  it("holds no second outcome model of its own", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(
      join(__dirname, "../../../app/(app)/calendar/PostcareSendButton.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/justSent/);
    expect(src).not.toMatch(/setError\(/);
    expect(src).toMatch(/runPostcareSend\(/);
    expect(src).toMatch(/<PostcareSendOutcomeNotice/);
    expect(src).toMatch(/<PostcareSendFooter/);
    expect(src).toMatch(/send: sendPostcareEmailAction/);
    expect(src).toMatch(/refresh: \(\) => router\.refresh\(\)/);
  });
});

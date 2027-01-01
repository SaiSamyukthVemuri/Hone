// SMS-03 test fixture. Route suites written against the legacy email claim (claimEmailSendOutcome / recordEmailResult)
// keep their spies and assertions: the generation-aware email claim is routed to those mocked legacy functions, and the
// pre-send currency check answers "current". The generation semantics themselves are pinned by the SMS-03 database suite
// and tests/lib/reminders/appointment-reminder-claim.test.ts. The SMS channel always uses the real implementation.
import type * as ClaimModule from "@/lib/reminders/appointment-reminder-claim";

type Claim = typeof ClaimModule;

// What the adapter answers to the email pre-send currency check. A suite may set it per test and must reset it.
export const emailCurrency: { answer: "current" | "superseded" | "unavailable" } = { answer: "current" };

export const emailHandoff: { answer: "current" | "superseded" | "unavailable"; uncertain: boolean | undefined } = {
  answer: "current", uncertain: undefined,
};

export async function legacyEmailClaimAdapter(importOriginal: () => Promise<Claim>): Promise<Claim> {
  const actual = await importOriginal();
  const email = await import("@/lib/email/send-appointment");
  return {
    ...actual,
    claimAppointmentReminder: async (admin, input) => {
      if (input.channel !== "email") return actual.claimAppointmentReminder(admin, input);
      const outcome = await email.claimEmailSendOutcome(admin, input.appointmentId, input.kind);
      if (outcome === "unavailable") return { result: "unavailable" };
      if (outcome !== "claimed") return { result: "not_claimed" };
      return {
        result: "claimed",
        claim: {
          appointmentId: input.appointmentId, channel: "email", kind: input.kind,
          startsAtIso: "", startsAt: new Date(Number.NaN), generation: 0, claimToken: "legacy-adapter",
        },
      };
    },
    reminderClaimIsCurrent: async (admin, claim) =>
      claim.channel === "email" ? emailCurrency.answer : actual.reminderClaimIsCurrent(admin, claim),
    beginReminderHandoff: async (admin, claim, target) =>
      claim.channel === "email" ? emailHandoff.answer : actual.beginReminderHandoff(admin, claim, target),
    recordAppointmentReminder: async (admin, claim, success, handoff) => {
      if (claim.channel !== "email") return actual.recordAppointmentReminder(admin, claim, success, handoff);
      emailHandoff.uncertain = handoff?.uncertain;
      return email.recordEmailResult(admin, claim.appointmentId, claim.kind, success);
    },
  };
}

// A claim token as the database would send it (timestamptz text with microseconds).
export const SYNTHETIC_CLAIM_TOKEN = "2026-10-09 16:00:00.123456+00";

// A row of claim_appointment_reminder_v2 for an rpc-level fake: a claimed row carries the generation and claim token.
export function claimRowV2(row: { result: string; starts_at?: string | null }): Record<string, unknown> {
  return row.result === "claimed" ? { generation: 1, claim_token: SYNTHETIC_CLAIM_TOKEN, ...row } : { ...row };
}

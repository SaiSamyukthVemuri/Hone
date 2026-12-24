import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  sent: new Map<string, string>(),
  delivered: [] as Array<{ subject: string }>,
  loseReply: false,
  inFlight: false,
}));
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@example.test>",
  getResendTransport: () => ({
    emails: {
      send: (payload: { subject: string }, options?: { idempotencyKey?: string }) => {
        const key = options?.idempotencyKey;
        const body = JSON.stringify(payload);
        if (provider.inFlight) {
          return Promise.resolve({ data: null, error: { statusCode: 409, name: "concurrent_idempotent_requests" } });
        }
        if (key && provider.sent.has(key)) {
          return Promise.resolve(
            provider.sent.get(key) === body
              ? { data: { id: "first" }, error: null }
              : { data: null, error: { statusCode: 409, name: "invalid_idempotent_request" } },
          );
        }
        if (key) provider.sent.set(key, body);
        provider.delivered.push(payload);
        return provider.loseReply ? new Promise(() => undefined) : Promise.resolve({ data: { id: "first" }, error: null });
      },
    },
  }),
}));

vi.mock("@/lib/email/render/published-snapshot", () => ({
  readPublishedSnapshot: async () => ({ activated: false, version: null, content: null, branding: null, override: null, logoUrl: null }),
}));

import {
  send24hReminderToClient,
  send2hReminderToClient,
  sendEmailSafely,
  sendIntakeReminderToClient,
} from "@/lib/email/send-appointment";
import type { Appointment, Studio } from "@/lib/types/database";

const APPT = "00000000-0000-4000-8000-0000000000a1";
const START = "2027-01-10T19:30:00.000Z";
const MOVED = "2027-01-11T19:30:00.000Z";
const studio = { id: "s1", name: "Sample Studio", slug: "sample", timezone: "America/Toronto", owner_email: "o@example.test" } as unknown as Studio;

const reminder = (startsAt: string, treatmentTimeLine: string | null = null) => ({
  appointment: { id: APPT, client_id: "c1", starts_at: startsAt, ends_at: startsAt, duration_minutes: 30 } as unknown as Appointment,
  service: null,
  studio,
  practitionerDisplayName: null,
  clientName: "Jordan Sample",
  clientEmail: "jordan@example.test",
  cancellationUrl: "https://hone.care/cancel/x",
  rescheduleUrl: null,
  treatmentTimeLine,
  intakeUrl: null,
});
const intake = (kind: "24h" | "2h", startsAt: string) =>
  sendIntakeReminderToClient({
    kind,
    appointmentId: APPT,
    clientEmail: "jordan@example.test",
    studioName: "Sample Studio",
    studioContact: {} as never,
    startsAt: new Date(startsAt),
    endsAt: new Date(startsAt),
    durationMinutes: 30,
    serviceName: null,
    practitionerName: null,
    timezone: "America/Toronto",
    intakeUrl: "https://hone.care/intake/x",
  });

const SENDERS: Array<[string, (startsAt: string) => ReturnType<typeof send24hReminderToClient>]> = [
  ["24h reminder", (s) => send24hReminderToClient(reminder(s))],
  ["2h reminder", (s) => send2hReminderToClient(reminder(s))],
  ["24h intake reminder", (s) => intake("24h", s)],
  ["2h intake reminder", (s) => intake("2h", s)],
];

beforeEach(() => {
  vi.useFakeTimers();
  provider.sent.clear();
  provider.delivered = [];
  provider.loseReply = false;
  provider.inFlight = false;
});
afterEach(() => {
  vi.useRealTimers();
});

async function timeOutOnce(send: () => Promise<unknown>) {
  provider.loseReply = true;
  const pending = send();
  await vi.advanceTimersByTimeAsync(20_000);
  provider.loseReply = false;
  return pending;
}

describe.each(SENDERS)("%s retried after a lost reply", (_name, send) => {
  it("reaches the client once for the same start", async () => {
    expect(await timeOutOnce(() => send(START))).toEqual({ ok: false, error: "timeout", retryable: true });
    expect((await send("2027-01-10T14:30:00-05:00")).ok).toBe(true);
    expect(provider.delivered).toHaveLength(1);
  });

  it("goes out again for a moved appointment", async () => {
    await send(START);
    expect((await send(MOVED)).ok).toBe(true);
    expect(provider.delivered).toHaveLength(2);
  });
});

describe("a retry whose content changed", () => {
  it("counts as already sent and is not delivered twice", async () => {
    await timeOutOnce(() => send24hReminderToClient(reminder(START)));
    expect(await send24hReminderToClient(reminder(START, "You have had 2 hours of treatment."))).toEqual({ ok: true, alreadySent: true });
    expect(provider.delivered).toHaveLength(1);
  });

  it("stays retryable while the first request is still in flight", async () => {
    provider.inFlight = true;
    expect(await send24hReminderToClient(reminder(START))).toEqual({ ok: false, error: "provider_unavailable", retryable: true });
  });
});

it("keeps the 24h, 2h and intake reminders of one start apart", async () => {
  for (const [, send] of SENDERS) expect((await send(START)).ok).toBe(true);
  expect(provider.delivered).toHaveLength(4);
});

it("reads the same refusal as a failure for a send that gave no key", async () => {
  provider.inFlight = true;
  expect(await sendEmailSafely({ to: "a@example.test", subject: "s", html: "h", text: "t" })).toEqual({ ok: false, error: "provider_rejected", retryable: false });
});

it("sends nothing when the appointment moved while the email was being prepared", async () => {
  const moved = { stillCurrent: async () => false };
  expect((await send24hReminderToClient({ ...reminder(START), ...moved })).ok).toBe(false);
  expect((await send2hReminderToClient({ ...reminder(START), ...moved })).ok).toBe(false);
  expect(provider.delivered).toHaveLength(0);
});

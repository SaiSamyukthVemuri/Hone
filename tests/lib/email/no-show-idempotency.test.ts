import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as unknown[][]);
vi.mock("@/lib/email/client", () => ({
  FROM_ADDRESS: "Hone <hello@example.test>",
  getResendTransport: () => ({
    emails: {
      send: async (...args: unknown[]) => {
        calls.push(args);
        return { data: { id: "msg_test" }, error: null };
      },
    },
  }),
}));

import { sendEmailSafely, sendNoShowFollowupToClient } from "@/lib/email/send-appointment";
import type { Studio } from "@/lib/types/database";

const APPT = "00000000-0000-4000-8000-0000000000a1";

beforeEach(() => {
  calls.length = 0;
});

describe("missed-appointment email idempotency", () => {
  it("sends with a provider idempotency key tied to the appointment", async () => {
    const result = await sendNoShowFollowupToClient({
      appointmentId: APPT,
      clientName: "Jordan Sample",
      clientEmail: "jordan@example.test",
      studio: { id: "s1", name: "Sample Studio", slug: "sample-studio" } as unknown as Studio,
      rebookUrl: null,
    });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ idempotencyKey: `no-show:${APPT}` });
  });

  it("leaves every other send with a single argument, as before", async () => {
    await sendEmailSafely({ to: "a@example.test", subject: "s", html: "<p>h</p>", text: "t" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(1);
  });
});

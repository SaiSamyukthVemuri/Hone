import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: vi.fn(() => {
    throw new Error("admin client unavailable in unit test");
  }),
}));
import { recordOpsAlert } from "@/lib/ops/alerts";
import { createAdminClient } from "@/lib/supabase/admin-server";

const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const HELPER_PATH = path.resolve(
  __dirname,
  "../../../lib/notifications/practitioner-notifications.ts",
);
const SOURCE = readFileSync(HELPER_PATH, "utf8");

describe("helper module imports + boundary", () => {
  it('first non-comment line is `import "server-only";`', () => {
    const stripped = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(
      /^\s*\/\/.*$/gm,
      "",
    );
    expect(stripped).toMatch(/^\s*import "server-only";/);
  });

  it("does NOT import the RLS-side createClient (writes bypass RLS deliberately)", () => {
    expect(SOURCE).not.toMatch(/from "@\/lib\/supabase\/server"/);
  });
});

describe("helper enforces the never-throws contract", () => {
  it("logs structured stderr lines for the insert-failed and threw branches", () => {
    expect(SOURCE).toMatch(/practitioner_notification_insert_failed/);
    expect(SOURCE).toMatch(/practitioner_notification_insert_threw/);
  });

  it("does NOT throw or return a Promise from the public helper signature", () => {
    expect(SOURCE).toMatch(
      /export function recordPractitionerNotification\([^)]*\): void \{/,
    );
  });
});

describe("event_type allowlist", () => {
  it("declares ALLOWED_EVENT_TYPES with the v1 set", () => {
    expect(SOURCE).toMatch(
      /ALLOWED_EVENT_TYPES[\s\S]*?Set[\s\S]*?"new_booking"[\s\S]*?"appointment_cancelled"[\s\S]*?"appointment_rescheduled"/,
    );
  });

  it("includes intake_submitted in the allowlist", () => {
    expect(SOURCE).toMatch(
      /ALLOWED_EVENT_TYPES[\s\S]*?"intake_submitted"[\s\S]*?\]\)/,
    );
  });
});

describe("runtime: invalid event type is swallowed deterministically", () => {
  afterEach(() => vi.clearAllMocks());

  const invalidInput = {
    studioId: "00000000-0000-0000-0000-000000000000",
    practitionerId: null,
    eventType: "not_a_real_event_type" as unknown as
      | "new_booking"
      | "appointment_cancelled"
      | "appointment_rescheduled",
    title: "test",
    body: null,
    appointmentId: null,
    clientId: null,
    href: null,
  } as const;

  it("returns void synchronously and does not throw", async () => {
    const mod = await import("@/lib/notifications/practitioner-notifications");
    let result: unknown = "sentinel";
    let threw = false;
    try {
      result = mod.recordPractitionerNotification(invalidInput);
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    expect(result).toBeUndefined();
    await flushAsync();
  });

  it("logs the misuse via the ops-alert path, then settles with no dangling work", async () => {
    const mod = await import("@/lib/notifications/practitioner-notifications");
    mod.recordPractitionerNotification(invalidInput);
    await flushAsync();
    expect(vi.mocked(recordOpsAlert)).toHaveBeenCalledTimes(1);
    const call = vi.mocked(recordOpsAlert).mock.calls[0][0];
    expect(call.event).toBe("practitioner_notification_invalid_event_type");
    expect(call.severity).toBe("warning");
  });

  it("does NOT attempt a notification insert on the invalid-event path", async () => {
    const mod = await import("@/lib/notifications/practitioner-notifications");
    mod.recordPractitionerNotification(invalidInput);
    await flushAsync();
    expect(vi.mocked(createAdminClient)).not.toHaveBeenCalled();
  });

  it("a VALID event still returns void and its fire-and-forget insert failure is swallowed", async () => {
    const mod = await import("@/lib/notifications/practitioner-notifications");
    let threw = false;
    try {
      mod.recordPractitionerNotification({ ...invalidInput, eventType: "new_booking" });
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    await flushAsync();
    expect(vi.mocked(createAdminClient)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recordOpsAlert)).toHaveBeenCalled();
    const events = vi
      .mocked(recordOpsAlert)
      .mock.calls.map((c) => c[0].event);
    expect(events).toContain("practitioner_notification_insert_threw");
  });
});

const REPO_ROOT = path.resolve(__dirname, "../../..");
function read(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

describe("public booking action calls the helper after appointment insert", () => {
  const ACTIONS = read("app/book/[slug]/actions.ts");

  it("calls the helper with eventType: 'new_booking'", () => {
    expect(ACTIONS).toMatch(/eventType:\s*"new_booking"/);
  });

  it("the call appears AFTER the appointment is created (createdId is in scope)", () => {
    const insertIdx = ACTIONS.indexOf('"create_public_appointment"');
    const helperIdx = ACTIONS.indexOf("recordPractitionerNotification({");
    expect(insertIdx).toBeGreaterThan(-1);
    expect(helperIdx).toBeGreaterThan(-1);
    expect(helperIdx).toBeGreaterThan(insertIdx);
  });
});

describe("public cancel action calls the helper after the cancel RPC succeeds", () => {
  const ACTIONS = read("app/cancel/[token]/actions.ts");
  const CANCEL_BELL = read("lib/notifications/appointment-cancel-notification.ts");

  it("the writer records eventType: 'appointment_cancelled' through the helper", () => {
    expect(CANCEL_BELL).toMatch(/eventType:\s*"appointment_cancelled"/);
    expect(CANCEL_BELL).toMatch(/import \{ recordPractitionerNotificationAndWait \} from "@\/lib\/notifications\/practitioner-notifications"/);
  });

  it("the call appears AFTER the public_cancel_appointment_with_token RPC", () => {
    const rpcIdx = ACTIONS.indexOf('"public_cancel_appointment_with_token"');
    const helperIdx = ACTIONS.indexOf("recordAppointmentCancelNotifications(admin");
    expect(rpcIdx).toBeGreaterThan(-1);
    expect(helperIdx).toBeGreaterThan(-1);
    expect(helperIdx).toBeGreaterThan(rpcIdx);
  });

  it("the writer awaits the insert (awaitable variant) and never the detached recorder", () => {
    expect(CANCEL_BELL).toMatch(/await recordPractitionerNotificationAndWait\(/);
    expect(CANCEL_BELL).not.toMatch(/\brecordPractitionerNotification\(/);
    expect(ACTIONS).not.toMatch(/await recordPractitionerNotification\(/);
  });
});

describe("public reschedule action calls the helper after the reschedule RPC succeeds", () => {
  const ACTIONS = read("app/reschedule/[token]/actions.ts");

  it("calls the helper with eventType: 'appointment_rescheduled'", () => {
    expect(ACTIONS).toMatch(/eventType:\s*"appointment_rescheduled"/);
  });

  it("the call appears AFTER the reschedule_appointment_v2 command", () => {
    const rpcIdx = ACTIONS.indexOf('"reschedule_appointment_v2"');
    const helperIdx = ACTIONS.indexOf("recordPractitionerNotification({");
    expect(rpcIdx).toBeGreaterThan(-1);
    expect(helperIdx).toBeGreaterThan(-1);
    expect(helperIdx).toBeGreaterThan(rpcIdx);
  });

  it("uses the practitioner id returned by the command", () => {
    expect(ACTIONS).toMatch(/practitionerId:\s*assignedPractitionerId/);
    expect(ACTIONS).toContain("row.practitioner_id");
  });
});

describe("notification bodies do not include tokens or secrets", () => {
  function extractCalls(rel: string): string {
    const text = read(rel);
    const matches = text.match(
      /recordPractitionerNotification\(\{[\s\S]*?\}\);/g,
    );
    return (matches ?? []).join("\n---\n");
  }

  const bookingCall = extractCalls("app/book/[slug]/actions.ts");
  const rescheduleCall = extractCalls("app/reschedule/[token]/actions.ts");

  it("public booking call body does not include tokens or Stripe ids", () => {
    expect(bookingCall).not.toMatch(
      /appointmentToken|cancellation_token|newToken|stripe_payment|client_secret/,
    );
  });

  it("public reschedule call body does not include tokens or Stripe ids", () => {
    expect(rescheduleCall).not.toMatch(
      /newToken|cancellation_token|stripe_payment|client_secret/,
    );
  });
});

describe("practitioner-side calendar booking does NOT call the helper", () => {
  const CALENDAR = read("app/(app)/calendar/actions.ts");
  it("no recordPractitionerNotification call in calendar/actions.ts", () => {
    expect(CALENDAR).not.toMatch(/recordPractitionerNotification\(/);
  });
});

describe("notification page + action use the authenticated RLS client", () => {
  const PAGE = read("app/(app)/notifications/page.tsx");
  const ACTIONS = read("app/(app)/notifications/actions.ts");

  it("page imports createClient from @/lib/supabase/server (RLS)", () => {
    expect(PAGE).toMatch(/from "@\/lib\/supabase\/server"/);
    expect(PAGE).not.toMatch(/admin-server|createAdminClient/);
  });

  it("page reads scoped to the authenticated studio.id", () => {
    expect(PAGE).toMatch(/\.eq\("studio_id", studio\.id\)/);
  });

  it("mark-all-read action uses createClient (RLS) and scopes by studio.id", () => {
    expect(ACTIONS).toMatch(/from "@\/lib\/supabase\/server"/);
    expect(ACTIONS).not.toMatch(/admin-server|createAdminClient/);
    expect(ACTIONS).toMatch(/\.eq\("studio_id", studio\.id\)/);
    expect(ACTIONS).toMatch(/\.is\("read_at", null\)/);
  });
});

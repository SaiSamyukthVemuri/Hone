import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ insertError: null as { code: string } | null, inserts: 0, emails: 0 }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({
      insert: () => {
        h.inserts += 1;
        return Promise.resolve({ error: h.insertError });
      },
    }),
  }),
}));
vi.mock("@/lib/ops/alert-email", () => ({
  notifyCriticalOpsAlert: () => {
    h.emails += 1;
    return Promise.resolve();
  },
}));

import { claimOpsAlertOnce, recordOpsAlertDurably } from "@/lib/ops/alerts";

const alert = {
  severity: "critical" as const,
  event: "sms_active_studio_not_allowlisted",
  message: "synthetic",
  studioId: null,
  safeDetails: { studio_id: "a1111111-1111-4111-8111-111111111111" },
};

beforeEach(() => {
  h.insertError = null;
  h.inserts = 0;
  h.emails = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("claimOpsAlertOnce: the insert is the claim (0513), and only the winner emails", () => {
  it("the winning insert is claimed and sends one critical email", async () => {
    expect(await claimOpsAlertOnce(alert)).toBe("claimed");
    expect([h.inserts, h.emails]).toEqual([1, 1]);
  });

  it("a unique violation (23505) is already claimed and sends no email", async () => {
    h.insertError = { code: "23505" };
    expect(await claimOpsAlertOnce(alert)).toBe("already_claimed");
    expect([h.inserts, h.emails]).toEqual([1, 0]);
  });

  it("any other insert failure is unrecorded and sends no email, so a broken table cannot repeat the email on every send", async () => {
    h.insertError = { code: "08006" };
    expect(await claimOpsAlertOnce(alert)).toBe("unrecorded");
    expect(h.emails).toBe(0);
  });

  it("control: recordOpsAlertDurably still emails a critical alert whose insert failed", async () => {
    h.insertError = { code: "23505" };
    expect(await recordOpsAlertDurably(alert)).toBe(false);
    expect(h.emails).toBe(1);
  });
});

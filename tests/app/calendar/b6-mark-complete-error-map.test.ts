import { describe, it, expect, vi, beforeEach } from "vitest";

const rpcError: { value: { message: string; code?: string } | null } = { value: null };

vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "prac-1", role: "owner", active: true },
    studio: { id: "studio-1", timezone: "America/Toronto" },
  }),
}));

vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async () => ({ error: rpcError.value }),
  }),
}));

import { markAppointmentCompleteAction } from "@/app/(app)/calendar/actions";

function fd(): FormData {
  const f = new FormData();
  f.set("appointment_id", "11111111-1111-1111-1111-111111111111");
  return f;
}

async function errorFor(message: string): Promise<string> {
  rpcError.value = { message, code: "P0002" };
  const res = await markAppointmentCompleteAction(fd());
  expect(res.ok).toBe(false);
  return res.ok === false ? res.error : "";
}

beforeEach(() => {
  rpcError.value = null;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("B6 — the completion error map matches what 0175 actually raises", () => {
  it("maps 0175's refusal to start-time copy, never end-time copy", async () => {
    const err = await errorFor("appointment has not started yet");
    expect(err).toBe("This appointment hasn't started yet.");
    expect(err).not.toMatch(/ended/i);
  });

  it("still recognises the PRE-0175 refusal, for deployment/rollback skew", async () => {
    const err = await errorFor("appointment has not yet ended");
    expect(err).toBe("This appointment hasn't ended yet.");
  });

  it("keeps the not-confirmed mapping", async () => {
    const err = await errorFor("appointment is not confirmed (current: cancelled)");
    expect(err).toBe("Only confirmed appointments can be marked complete.");
  });

  it("falls back to the safe generic message for anything unrecognised", async () => {
    const err = await errorFor("some unexpected database condition");
    expect(err).toBe("Could not mark this appointment complete.");
  });

  it("never leaks raw database text to the UI", async () => {
    const raw =
      'duplicate key value violates unique constraint "appointments_pkey" DETAIL: Key (id)=(x) exists.';
    const err = await errorFor(raw);
    expect(err).toBe("Could not mark this appointment complete.");
    expect(err).not.toContain("constraint");
    expect(err).not.toContain("DETAIL");
  });
});

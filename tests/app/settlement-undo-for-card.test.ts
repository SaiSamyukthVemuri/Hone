import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
import { revalidatePath } from "next/cache";
import { undoSettlementForCardAction } from "@/app/(app)/appointment-settlement-actions";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

// HON-215: an owner undoes a manual outcome picked by mistake so checkout offers the card again.
const whoami = getCurrentPractitionerWithStudio as unknown as Mock;
const client = createClient as unknown as Mock;
const STUDIO = "0b5f3c1e-7a2d-4c8e-9f10-2a3b4c5d6e7f";
const SETTLEMENT = "2d7f5e30-9c4f-4ea0-b132-4c5d6e7f8091";
let rpc: Mock;

beforeEach(() => {
  whoami.mockResolvedValue({ practitioner: { id: "prac-1", role: "owner" }, studio: { id: STUDIO } });
  rpc = vi.fn();
  client.mockResolvedValue({ rpc });
});
afterEach(() => {
  vi.clearAllMocks();
});

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}
const VALID = { settlement_id: SETTLEMENT, reason: "Tapped e-transfer by mistake; client pays by card" };

describe("undoSettlementForCardAction", () => {
  it("calls the owner-only undo command with the record the owner saw, the trimmed reason and the deployment mode", async () => {
    rpc.mockResolvedValue({ data: [{ result: "undone", settlement_id: SETTLEMENT, retired_at: "2026-12-10T00:00:00Z" }], error: null });
    const r = await undoSettlementForCardAction(form({ ...VALID, reason: `  ${VALID.reason}  ` }));
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("undo_appointment_settlement_for_card", {
      p_studio_id: STUDIO,
      p_expected_settlement_id: SETTLEMENT,
      p_reason: VALID.reason,
      p_livemode: true,
    });
    expect(r).toMatchObject({ ok: true, code: "undone", settlementId: SETTLEMENT });
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
  });

  it("refuses a non-owner before any database call", async () => {
    whoami.mockResolvedValue({ practitioner: { id: "prac-2", role: "practitioner" }, studio: { id: STUDIO } });
    const r = await undoSettlementForCardAction(form(VALID));
    expect(rpc).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, code: "not_owner" });
  });

  it.each([
    ["no reason", { settlement_id: SETTLEMENT }],
    ["a blank reason", { settlement_id: SETTLEMENT, reason: "   " }],
    ["a reason over 500 characters", { settlement_id: SETTLEMENT, reason: "x".repeat(501) }],
    ["no record id", { reason: VALID.reason }],
  ])("refuses %s before any database call", async (_label, fields) => {
    const r = await undoSettlementForCardAction(form(fields as Record<string, string>));
    expect(rpc).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("reports a card charge that already succeeded or is in flight, and does not refresh", async () => {
    rpc.mockResolvedValue({ data: [{ result: "card_charge_exists", settlement_id: SETTLEMENT, retired_at: null }], error: null });
    const r = await undoSettlementForCardAction(form(VALID));
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ code: "card_charge_exists" });
    expect(r.message).toMatch(/card charge/i);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a record someone already changed", async () => {
    rpc.mockResolvedValue({ data: [{ result: "stale_target", settlement_id: SETTLEMENT, retired_at: null }], error: null });
    expect(await undoSettlementForCardAction(form(VALID))).toMatchObject({ ok: false, code: "stale_target" });
  });

  it("a database error is unavailable, never success", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "permission denied" } });
    expect(await undoSettlementForCardAction(form(VALID))).toMatchObject({ ok: false, code: "unavailable" });
  });
});

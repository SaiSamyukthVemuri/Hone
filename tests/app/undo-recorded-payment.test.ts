import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => true }));
import { revalidatePath } from "next/cache";
import { undoRecordedPaymentAction } from "@/app/(app)/appointment-settlement-actions";
import { getUndonePayments } from "@/lib/billing/undone-payments";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

const whoami = getCurrentPractitionerWithStudio as unknown as Mock;
const client = createClient as unknown as Mock;
const STUDIO = "0b5f3c1e-7a2d-4c8e-9f10-2a3b4c5d6e7f";
const RECORD = "2d7f5e30-9c4f-4ea0-b132-4c5d6e7f8091";
const VALID = { settlement_id: RECORD, reason: "Recorded as cash by mistake" };
let rpc: Mock;

beforeEach(() => {
  vi.clearAllMocks();
  whoami.mockResolvedValue({ practitioner: { id: "p1", role: "owner" }, studio: { id: STUDIO } });
  rpc = vi.fn();
  client.mockResolvedValue({ rpc });
});
function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}
const answer = (result: string) => rpc.mockResolvedValue({ data: [{ result, settlement_id: RECORD, undone_at: null }], error: null });

describe("undoRecordedPaymentAction", () => {
  it.each(["undone", "already_undone"])("treats %s as done, so a repeated press ends in the same place", async (code) => {
    answer(code);
    expect(await undoRecordedPaymentAction(form({ ...VALID, reason: `  ${VALID.reason} ` }))).toMatchObject({ ok: true, code, settlementId: RECORD });
    expect(rpc.mock.calls).toEqual([["undo_recorded_payment", {
      p_studio_id: STUDIO, p_settlement_id: RECORD, p_reason: VALID.reason, p_livemode: true,
    }]]);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
  });

  it("refuses a practitioner who is not the owner before any database call", async () => {
    whoami.mockResolvedValue({ practitioner: { id: "p2", role: "practitioner" }, studio: { id: STUDIO } });
    expect(await undoRecordedPaymentAction(form(VALID))).toMatchObject({ ok: false, code: "not_owner" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["no reason", { settlement_id: RECORD }],
    ["a blank reason", { settlement_id: RECORD, reason: "  " }],
    ["a reason over 500 characters", { settlement_id: RECORD, reason: "x".repeat(501) }],
  ])("refuses %s before any database call", async (_label, fields) => {
    expect(await undoRecordedPaymentAction(form(fields as Record<string, string>))).toMatchObject({ ok: false, code: "invalid_input" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["card_charge_exists", /card payment/],
    ["split_payment", /visit bill/],
    ["not_a_payment", /not a payment/],
    ["stale_target", /already corrected/],
    ["not_found", /not found/],
  ])("says why %s is refused and refreshes nothing", async (code, words) => {
    answer(code);
    const r = await undoRecordedPaymentAction(form(VALID));
    expect(r).toMatchObject({ ok: false, code });
    expect(r.message).toMatch(words);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("says nothing changed while the migration is not applied yet", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    const r = await undoRecordedPaymentAction(form(VALID));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/not available yet, so nothing was changed/);
  });

  it.each([
    ["a lost answer", () => rpc.mockRejectedValue(new TypeError("fetch failed"))],
    ["a database error", () => rpc.mockResolvedValue({ data: null, error: { code: "57014", message: "cancelled" } })],
    ["an answer it does not know", () => answer("something_new")],
  ])("never claims success or failure after %s", async (_label, arrange) => {
    arrange();
    const r = await undoRecordedPaymentAction(form(VALID));
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/could not confirm/);
  });
});

describe("getUndonePayments", () => {
  function reads(result: unknown) {
    const q: Record<string, Mock> = {};
    for (const m of ["select", "eq", "not"]) q[m] = vi.fn(() => q);
    q.order = vi.fn(async () => result);
    client.mockResolvedValue({ from: vi.fn(() => q) });
  }
  it("returns what was undone, by whom, when and why", async () => {
    reads({ error: null, data: [{
      id: RECORD, method: "paid_cash", amount_cents: 4500, recorded_at: "2026-12-01T10:00:00Z", superseded_at: "2026-12-02T10:00:00Z",
      retire_reason: "Wrong method", undone_by: { display_name: "Owner" },
    }] });
    expect(await getUndonePayments(STUDIO, "visit", true)).toEqual({ ok: true, records: [{
      id: RECORD, method: "paid_cash", amountCents: 4500, recordedAt: "2026-12-01T10:00:00Z", undoneAt: "2026-12-02T10:00:00Z",
      undoneBy: "Owner", reason: "Wrong method",
    }] });
  });
  it.each(["42703", "PGRST200"])("is empty while the migration is not applied (%s)", async (code) => {
    reads({ data: null, error: { code } });
    expect(await getUndonePayments(STUDIO, "visit", true)).toEqual({ ok: true, records: [] });
  });
  it("does not pass a failed read off as no history", async () => {
    reads({ data: null, error: { code: "57014" } });
    expect(await getUndonePayments(STUDIO, "visit", true)).toEqual({ ok: false });
  });
  it("reads nothing for someone who is not the owner", async () => {
    expect(await getUndonePayments(STUDIO, "visit", false)).toEqual({ ok: true, records: [] });
    expect(client).not.toHaveBeenCalled();
  });
});

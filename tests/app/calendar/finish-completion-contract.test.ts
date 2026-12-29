import { afterEach } from "vitest";
import { commandRace, replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
const APPT = "aaaaaaaa-0000-4000-8000-000000000001";
const STUDIO = "bbbbbbbb-0000-4000-8000-000000000002";
const PRACT = "cccccccc-0000-4000-8000-000000000003";
const CLAIM_TOKEN = "2026-08-10T15:04:05.123+00:00";
const h = vi.hoisted(() => ({
  rpcs: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  tables: [] as string[],
  mode: "manual" as string,
  sendPostcare: vi.fn(),
  revalidate: vi.fn(),
}));
function row() {
  return {
    id: APPT,
    status: "completed",
    starts_at: "2026-08-10T12:00:00.000Z",
    postcare_email_sent_at: null,
    postcare_email_send_attempts: 0,
    client: { name: "Client", email: "c@example.com" },
    service: { name: "Electrolysis", modality: "electrolysis" },
    studio: {
      id: STUDIO,
      name: "Studio",
      owner_email: "o@example.com",
      timezone: "America/Toronto",
      postcare_delivery_mode: h.mode,
      postcare_aftercare_text: "Ice the area.",
      postcare_warning_signs_text: null,
      postcare_product_recommendations_text: null,
      postcare_review_url: null,
      postcare_review_prompt_text: null,
      postcare_contact_email: null,
    },
    practitioner: { display_name: "Prac" },
  };
}
vi.mock("next/cache", () => ({ revalidatePath: h.revalidate }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: () => { throw new Error("no RLS client in this path"); } }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: PRACT, active: true, role: "owner" },
    studio: { id: STUDIO },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      h.tables.push(table);
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.maybeSingle = async () => ({ data: row(), error: null });
      q.update = () => { throw new Error("Finish must not write any table directly"); };
      q.insert = () => { throw new Error("Finish must not write any table directly"); };
      return q;
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === "claim_postcare_send") await gate?.arrive();
      h.rpcs.push({ fn, args });
      if (fn === "claim_postcare_send" && h.rpcs.filter(c => c.fn === fn).length > 1) {
        return { data: [{ result: "already_claimed" }], error: null };
      }
      if (fn === "claim_postcare_send") return { data: [{ result: "claimed", claimed_at: CLAIM_TOKEN, send_attempts: 1 }], error: null };
      if (fn === "settle_postcare_send") return { data: [{ result: "settled" }], error: null };
      return { data: null, error: null };
    },
  }),
}));
vi.mock("@/lib/email/send-appointment", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendPostcareToClient: h.sendPostcare,
}));
import { markAppointmentCompleteAction } from "@/app/(app)/calendar/actions";
function form() {
  const fd = new FormData();
  fd.set("appointment_id", APPT);
  return fd;
}
const MONEY = /payment|charge|stripe|refund|fee|settlement/i;
beforeEach(() => {
  h.rpcs.length = 0;
  h.tables.length = 0;
  h.mode = "manual";
  h.sendPostcare.mockReset();
  h.sendPostcare.mockResolvedValue({ ok: true });
  h.revalidate.mockReset();
});
describe("Finish appointment writes completion only (manual studio)", () => {
  it("completes through the one command and touches NOTHING else: no postcare, no payment, no charge", async () => {
    h.mode = "manual";
    const result = await markAppointmentCompleteAction(form());
    expect(result).toEqual({ ok: true });
    expect(h.rpcs).toEqual([
      { fn: "mark_appointment_complete", args: { p_appointment_id: APPT, p_studio_id: STUDIO, p_practitioner_id: PRACT } },
    ]);
    expect(h.sendPostcare).not.toHaveBeenCalled();
    expect(h.rpcs.some((c) => /postcare/.test(c.fn))).toBe(false);
    expect(h.rpcs.filter((c) => MONEY.test(c.fn))).toEqual([]);
    expect(h.tables.filter((t) => MONEY.test(t))).toEqual([]);
  });
});
describe("Finish appointment in an opted-in studio (auto_on_complete)", () => {
  it("completes, then sends postcare exactly once (claim, provider, settle), and still takes no payment", async () => {
    h.mode = "auto_on_complete";
    const result = await markAppointmentCompleteAction(form());
    expect(result).toEqual({ ok: true });
    expect(h.rpcs.map((c) => c.fn)).toEqual(["mark_appointment_complete", "claim_postcare_send", "settle_postcare_send"]);
    expect(h.sendPostcare).toHaveBeenCalledTimes(1);
    expect(h.rpcs.filter((c) => MONEY.test(c.fn))).toEqual([]);
    expect(h.tables.filter((t) => MONEY.test(t))).toEqual([]);
  });
});

let gate: ReturnType<typeof commandRace> | undefined;
afterEach(() => { gate = undefined; });
it("[seed 7007] competing completions with one postcare claim settle a single delivery", async () => {
  const race = gate = commandRace();
  h.mode = "auto_on_complete";
  const pair = await replayPair(() => race.invoke(() => markAppointmentCompleteAction(form())));
  expect(pair).toEqual([{ ok: true }, { ok: true }]);
  expect(h.rpcs.filter(c => c.fn === "mark_appointment_complete")).toHaveLength(2);
  expect(h.rpcs.filter(c => c.fn === "claim_postcare_send")).toHaveLength(2);
  expect(h.sendPostcare).toHaveBeenCalledTimes(1);
  expect(h.rpcs.filter(c => c.fn === "settle_postcare_send")).toHaveLength(1);
  expect(h.rpcs.filter(c => MONEY.test(c.fn))).toEqual([]);
});

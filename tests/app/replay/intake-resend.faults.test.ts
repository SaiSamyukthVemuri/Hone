import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { requestIntakeUpdateAction, startAssistedIntakeAction, resendIntakeEmailAction } from "@/app/(app)/clients/[id]/intake/actions";
import { verifyIntakeToken } from "@/lib/intake/tokens";

const studio = { id: "studio", name: "Synthetic" };
const client = { id: "client", email: "client@example.test" };
const intake = { id: "intake", status: "in_progress", intake_link_send_count: 0 };
const issues = new Map<string, { id: string; issued_at: string; digest: string | null }>();
const effects = new Map<string, string>();
const receipts = new Map<string, { issued_at: string; digest: string; settled: boolean }>();
let existingAssisted: string | null = null;
let loseResponse = false;
let loseSettlement = false;
const send = vi.fn(async (payload: unknown, options?: { idempotencyKey: string }) => {
  const key = options?.idempotencyKey ?? crypto.randomUUID();
  const body = JSON.stringify(payload);
  if (effects.has(key) && effects.get(key) !== body) throw Error("payload conflict");
  effects.set(key, body);
  if (loseResponse) { loseResponse = false; throw Error("lost reply"); }
  return { data: { id: "receipt" }, error: null };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => ({ emails: { send } }), FROM_ADDRESS: "test@example.test" }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ studio, practitioner: { id: "actor", active: true } }) }));
vi.mock("@/lib/rate-limit/public", () => ({ limitPractitionerClientEmail: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => db }));

const db = {
  from(table: string) {
    let lookingForOpen = false;
    return {
      insert() {
        const id = crypto.randomUUID();
        issues.set(id, { id, issued_at: new Date().toISOString(), digest: null });
        return { select: () => ({ single: async () => ({ data: { id } }) }) };
      },
      order() { lookingForOpen = true; return this; }, limit() { return this; },
      select() { return this; }, eq() { return this; }, is() { return this; },
      maybeSingle: async () => ({ data: lookingForOpen ? existingAssisted && { id: existingAssisted } : table === "clients" ? client : table === "studios" ? studio : intake }),
      update(patch: object) { Object.assign(intake, patch); return this; },
    };
  },
  async rpc(fn: string, args: Record<string, string>) {
    expect(JSON.stringify(args)).not.toMatch(/@|\/intake\//);
    const key = args.p_request_id;
    if (fn === "issue_staff_intake_once") {
      const prior = issues.get(key);
      if (prior?.id === "already-open" && !existingAssisted) return { error: { code: "HN409" } };
      const row = prior ?? { id: existingAssisted ?? crypto.randomUUID(), issued_at: new Date().toISOString(), digest: args.p_email_digest };
      if (row.digest !== args.p_email_digest) return { error: { code: "HN409" } };
      issues.set(key, row);
      return { data: row };
    }
    if (fn === "reserve_intake_resend") {
      const row = receipts.get(key) ?? { issued_at: args.p_issued_at, digest: args.p_payload_digest, settled: false };
      receipts.set(key, row);
      return { data: { ...row, expired: Date.now() - Date.parse(row.issued_at) >= 72_000_000 } };
    }
    expect(fn).toBe("settle_intake_resend");
    const row = receipts.get(key)!;
    expect(args.p_payload_digest).toBe(row.digest);
    if (loseSettlement) { loseSettlement = false; return { error: { code: "57014" } }; }
    if (!row.settled) intake.intake_link_send_count++;
    row.settled = true;
    return { data: true };
  },
};

function invoke(seed = 6501) {
  const form = new FormData();
  form.set("client_id", client.id);
  form.set("intake_id", intake.id);
  form.set("submission_id", String(seed));
  return resendIntakeEmailAction(form);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 9, 1) + 6501 });
  vi.stubEnv("INTAKE_SIGNING_SECRET", "synthetic-intake-test-fixture-only");
  client.email = "client@example.test";
  intake.intake_link_send_count = 0;
  existingAssisted = null;
  loseResponse = loseSettlement = false;
  issues.clear(); effects.clear(); receipts.clear(); send.mockClear();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it("[seed 6501] simultaneous intake resends and a replay send and count once, a new intent sends again", async () => {
  const [a, b] = await replayPair(() => invoke());
  expect(a.ok).toBe(true);
  expect(b).toEqual(a);
  expect(effects.size).toBe(1);
  expect(intake.intake_link_send_count).toBe(1);
  const calls = send.mock.calls.length;
  vi.advanceTimersByTime(3_600_000);
  expect(await invoke()).toEqual(a);
  expect(send).toHaveBeenCalledTimes(calls);
  expect((await invoke(6502)).ok).toBe(true);
  expect(effects.size).toBe(2);
  expect(intake.intake_link_send_count).toBe(2);
});

it.each(["provider response", "database settlement"])("[seed 6501] recovers a lost %s with the original URL and one send", async fault => {
  const issued = Date.now();
  loseResponse = fault === "provider response";
  loseSettlement = !loseResponse;
  expect((await invoke()).ok).toBe(false);
  expect(effects.size).toBe(1);
  expect(intake.intake_link_send_count).toBe(0);
  vi.advanceTimersByTime(3_600_000);
  const result = await invoke();
  if (!result.ok) throw Error(result.error);
  expect(verifyIntakeToken(result.intakeUrl.split("/").at(-1)!)).toMatchObject({
    ok: true, expires_at: new Date(issued + 14 * 86400_000),
  });
  expect(effects.size).toBe(1);
  expect(intake.intake_link_send_count).toBe(1);
  expect([...receipts.values()][0].settled).toBe(true);
});

it("[seed 6501] refuses changed recipient and holds ambiguous sends beyond the provider retry window", async () => {
  loseResponse = true;
  expect((await invoke()).ok).toBe(false);
  client.email = "other@example.test";
  expect((await invoke()).ok).toBe(false);
  client.email = "client@example.test";
  vi.advanceTimersByTime(25 * 3_600_000);
  expect((await invoke()).ok).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
  expect(intake.intake_link_send_count).toBe(0);
  expect(effects.size).toBe(1);
});

function staffForm(key: string) {
  const data = new FormData();
  data.set("client_id", client.id);
  data.set("send_email", "true");
  data.set("submission_id", key);
  return data;
}

it("[seed 6502] a new intake and its initial email each survive replay exactly once", async () => {
  const issue = () => requestIntakeUpdateAction(staffForm("6502"));
  const [a,b] = await replayPair(issue);
  expect(issues.size).toBe(1);
  expect(a).toMatchObject({ ok: true, emailSent: true });
  expect(b).toEqual(a);
  vi.setSystemTime(Date.now() + 3_600_000);
  expect(await issue()).toEqual(a);
  expect(effects.size).toBe(1);
  expect(intake.intake_link_send_count).toBe(1);
  client.email = "other@example.test";
  expect(await issue()).toMatchObject({ ok: false });
  expect(await requestIntakeUpdateAction(staffForm(""))).toMatchObject({ ok: false });
  expect(issues.size).toBe(1);
  expect(await requestIntakeUpdateAction(staffForm("different"))).toMatchObject({ ok: true });
  expect(issues.size).toBe(2);
  expect(effects.size).toBe(2);
});

it("[seed 6503] simultaneous assisted starts after empty reads open one form without sending email", async () => {
  const [a,b] = await replayPair(() => startAssistedIntakeAction(staffForm("6503")));
  expect(issues.size).toBe(1);
  expect(a).toMatchObject({ ok: true, intakeId: expect.any(String) });
  expect(b).toEqual(a);
  expect(send).not.toHaveBeenCalled();
});

it.each(["provider response", "database settlement"])("[seed 6504] initial send recovers a lost %s after one hour", async fault => {
  const issue = () => requestIntakeUpdateAction(staffForm("6504"));
  loseResponse = fault === "provider response";
  loseSettlement = !loseResponse;
  expect(await issue()).toMatchObject({ ok: false });
  expect(effects.size).toBe(1);
  expect(intake.intake_link_send_count).toBe(0);
  vi.advanceTimersByTime(3_600_000);
  expect(await issue()).toMatchObject({ ok: true, emailSent: true });
  expect(issues.size).toBe(1);
  expect(effects.size).toBe(1);
  expect(intake.intake_link_send_count).toBe(1);
  expect([...receipts.values()].map(row => row.settled)).toEqual([true]);
});

it("[seed 6505] retry after the resumed intake was submitted cannot create a replacement", async () => {
  existingAssisted = "already-open";
  const issue = () => startAssistedIntakeAction(staffForm("6505"));
  expect(await issue()).toEqual({ ok: true, intakeId: existingAssisted });
  existingAssisted = null;
  vi.advanceTimersByTime(3_600_000);
  expect(await issue()).toMatchObject({ ok: false });
  expect([...issues.values()].map(row => row.id)).toEqual(["already-open"]);
  expect(send).not.toHaveBeenCalled();
});

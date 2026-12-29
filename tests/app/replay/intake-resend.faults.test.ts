import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { resendIntakeEmailAction } from "@/app/(app)/clients/[id]/intake/actions";
import { verifyIntakeToken } from "@/lib/intake/tokens";

const studio = { id: "studio", name: "Synthetic" };
const client = { id: "client", email: "client@example.test" };
const intake = { id: "intake", status: "in_progress", intake_link_send_count: 0 };
const effects = new Map<string, string>();
const receipts = new Map<string, { issued_at: string; digest: string; settled: boolean }>();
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
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => ({ emails: { send } }), FROM_ADDRESS: "test@example.test" }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://example.test" }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ studio, practitioner: { id: "actor", active: true } }) }));
vi.mock("@/lib/rate-limit/public", () => ({ limitPractitionerClientEmail: async () => ({ allowed: true }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => db }));

const db = {
  from(table: string) {
    return {
      select() { return this; }, eq() { return this; }, is() { return this; },
      maybeSingle: async () => ({ data: table === "clients" ? client : table === "studios" ? studio : intake }),
      update(patch: object) { Object.assign(intake, patch); return this; },
    };
  },
  async rpc(fn: string, args: Record<string, string>) {
    expect(JSON.stringify(args)).not.toMatch(/@|\/intake\//);
    const key = args.p_request_id;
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
  loseResponse = loseSettlement = false;
  effects.clear(); receipts.clear(); send.mockClear();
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

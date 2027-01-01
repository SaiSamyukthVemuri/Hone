import { describe, expect, it } from "vitest";
import { LEGACY, US_STUDIO_ACCOUNT } from "@/tests/fixtures/twilio-accounts";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  OWNER_READABLE_SENDER_COLUMNS,
  RECOVERY_ROUTE_BY_ERROR_CODE,
  SENDER_STATUSES,
  readOwnStudioSmsSender,
  campaignStatusForSender,
  senderApproval,
  senderTexting,
  type SenderStatus,
  type StudioSmsSenderState,
} from "@/lib/sms/sender-status";
import { PROVIDER_ERROR_CODES } from "@/lib/sms/provider/types";
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
describe("the status vocabulary matches migration 0191, not a restatement", () => {
  const migration = read(
    "supabase/migrations/0191_studio_sms_sender_provisioning.sql",
  );
  it("covers exactly the statuses the latest CHECK constraint allows (0463 adds awaiting_verification)", () => {
    const check = read("supabase/migrations/0463_studio_sms_toll_free_awaiting_verification.sql").match(
      /studio_sms_senders_status_check[\s\S]*?check \(status in \(([\s\S]*?)\)\)/,
    );
    expect(check, "status CHECK not found in 0463").not.toBeNull();
    const fromSql = [...check![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(fromSql.length).toBeGreaterThan(0);
    expect([...fromSql].sort()).toEqual([...SENDER_STATUSES].sort());
  });
  it("reads exactly the columns 0191 grants to `authenticated`", () => {
    const grant = migration.match(
      /grant select \(([\s\S]*?)\) on public\.studio_sms_senders to authenticated;/,
    );
    expect(grant, "column grant not found in 0191").not.toBeNull();
    const granted = grant![1]
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    expect(granted.length).toBe(14);
    expect([...OWNER_READABLE_SENDER_COLUMNS].sort()).toEqual(
      [...granted].sort(),
    );
  });
  it("never names a provider identifier or the claim key", () => {
    for (const forbidden of [
      "messaging_service_sid",
      "phone_number_sid",
      "provisioning_claim_key",
      "provisioning_lease_generation",
      "claimed_phone_number",
    ]) {
      expect(
        OWNER_READABLE_SENDER_COLUMNS as readonly string[],
        `${forbidden} must not be readable by a browser session`,
      ).not.toContain(forbidden);
    }
  });
});
describe("#677 stays load-bearing: provider_configuration_required is not a dead end", () => {
  const adoption = read("lib/sms/adoption.ts");
  it("the collapse this depends on is real, not assumed", () => {
    expect(adoption).toMatch(
      /provider_configuration_required:\s*"provider_resource_mismatch"/,
    );
    expect(adoption).toMatch(
      /number_not_owned_by_account:\s*"provider_resource_mismatch"/,
    );
  });
  it("routes every provider error code the orchestration can store", () => {
    for (const code of PROVIDER_ERROR_CODES) {
      expect(
        RECOVERY_ROUTE_BY_ERROR_CODE[code],
        `${code} has no recovery route`,
      ).toBeDefined();
    }
  });
});
describe("the status type stays aligned with the DB status domain", () => {
  it("SenderStatus accepts only migration statuses", () => {
    const statuses: SenderStatus[] = [...SENDER_STATUSES];
    expect(statuses).toHaveLength(9);
  });
});
describe("a route may not promise more than the orchestration allows (#749 review)", () => {
  const provisioning = read("lib/sms/provisioning.ts");
  it("the vanished number really is non-retryable in the engine", () => {
    expect(provisioning).toMatch(
      /failWith\("number_no_longer_available",\s*false,/,
    );
  });
  it("the finalize CONFLICT really is non-retryable in the engine", () => {
    expect(provisioning).toMatch(
      /finalized === "conflict" \? "finalize_conflict" : "finalize_failed",\s*\n?\s*finalized !== "conflict",/,
    );
  });
});
describe("a failed read is never reported as an absent sender (#749 review)", () => {
  it("the reader returns the two outcomes distinguishably", async () => {
    const chainYielding = (result: unknown) => {
      const chain = {
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => result,
      };
      return { from: () => ({ select: () => ({ eq: () => chain }) }) } as never;
    };
    const failing = chainYielding({ data: null, error: { message: "boom" } });
    const answered = chainYielding({ data: null, error: null });
    expect(await readOwnStudioSmsSender(failing, "s")).toEqual({ ok: false });
    expect(await readOwnStudioSmsSender(answered, "s")).toEqual({
      ok: true,
      sender: null,
    });
  });
});
describe("a released sender is reachable, not filtered away (#749 review)", () => {
  function clientReturning(rows: StudioSmsSenderState[]) {
    const captured: { column?: string; opts?: unknown; limit?: number } = {};
    const chain = {
      order(column: string, opts: unknown) {
        captured.column = column;
        captured.opts = opts;
        return chain;
      },
      limit(n: number) {
        captured.limit = n;
        return chain;
      },
      async maybeSingle() {
        return { data: rows[0] ?? null, error: null };
      },
    };
    return {
      captured,
      client: {
        from: () => ({ select: () => ({ eq: () => chain }) }),
      } as never,
    };
  }
  it("orders so the live row wins and the newest released row is the fallback", async () => {
    const { captured, client } = clientReturning([]);
    await readOwnStudioSmsSender(client, "s");
    expect(captured.column).toBe("released_at");
    expect(captured.opts).toEqual({ ascending: false, nullsFirst: true });
    expect(captured.limit).toBe(1);
  });
  it("does not filter released rows out of the query", () => {
    const src = read("lib/sms/sender-status.ts");
    expect(src).not.toMatch(/\.neq\(\s*"status"\s*,\s*"released"\s*\)/);
  });
});
describe("approved, not merely active", () => {
  it("approval is derived from 0423's answer for this exact number", () => {
    expect(senderApproval({ ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550123" }, "+15555550123")).toBe("approved");
    expect(senderApproval({ ok: false, reason: "no_active_sender" }, "+15555550123")).toBe("pending");
    expect(senderApproval({ ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550999" }, "+15555550123")).toBe("unknown");
    expect(senderApproval({ ok: false, reason: "read_failed" }, "+15555550123")).toBe("unknown");
    expect(senderApproval({ ok: false, reason: "ambiguous_active_sender" }, "+15555550123")).toBe("unknown");
  });
  it("an allowlisted studio still texting from Hone's shared sender is not shown as approved for its own number", () => {
    const shared = { ok: true as const, source: "shared" as const, account: LEGACY, messagingServiceSid: null, senderE164: "+15555550123" };
    expect(senderApproval(shared, "+15555550123")).toBe("pending");
    expect(senderApproval(shared, "+15555550999", "failed")).toBe("rejected");
    expect(senderApproval(shared, null)).toBe("pending");
  });
  it("a recorded FAILED or SUSPENDED campaign is rejected / suspended, not pending", () => {
    const none = { ok: false as const, reason: "no_active_sender" as const };
    expect(senderApproval(none, "+15555550123", "failed")).toBe("rejected");
    expect(senderApproval(none, "+15555550123", "suspended")).toBe("suspended");
    for (const c of ["pending", "in_progress", "none", "unrecognized", null]) expect(senderApproval(none, "+15555550123", c)).toBe("pending");
    expect(senderApproval({ ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550123" }, "+15555550123", "failed")).toBe("approved");
    expect(senderApproval({ ok: false, reason: "read_failed" }, "+15555550123", "failed")).toBe("unknown");
  });
  it("campaignStatusForSender reads only THIS live active sender's binding, for this exact number", () => {
    const sender = { id: "s1", status: "active", phone_number: "+15555550123" };
    const state = (bindings: unknown[], senders: unknown[] = [sender]) => ({ senders, campaign_bindings: bindings });
    expect(campaignStatusForSender(state([{ sender_id: "s1", phone_number: "+15555550123", campaign_status: "failed" }]), "+15555550123")).toBe("failed");
    expect(campaignStatusForSender(state([{ sender_id: "s2", phone_number: "+15555550123", campaign_status: "failed" }]), "+15555550123")).toBeNull();
    expect(campaignStatusForSender(state([{ sender_id: "s1", phone_number: "+15555550999", campaign_status: "failed" }]), "+15555550123")).toBeNull();
    expect(campaignStatusForSender(state([{ sender_id: "s1", phone_number: "+15555550123", campaign_status: "bogus" }]), "+15555550123")).toBeNull();
    expect(campaignStatusForSender(state([], [sender, { ...sender, id: "s9" }]), "+15555550123")).toBeNull();
    for (const bad of [null, "x", { senders: "x" }, { senders: [sender] }]) expect(campaignStatusForSender(bad, "+15555550123")).toBeNull();
  });
  it("no surface says 'Sender active' any more", () => {
    for (const f of ["lib/sms/sender-status.ts", "lib/sms/texting-overview.ts", "app/(app)/settings/integrations/text-messaging/TextingSettingsCard.tsx"]) {
      expect(readFileSync(path.join(process.cwd(), f), "utf8"), f).not.toContain("Sender active");
    }
  });
  it("the page decides what it shows only from facts that carry the lookup's answer for this exact number", () => {
    const page = readFileSync(path.join(process.cwd(), "app/(app)/settings/integrations/text-messaging/page.tsx"), "utf8");
    expect(page).toContain("readTextingFacts({ session, admin, studio })");
    expect(page).toMatch(/const view = textingSetupView\(facts, \{/);
    expect(page).not.toMatch(/\bapproval:|senderApproval|readOwnSenderReading/);
    const facts = readFileSync(path.join(process.cwd(), "lib/sms/texting-overview-read.ts"), "utf8");
    expect(facts).toContain('const held = row && (row.status === "active" || row.status === "awaiting_verification") ? row.phone_number : null;');
    expect(facts).toContain("const reading = await readOwnSenderReading(admin, studio.id, held);");
    const reader = readFileSync(path.join(process.cwd(), "lib/sms/sender-approval-read.ts"), "utf8");
    expect(reader).toContain("resolveStudioSmsSender(admin, studioId)");
    expect(reader).toContain("readStudioSmsPauseState(admin, studioId)");
    expect(reader).toContain('senderApproval(resolution, phoneNumber, evidence, pause === "paused")');
    expect(reader).toContain("isTollFreeNumber(phoneNumber) ? (verification?.status ?? null) : campaignStatusForSender(state, phoneNumber)");
    expect(reader).toContain("isTollFreeNumber(phoneNumber) ? verificationForSender(state, phoneNumber) : null");
    expect(reader).toContain('texting: senderTexting(resolution, pause === "paused", outboundSmsFence().allowed)');
  });
});
describe("what the owner is told matches what actually sends: shared versus none versus approved", () => {
  const SHARED = { ok: true as const, source: "shared" as const, account: LEGACY, messagingServiceSid: null, senderE164: "+15555550100" };
  const NONE = { ok: false as const, reason: "no_active_sender" as const };
  const STUDIO = { ok: true as const, source: "studio" as const, account: US_STUDIO_ACCOUNT, messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550123" };
  it("senderTexting reads the lookup's answer: shared only for a shared answer", () => {
    expect(senderTexting(SHARED)).toBe("shared");
    expect(senderTexting(NONE)).toBe("none");
    expect(senderTexting(STUDIO)).toBe("none");
    expect(senderTexting({ ok: false, reason: "read_failed" })).toBe("none");
  });
  it("a deployment whose outbound fence refuses every send is never told texts go from the shared number", () => {
    expect(senderTexting(SHARED, false, false)).toBe("none");
    expect(senderTexting(SHARED, true, false)).toBe("paused");
    expect(senderTexting(SHARED, false, true)).toBe("shared");
  });
});
describe("an operator pause is shown as a pause, not as waiting for the carrier", () => {
  const NONE = { ok: false as const, reason: "no_active_sender" as const };
  it("not paused: the recorded campaign state still decides", () => {
    expect(senderApproval(NONE, "+15555550123", "verified", false)).toBe("pending");
    expect(senderApproval(NONE, "+15555550123", "failed", false)).toBe("rejected");
  });
});

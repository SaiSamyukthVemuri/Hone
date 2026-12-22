import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  OWNER_READABLE_SENDER_COLUMNS,
  RECOVERY_ROUTE_BY_ERROR_CODE,
  SENDER_STATUSES,
  presentSenderStatus,
  readOwnStudioSmsSender,
  campaignStatusForSender,
  senderApproval,
  senderTexting,
  type SenderRead,
  type SenderStatus,
  type StudioSmsSenderState,
} from "@/lib/sms/sender-status";
import { PROVIDER_ERROR_CODES } from "@/lib/sms/provider/types";
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
function row(over: Partial<StudioSmsSenderState> = {}): StudioSmsSenderState {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    studio_id: "22222222-2222-2222-2222-222222222222",
    provider: "twilio",
    status: "off",
    country: "US",
    requested_area_code: null,
    phone_number: null,
    provisioned_at: null,
    last_test_ok_at: null,
    last_error_code: null,
    last_error_at: null,
    released_at: null,
    created_at: "2026-09-20T00:00:00Z",
    updated_at: "2026-09-20T00:00:00Z",
    ...over,
  };
}
const ok = (sender: StudioSmsSenderState | null): SenderRead => ({
  ok: true,
  sender,
});
const unavailable: SenderRead = { ok: false };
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
describe("every status presents, including the one production is actually in", () => {
  it("no row -> the honest empty state, which every studio is in today", () => {
    const view = presentSenderStatus(ok(null));
    expect(view.status).toBeNull();
    expect(view.tone).toBe("none");
    expect(view.headline).toBe("No sender configured");
    expect(view.detail).toMatch(/sends no texts until it has an approved number/i);
    expect(view.phoneNumber).toBeNull();
    expect(view.recovery).toBe("none");
  });
  for (const status of SENDER_STATUSES) {
    it(`${status} renders a headline and a sentence`, () => {
      const view = presentSenderStatus(ok(row({ status })));
      expect(view.status).toBe(status);
      expect(view.headline.length).toBeGreaterThan(0);
      expect(view.detail.length).toBeGreaterThan(0);
    });
  }
  it("active reports the number and the passed test", () => {
    const view = presentSenderStatus(
      ok(
        row({
          status: "active",
          phone_number: "+15555550123",
          provisioned_at: "2026-09-20T00:00:00Z",
          last_test_ok_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(view.tone).toBe("live");
    expect(view.phoneNumber).toBe("+15555550123");
    expect(view.lastTestOkAt).toBe("2026-09-20T00:00:00Z");
    expect(view.recovery).toBe("none");
  });
  it("released is history and offers nothing", () => {
    const view = presentSenderStatus(
      ok(
        row({
          status: "released",
          phone_number: "+15551230000",
          released_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(view.tone).toBe("retired");
    expect(view.recovery).toBe("none");
    expect(view.detail).toMatch(/never reused/i);
    expect(view.detail).toMatch(/sends no texts until it has an approved number/i);
  });
  it("never offers a route 0191's transition guard forbids", () => {
    for (const status of SENDER_STATUSES) {
      const view = presentSenderStatus(ok(row({ status })));
      expect(view.recovery).not.toBe("reset");
    }
    const errored = presentSenderStatus(
      ok(
        row({
          status: "error",
          last_error_code: "provider_timeout",
          last_error_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(errored.recovery).toBe("retry");
    expect(errored.detail).not.toMatch(/start over|reset/i);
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
  it("the shared stored code routes to an operator decision, never to nothing", () => {
    expect(RECOVERY_ROUTE_BY_ERROR_CODE.provider_resource_mismatch).toBe(
      "operator_decision",
    );
    const view = presentSenderStatus(
      ok(
        row({
          status: "error",
          last_error_code: "provider_resource_mismatch",
          last_error_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(view.recovery).toBe("operator_decision");
    expect(view.recovery).not.toBe("none");
    expect(view.detail).not.toMatch(/webhook|not owned|does not own/i);
  });
  it("routes every provider error code the orchestration can store", () => {
    for (const code of PROVIDER_ERROR_CODES) {
      expect(
        RECOVERY_ROUTE_BY_ERROR_CODE[code],
        `${code} has no recovery route`,
      ).toBeDefined();
    }
  });
  it("an UNKNOWN code falls to support, never to retry", () => {
    const view = presentSenderStatus(
      ok(
        row({
          status: "error",
          last_error_code: "something_new_from_a_later_slice",
          last_error_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(view.recovery).toBe("support");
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
      /failWith\("number_no_longer_available",\s*false,\s*false\)/,
    );
  });
  it("a vanished number routes to release, not retry", () => {
    expect(RECOVERY_ROUTE_BY_ERROR_CODE.number_no_longer_available).toBe(
      "release_only",
    );
    const view = presentSenderStatus(
      ok(
        row({
          status: "error",
          last_error_code: "number_no_longer_available",
          last_error_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(view.recovery).toBe("release_only");
    expect(view.detail).not.toMatch(/attempted again/i);
  });
  it("the finalize CONFLICT really is non-retryable in the engine", () => {
    expect(provisioning).toMatch(
      /finalized === "conflict" \? "finalize_conflict" : "finalize_failed",\s*\n?\s*finalized !== "conflict",/,
    );
  });
  it("a finalize conflict needs looking at; a finalize failure may retry", () => {
    expect(RECOVERY_ROUTE_BY_ERROR_CODE.finalize_conflict).toBe("support");
    expect(RECOVERY_ROUTE_BY_ERROR_CODE.finalize_failed).toBe("retry");
    const conflict = presentSenderStatus(
      ok(
        row({
          status: "error",
          last_error_code: "finalize_conflict",
          last_error_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(conflict.recovery).toBe("support");
    expect(conflict.detail).not.toMatch(/attempted again/i);
  });
});
describe("a failed read is never reported as an absent sender (#749 review)", () => {
  it("an unanswered read is its own state, not the empty state", () => {
    const view = presentSenderStatus(unavailable);
    expect(view.tone).toBe("unknown");
    expect(view.status).toBeNull();
    expect(view.headline).not.toBe("No sender configured");
    expect(view.headline).toMatch(/unavailable/i);
  });
  it("it claims NOTHING about whether a sender exists or how messages are sent", () => {
    const view = presentSenderStatus(unavailable);
    expect(view.detail).not.toMatch(/sends no texts until it has an approved number/i);
    expect(view.detail).not.toMatch(/no sender/i);
    expect(view.phoneNumber).toBeNull();
    expect(view.recovery).toBe("none");
  });
  it("an ANSWERED empty read still gets the honest empty state", () => {
    const view = presentSenderStatus(ok(null));
    expect(view.tone).toBe("none");
    expect(view.headline).toBe("No sender configured");
    expect(view.detail).toMatch(/sends no texts until it has an approved number/i);
  });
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
  it("a released row reaches the presenter and renders its own state", async () => {
    const released = row({
      status: "released",
      phone_number: "+15555550123",
      released_at: "2026-09-20T00:00:00Z",
    });
    const { client } = clientReturning([released]);
    const result = await readOwnStudioSmsSender(client, "s");
    expect(result).toEqual({ ok: true, sender: released });
    const view = presentSenderStatus(result);
    expect(view.status).toBe("released");
    expect(view.headline).toBe("Number released");
    expect(view.headline).not.toBe("No sender configured");
    expect(view.phoneNumber).toBe("+15555550123");
  });
});
describe("the null branches claim only what the row proves", () => {
  const CLAIMS_A_NUMBER = [
    /\bthe number\b/i,
    /\bthis number\b/i,
    /number (was|is being) (given up|released)/i,
    /\bnumber released\b/i,
    /never reused/i,
  ];
  const CLAIMS_NO_PURCHASE = [
    /\bno number\b/i,
    /\bnone to give up\b/i,
    /nothing to (give up|release)/i,
    /(before|without) (a number|buying)/i,
    /(never|not) (bought|purchased)/i,
    /did not get as far/i,
    /\bno provider resource\b/i,
  ];
  const sentence = (v: { headline: string; detail: string }) =>
    `${v.headline} ${v.detail}`;
  const mustBeNeutral = (v: { headline: string; detail: string }) => {
    for (const claim of [...CLAIMS_A_NUMBER, ...CLAIMS_NO_PURCHASE]) {
      expect(sentence(v), String(claim)).not.toMatch(claim);
    }
  };
  it("1. releasing WITH a known number may name it", () => {
    const v = presentSenderStatus(
      ok(row({ status: "releasing", phone_number: "+15551230000" })),
    );
    expect(v.phoneNumber).toBe("+15551230000");
    expect(v.detail).toMatch(/given up/i);
  });
  it("2. releasing WITHOUT a recorded number is neutral", () => {
    const v = presentSenderStatus(ok(row({ status: "releasing" })));
    expect(v.status).toBe("releasing");
    expect(v.phoneNumber).toBeNull();
    mustBeNeutral(v);
    expect(sentence(v)).toMatch(/sender setup/i);
  });
  it("3. released WITH a known number may name it", () => {
    const v = presentSenderStatus(
      ok(
        row({
          status: "released",
          phone_number: "+15551230000",
          released_at: "2026-09-20T00:00:00Z",
        }),
      ),
    );
    expect(v.phoneNumber).toBe("+15551230000");
    expect(v.headline).toMatch(/number released/i);
    expect(v.detail).toMatch(/never reused/i);
  });
  it("4. released WITHOUT a recorded number is neutral", () => {
    const v = presentSenderStatus(
      ok(row({ status: "released", released_at: "2026-09-20T00:00:00Z" })),
    );
    expect(v.status).toBe("released");
    expect(v.phoneNumber).toBeNull();
    mustBeNeutral(v);
    expect(sentence(v)).toMatch(/sender setup/i);
  });
  const purchasedThenFinalizeFailed = (status: "releasing" | "released") =>
    row({
      status,
      phone_number: null,
      last_error_code: "finalize_conflict",
      last_error_at: "2026-09-20T00:00:00Z",
      released_at: status === "released" ? "2026-09-20T00:00:00Z" : null,
    });
  for (const status of ["releasing", "released"] as const) {
    it(`a purchase-succeeded-then-finalize-failed row (${status}) is never called "no number"`, () => {
      const v = presentSenderStatus(ok(purchasedThenFinalizeFailed(status)));
      expect(v.phoneNumber).toBeNull();
      mustBeNeutral(v);
      for (const claim of CLAIMS_NO_PURCHASE) {
        expect(sentence(v), `may own an unfinalized number: ${claim}`).not.toMatch(claim);
      }
    });
  }
  it("the released null branch keeps the current-state answer", () => {
    const v = presentSenderStatus(
      ok(row({ status: "released", released_at: "2026-09-20T00:00:00Z" })),
    );
    expect(v.detail).toMatch(/sends no texts until it has an approved number/i);
  });
  it("no null-number release renders a number to the card", () => {
    for (const status of ["releasing", "released"] as const) {
      expect(presentSenderStatus(ok(row({ status }))).phoneNumber, status).toBeNull();
    }
  });
  describe("the guards are not vacuous", () => {
    it("CLAIMS_A_NUMBER fires on the original wording", () => {
      const original = {
        headline: "Number released",
        detail:
          "This number was given up and is never reused. This studio sends no texts until it has an approved number.",
      };
      expect(CLAIMS_A_NUMBER.filter((c) => c.test(sentence(original))).length)
        .toBeGreaterThan(0);
    });
    it("CLAIMS_NO_PURCHASE fires on the over-corrected wording", () => {
      const overCorrected = {
        headline: "Setup attempt closed",
        detail:
          "An earlier attempt to set up a sender ended before a number was bought. This studio sends no texts until it has an approved number.",
      };
      expect(
        CLAIMS_NO_PURCHASE.filter((c) => c.test(sentence(overCorrected))).length,
      ).toBeGreaterThan(0);
    });
  });
});
describe("approved, not merely active", () => {
  const active = ok(row({ status: "active", phone_number: "+15555550123", last_test_ok_at: "2026-09-20T00:00:00Z" }));
  it("approval is derived from 0423's answer for this exact number", () => {
    expect(senderApproval({ ok: true, source: "studio", messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550123" }, "+15555550123")).toBe("approved");
    expect(senderApproval({ ok: false, reason: "no_active_sender" }, "+15555550123")).toBe("pending");
    expect(senderApproval({ ok: true, source: "studio", messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550999" }, "+15555550123")).toBe("unknown");
    expect(senderApproval({ ok: false, reason: "read_failed" }, "+15555550123")).toBe("unknown");
    expect(senderApproval({ ok: false, reason: "ambiguous_active_sender" }, "+15555550123")).toBe("unknown");
  });
  it("an allowlisted studio still texting from Hone's shared sender is not shown as approved for its own number", () => {
    const shared = { ok: true as const, source: "shared" as const, messagingServiceSid: null, senderE164: "+15555550123" };
    expect(senderApproval(shared, "+15555550123")).toBe("pending");
    expect(senderApproval(shared, "+15555550999", "failed")).toBe("rejected");
    expect(senderApproval(shared, null)).toBe("pending");
  });
  it("a recorded FAILED or SUSPENDED campaign is rejected / suspended, not pending", () => {
    const none = { ok: false as const, reason: "no_active_sender" as const };
    expect(senderApproval(none, "+15555550123", "failed")).toBe("rejected");
    expect(senderApproval(none, "+15555550123", "suspended")).toBe("suspended");
    for (const c of ["pending", "in_progress", "none", "unrecognized", null]) expect(senderApproval(none, "+15555550123", c)).toBe("pending");
    expect(senderApproval({ ok: true, source: "studio", messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550123" }, "+15555550123", "failed")).toBe("approved");
    expect(senderApproval({ ok: false, reason: "read_failed" }, "+15555550123", "failed")).toBe("unknown");
  });
  it("rejected and suspended: say texts are not going out, route to support, and offer no second number", () => {
    const rejected = presentSenderStatus(active, "rejected");
    expect(rejected.headline).toBe("Action required");
    expect(rejected.detail).toMatch(/sends no texts/i);
    expect(rejected.recovery).toBe("support");
    const suspended = presentSenderStatus(active, "suspended");
    expect(suspended.headline).toBe("Action required");
    expect(suspended.detail).toMatch(/sends no texts/i);
    expect(suspended.recovery).toBe("support");
    for (const v of [rejected, suspended]) expect(v.tone).toBe("live");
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
  it("approved: says so", () => {
    const view = presentSenderStatus(active, "approved");
    expect(view.tone).toBe("live");
    expect(view.headline).toBe("Verified \u2014 texting active");
  });
  it("campaign pending: 'waiting for carrier approval', and says no texts go out yet", () => {
    const view = presentSenderStatus(active, "pending");
    expect(view.tone).toBe("live");
    expect(view.headline).toBe("Waiting for approval");
    expect(view.detail).toMatch(/sends none/i);
  });
  it("approval unread, or not passed at all: claims neither active nor approved", () => {
    for (const view of [presentSenderStatus(active, "unknown"), presentSenderStatus(active)]) {
      expect(view.headline).not.toMatch(/active|approved/i);
      expect(view.detail).toMatch(/could not be read/i);
    }
  });
  it("no surface says 'Sender active' any more", () => {
    for (const f of ["lib/sms/sender-status.ts", "lib/sms/texting-overview.ts", "components/sms/TextingOverviewCard.tsx"]) {
      expect(readFileSync(path.join(process.cwd(), f), "utf8"), f).not.toContain("Sender active");
    }
  });
  it("the setup page reads the lookup's answer for every readable view and passes approval and texting to the status, and the overview card reads the same way", () => {
    const page = readFileSync(path.join(process.cwd(), "app/(app)/settings/integrations/text-messaging/page.tsx"), "utf8");
    expect(page).toMatch(/const admin = createAdminClient\(\);\s*const \[reading, recovery\] = await Promise\.all\(\[/);
    expect(page).toMatch(/Promise\.all\(\[\s*smsRead\.ok\s*\?\s*readOwnSenderReading\(\s*admin,\s*studio\.id,\s*smsRead\.sender\?\.status === "active" \|\| smsRead\.sender\?\.status === "awaiting_verification" \? smsRead\.sender\.phone_number : null\s*\)\s*:\s*\{ approval: "unknown" as const, texting: "none" as const, reason: null \},/);
    expect(page).toMatch(/presentSenderStatus\(smsRead, reading\.approval, reading\.texting, reading\.reason\)/);
    expect(page).toContain("const overview = textingOverview(texting);");
    expect(page).toContain("<TextingOverviewCard overview={overview} />");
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
  const SHARED = { ok: true as const, source: "shared" as const, messagingServiceSid: null, senderE164: "+15555550100" };
  const NONE = { ok: false as const, reason: "no_active_sender" as const };
  const STUDIO = { ok: true as const, source: "studio" as const, messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: "+15555550123" };
  const active = ok(row({ status: "active", phone_number: "+15555550123", last_test_ok_at: "2026-09-20T00:00:00Z" }));
  const NO_TEXTS = /sends no texts|sends none/i;
  const SHARED_WORDING = /Hone's shared number/;
  const views = [
    ok(null),
    ok(row({ status: "off" })),
    ok(row({ status: "released", phone_number: "+15555550123", released_at: "2026-09-21T00:00:00Z" })),
    ok(row({ status: "released", released_at: "2026-09-21T00:00:00Z" })),
  ];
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
  it("shared: the no-number, released and waiting views say texts leave from Hone's shared number, never that none are sent", () => {
    for (const v of views) {
      const view = presentSenderStatus(v, "unknown", "shared");
      expect(view.detail, view.headline).toMatch(SHARED_WORDING);
      expect(view.detail, view.headline).not.toMatch(NO_TEXTS);
    }
    for (const approval of ["pending", "rejected", "suspended"] as const) {
      const view = presentSenderStatus(active, approval, "shared");
      expect(view.detail, approval).toMatch(SHARED_WORDING);
      expect(view.detail, approval).not.toMatch(NO_TEXTS);
    }
  });
  it("none: the same views say the studio sends none", () => {
    for (const v of views) {
      const view = presentSenderStatus(v, "unknown", "none");
      expect(view.detail, view.headline).toMatch(NO_TEXTS);
      expect(view.detail, view.headline).not.toMatch(SHARED_WORDING);
    }
    expect(presentSenderStatus(active, "pending", "none").detail).toMatch(NO_TEXTS);
  });
  it("paused: a studio with no number of its own that Hone paused is told about the pause, not about waiting for a number", () => {
    expect(senderTexting(NONE, true)).toBe("paused");
    expect(senderTexting(SHARED, true)).toBe("paused");
    expect(senderTexting(NONE, false)).toBe("none");
    for (const v of views) {
      const view = presentSenderStatus(v, "unknown", "paused");
      expect(view.detail, view.headline).toMatch(/Hone has paused this studio's texts/);
      expect(view.detail, view.headline).not.toMatch(/until it has an approved number/);
      expect(view.detail, view.headline).not.toMatch(SHARED_WORDING);
    }
  });
  it("approved: shows approved, whatever the shared answer would have been", () => {
    const view = presentSenderStatus(active, senderApproval(STUDIO, "+15555550123"), senderTexting(STUDIO));
    expect(view.headline).toBe("Verified \u2014 texting active");
    expect(view.detail).not.toMatch(SHARED_WORDING);
  });
});
describe("an operator pause is shown as a pause, not as waiting for the carrier", () => {
  const active = ok(row({ status: "active", phone_number: "+15555550123", last_test_ok_at: "2026-09-20T00:00:00Z" }));
  const NONE = { ok: false as const, reason: "no_active_sender" as const };
  it("a paused studio with an approved campaign reads paused, and the card says Hone paused it", () => {
    expect(senderApproval(NONE, "+15555550123", "verified", true)).toBe("paused");
    expect(senderApproval(NONE, "+15555550123", "failed", true)).toBe("paused");
    const view = presentSenderStatus(active, "paused");
    expect(view.headline).toBe("Texting paused by Hone");
    expect(view.headline).not.toMatch(/carrier approval/i);
    expect(view.detail).toMatch(/sends none/i);
    expect(view.recovery).toBe("support");
  });
  it("not paused: the recorded campaign state still decides", () => {
    expect(senderApproval(NONE, "+15555550123", "verified", false)).toBe("pending");
    expect(senderApproval(NONE, "+15555550123", "failed", false)).toBe("rejected");
  });
});
describe("Sam 11 Dec 2026: the four verification labels, for a toll-free and a local number", () => {
  const LABEL = {
    not_filed: "Verification required",
    pending: "Waiting for approval",
    approved: "Verified — texting active",
    rejected: "Action required",
    needs_changes: "Action required",
    suspended: "Action required",
  } as const;
  for (const phone of ["+18885550123", "+16045550123"]) {
    for (const [approval, label] of Object.entries(LABEL)) {
      for (const texting of ["shared", "none"] as const) {
        it(`${phone.startsWith("+1888") ? "toll-free" : "local"} ${approval} (${texting}): ${label}`, () => {
          const view = presentSenderStatus(
            ok(row({ status: "active", phone_number: phone })),
            approval as keyof typeof LABEL,
            texting,
          );
          expect(view.headline).toBe(label);
        });
      }
    }
  }
  it("paused and unreadable approvals keep their own wording, never a verification label", () => {
    const active = ok(row({ status: "active", phone_number: "+16045550123" }));
    for (const approval of ["paused", "unknown"] as const) {
      expect(Object.values(LABEL)).not.toContain(presentSenderStatus(active, approval, "none").headline);
    }
  });
});
describe("a toll-free number waiting for verification (HON-219)", () => {
  it("approved: the card says texting starts on its own, never that the owner must turn it on or send a test text", () => {
    const view = presentSenderStatus(ok(row({ status: "awaiting_verification" })), "approved", "none", null);
    expect(view.headline).toBe("Approved — texting starts shortly");
    expect(view.detail).toContain("Texting starts automatically");
    expect(`${view.headline} ${view.detail}`).not.toMatch(/turn texting on|test text/i);
    expect(view.detail).toContain("email reminders still go out");
  });
  it.each(["pending", "needs_changes", "rejected", "not_filed"] as const)("%s: email reminders still go out", (approval) => {
    const view = presentSenderStatus(ok(row({ status: "awaiting_verification" })), approval, "none", null);
    expect(view.detail).toContain("email reminders still go out");
  });
});

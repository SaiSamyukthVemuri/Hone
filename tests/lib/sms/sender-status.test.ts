import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  OWNER_READABLE_SENDER_COLUMNS,
  RECOVERY_ROUTE_BY_ERROR_CODE,
  SENDER_STATUSES,
  presentSenderStatus,
  readOwnStudioSmsSender,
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

  it("covers exactly the eight statuses the CHECK constraint allows", () => {
    const check = migration.match(
      /studio_sms_senders_status_check[\s\S]*?check \(status in \(([\s\S]*?)\)\)/,
    );
    expect(check, "status CHECK not found in 0191").not.toBeNull();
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
    expect(view.detail).toMatch(/shared sender/i);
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
    expect(view.detail).toMatch(/shared sender/i);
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
    expect(statuses).toHaveLength(8);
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
    expect(view.detail).not.toMatch(/shared sender/i);
    expect(view.detail).not.toMatch(/no sender/i);
    expect(view.phoneNumber).toBeNull();
    expect(view.recovery).toBe("none");
  });

  it("an ANSWERED empty read still gets the honest empty state", () => {
    const view = presentSenderStatus(ok(null));
    expect(view.tone).toBe("none");
    expect(view.headline).toBe("No sender configured");
    expect(view.detail).toMatch(/shared sender/i);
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
    expect(v.detail).toMatch(/shared sender/i);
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
          "This number was given up and is never reused. Messages are sent using Hone's shared sender.",
      };
      expect(CLAIMS_A_NUMBER.filter((c) => c.test(sentence(original))).length)
        .toBeGreaterThan(0);
    });

    it("CLAIMS_NO_PURCHASE fires on the over-corrected wording", () => {
      const overCorrected = {
        headline: "Setup attempt closed",
        detail:
          "An earlier attempt to set up a sender ended before a number was bought. Messages are sent using Hone's shared sender.",
      };
      expect(
        CLAIMS_NO_PURCHASE.filter((c) => c.test(sentence(overCorrected))).length,
      ).toBeGreaterThan(0);
    });

    it("neither family fires on the shipped neutral wording", () => {
      for (const status of ["releasing", "released"] as const) {
        mustBeNeutral(presentSenderStatus(ok(row({ status }))));
      }
    });
  });
});

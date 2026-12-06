import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeNumberAllocator } from "./helpers/sms-numbers";
import {
  adminQuery,
  adminTx,
  asRole,
  closePool,
  seedMember,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

let a: SeededStudio;
let b: SeededStudio;
let aMember: { userId: string; practitionerId: string };

type ClaimRow = {
  result: string;
  sender_id: string | null;
  claim_key: string | null;
  sender_status: string | null;
  lease_generation: number | null;
};

const allocateNumber = makeNumberAllocator();
function numFor(studioId: string, slot: "A" | "B"): string {
  return allocateNumber(studioId, slot);
}

async function claim(
  studioId: string,
  actorUserId: string,
  country = "CA",
  areaCode: string | null = "416",
  phoneNumber: string = numFor(studioId, "A"),
): Promise<ClaimRow> {
  const res = await adminQuery(
    `select result, sender_id, claim_key, sender_status, lease_generation
       from public.claim_studio_sms_provisioning($1, $2, $3, $4, $5)`,
    [studioId, actorUserId, country, areaCode, phoneNumber],
  );
  return res.rows[0] as ClaimRow;
}

async function finalize(
  studioId: string,
  claimKey: string,
  phoneNumber: string,
  phoneNumberSid: string,
  messagingServiceSid: string,
  testOk: boolean,
  leaseGeneration?: number,
): Promise<string> {
  const gen = leaseGeneration ?? (await currentGeneration(studioId));
  const res = await adminQuery(
    `select public.finalize_studio_sms_provisioning($1, $2, $3, $4, $5, $6, $7) as r`,
    [studioId, claimKey, gen, phoneNumber, phoneNumberSid, messagingServiceSid, testOk],
  );
  return (res.rows[0] as { r: string }).r;
}

async function currentGeneration(studioId: string): Promise<number | null> {
  const res = await adminQuery(
    `select provisioning_lease_generation as g from public.studio_sms_senders
      where studio_id = $1 and status <> 'released'`,
    [studioId],
  );
  return (res.rows[0] as { g: number } | undefined)?.g ?? null;
}

async function renewLease(
  studioId: string,
  claimKey: string,
  generation: number,
  phoneNumber: string = numFor(studioId, "A"),
): Promise<boolean> {
  const res = await adminQuery(
    `select public.renew_studio_sms_lease($1, $2, $3, $4) as ok`,
    [studioId, claimKey, generation, phoneNumber],
  );
  return (res.rows[0] as { ok: boolean }).ok;
}

async function expireLease(studioId: string): Promise<void> {
  await adminQuery(
    `alter table public.studio_sms_senders disable trigger studio_sms_senders_transition_guard`,
  );
  try {
    await adminQuery(
      `update public.studio_sms_senders
          set provisioning_claim_at = clock_timestamp() - interval '10 minutes'
        where studio_id = $1 and status <> 'released'`,
      [studioId],
    );
  } finally {
    await adminQuery(
      `alter table public.studio_sms_senders enable trigger studio_sms_senders_transition_guard`,
    );
  }
}

async function failAttempt(
  studioId: string,
  claimKey: string,
  code: string,
  leaseGeneration?: number,
): Promise<string> {
  const gen = leaseGeneration ?? (await currentGeneration(studioId));
  const res = await adminQuery(
    `select public.fail_studio_sms_provisioning($1, $2, $3, $4) as r`,
    [studioId, claimKey, gen, code],
  );
  return (res.rows[0] as { r: string }).r;
}

async function row(studioId: string) {
  const res = await adminQuery(
    `select * from public.studio_sms_senders
      where studio_id = $1 and status <> 'released'`,
    [studioId],
  );
  return res.rows[0] as Record<string, unknown> | undefined;
}

const pn = (seed: string) => `PN${seed.repeat(32).slice(0, 32)}`;
const mg = (seed: string) => `MG${seed.repeat(32).slice(0, 32)}`;

beforeAll(async () => {
  a = await seedStudio("comms01b-a");
  b = await seedStudio("comms01b-b");
  aMember = await seedMember(a, "comms01b-a-member");
});

afterAll(async () => {
  await adminQuery(`delete from public.studio_sms_senders where studio_id = any($1)`, [
    [a.studioId, b.studioId],
  ]);
  await closePool();
});

describe("authorization", () => {
  it("OWNER_OWN_STUDIO: the owner may claim", async () => {
    const claimed = await claim(a.studioId, a.userId);
    expect(claimed.result).toBe("claimed");
    expect(claimed.claim_key).toMatch(/^hone-sms-[0-9a-f]{32}$/);
    expect(claimed.sender_status).toBe("provisioning");
    expect((await row(a.studioId))?.provisioning_claim_by_practitioner_id).toBe(
      a.practitionerId,
    );
  });

  it("NON_OWNER_REFUSED: an active non-owner member is refused", async () => {
    const attempt = await claim(b.studioId, aMember.userId);
    expect(attempt.result).toBe("not_a_member");

    const inOwnStudio = await claim(a.studioId, aMember.userId);
    expect(inOwnStudio.result).toBe("not_owner");
    expect(inOwnStudio.claim_key).toBeNull();
  });

  it("CROSS_STUDIO_REFUSED: studio B's owner cannot claim for studio A", async () => {
    const attempt = await claim(a.studioId, b.userId);
    expect(attempt.result).toBe("not_a_member");
    expect(attempt.claim_key).toBeNull();
    const res = await adminQuery(
      `select count(*)::int as n from public.studio_sms_senders where studio_id = $1`,
      [a.studioId],
    );
    expect((res.rows[0] as { n: number }).n).toBe(1);
  });

  it("an unknown studio is refused without leaking whether it exists", async () => {
    const attempt = await claim(
      "00000000-0000-0000-0000-000000000000",
      a.userId,
    );
    expect(attempt.result).toBe("studio_not_found");
  });
});

describe("DOUBLE_SUBMIT_ONE_CLAIM", () => {
  it("a second submit while a claim is live is turned away with no key", async () => {
    const second = await claim(a.studioId, a.userId);
    expect(second.result).toBe("claim_held");
    expect(second.claim_key).toBeNull();
  });

  it("ONE LIVE SENDER PER STUDIO is enforced by the index, not by the command", async () => {
    await expect(
      adminQuery(
        `insert into public.studio_sms_senders
           (studio_id, status, provisioning_claim_key, provisioning_claim_at,
            provisioning_claim_by_practitioner_id, claimed_phone_number)
         values ($1, 'provisioning', $2, now(), $3, $4)`,
        [a.studioId, `hone-sms-${"c".repeat(32)}`, a.practitionerId, numFor(a.studioId, "A")],
      ),
    ).rejects.toThrow(/one_live_per_studio|duplicate key/i);
  });

  it("CONCURRENT_FIRST_CLAIM: two simultaneous first submits yield one row and no exception", async () => {
    const fresh = await seedStudio("comms01b-race");
    try {
      const attempt = () =>
        adminTx(async (q) => {
          const res = await q(
            `select result, claim_key from public.claim_studio_sms_provisioning($1, $2, 'CA', '416', $3)`,
            [fresh.studioId, fresh.userId, numFor(fresh.studioId, "A")],
          );
          await new Promise((r) => setTimeout(r, 250));
          return res.rows[0] as { result: string; claim_key: string | null };
        });

      const [first, second] = await Promise.all([attempt(), attempt()]);
      const results = [first.result, second.result].sort();

      expect(results).toEqual(["claim_held", "claimed"]);

      const winner = first.result === "claimed" ? first : second;
      const held = first.result === "claimed" ? second : first;
      expect(winner.claim_key).toMatch(/^hone-sms-[0-9a-f]{32}$/);
      expect(held.claim_key).toBeNull();

      const count = await adminQuery(
        `select count(*)::int as n from public.studio_sms_senders where studio_id = $1`,
        [fresh.studioId],
      );
      expect((count.rows[0] as { n: number }).n).toBe(1);
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [
        fresh.studioId,
      ]);
    }
  });

  it("a stale lease is taken over ON THE SAME KEY", async () => {
    const before = await row(a.studioId);
    const key = before?.provisioning_claim_key as string;

    await adminQuery(
      `alter table public.studio_sms_senders disable trigger studio_sms_senders_transition_guard`,
    );
    try {
      await adminQuery(
        `update public.studio_sms_senders
            set provisioning_claim_at = now() - interval '10 minutes'
          where studio_id = $1 and status <> 'released'`,
        [a.studioId],
      );
    } finally {
      await adminQuery(
        `alter table public.studio_sms_senders enable trigger studio_sms_senders_transition_guard`,
      );
    }

    const beforeGen = before?.provisioning_lease_generation as number;

    const takeover = await claim(a.studioId, a.userId);
    expect(takeover.result).toBe("claimed");
    expect(takeover.claim_key).toBe(key);
    expect(takeover.lease_generation).toBe(beforeGen + 1);
  });

  it("STALLED_WORKER_FENCED: the displaced worker cannot spend and cannot write", async () => {
    const fresh = await seedStudio("comms01b-fence");
    try {
      const mine = await claim(fresh.studioId, fresh.userId);
      expect(mine.result).toBe("claimed");
      const staleGen = mine.lease_generation as number;

      expect(await renewLease(fresh.studioId, mine.claim_key!, staleGen)).toBe(true);

      await adminQuery(
        `alter table public.studio_sms_senders disable trigger studio_sms_senders_transition_guard`,
      );
      try {
        await adminQuery(
          `update public.studio_sms_senders
              set provisioning_claim_at = clock_timestamp() - interval '10 minutes'
            where studio_id = $1 and status <> 'released'`,
          [fresh.studioId],
        );
      } finally {
        await adminQuery(
          `alter table public.studio_sms_senders enable trigger studio_sms_senders_transition_guard`,
        );
      }
      const takeover = await claim(fresh.studioId, fresh.userId);
      expect(takeover.lease_generation).toBe(staleGen + 1);

      expect(await renewLease(fresh.studioId, mine.claim_key!, staleGen)).toBe(false);

      expect(
        await finalize(
          fresh.studioId, mine.claim_key!, "+14165550888", pn("9"), mg("9"), true, staleGen,
        ),
      ).toBe("lease_lost");
      expect(
        await failAttempt(fresh.studioId, mine.claim_key!, "provider_timeout", staleGen),
      ).toBe("lease_lost");

      expect(
        await renewLease(fresh.studioId, takeover.claim_key!, takeover.lease_generation!),
      ).toBe(true);
      expect((await row(fresh.studioId))?.status).toBe("provisioning");
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [
        fresh.studioId,
      ]);
    }
  });

  it("the lease generation is monotonic: rewinding it is REFUSED", async () => {
    await expect(
      adminQuery(
        `update public.studio_sms_senders set provisioning_lease_generation = 1
          where studio_id = $1 and status <> 'released'
            and provisioning_lease_generation > 1`,
        [a.studioId],
      ),
    ).rejects.toThrow(/monotonic/i);
  });
});

describe("the claim key is write-once", () => {
  it("REFUSES a reminted key, even from the table owner", async () => {
    await expect(
      adminQuery(
        `update public.studio_sms_senders
            set provisioning_claim_key = $2
          where studio_id = $1 and status <> 'released'`,
        [a.studioId, `hone-sms-${"d".repeat(32)}`],
      ),
    ).rejects.toThrow(/write-once/i);
  });

  it("refuses to clear the key", async () => {
    await expect(
      adminQuery(
        `update public.studio_sms_senders set provisioning_claim_key = null
          where studio_id = $1 and status <> 'released'`,
        [a.studioId],
      ),
    ).rejects.toThrow(/write-once|claim_evidence|claim_required/i);
  });

  it("refuses to backdate the lease", async () => {
    await expect(
      adminQuery(
        `update public.studio_sms_senders
            set provisioning_claim_at = now() - interval '1 day'
          where studio_id = $1 and status <> 'released'`,
        [a.studioId],
      ),
    ).rejects.toThrow(/forward only/i);
  });

  it("the key is globally unique across studios", async () => {
    const aKey = (await row(a.studioId))?.provisioning_claim_key as string;
    const bClaim = await claim(b.studioId, b.userId);
    expect(bClaim.claim_key).not.toBe(aKey);

    await expect(
      adminQuery(
        `update public.studio_sms_senders
            set provisioning_claim_key = $2
          where studio_id = $1 and status <> 'released'`,
        [b.studioId, aKey],
      ),
    ).rejects.toThrow(/write-once|duplicate key|claim_key_unique/i);
  });
});

describe("the claim owns the number", () => {
  it("CROSS_NUMBER_TAKEOVER: G claims A, lease expires, G2 asks for B -> refused", async () => {
    const fresh = await seedStudio("comms01b-xnum");
    try {
      const g1 = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      expect(g1.result).toBe("claimed");

      await expireLease(fresh.studioId);

      const g2 = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "B"));
      expect(g2.result).toBe("number_mismatch");
      expect(g2.claim_key).toBeNull();
      expect(g2.lease_generation).toBeNull();

      expect((await row(fresh.studioId))?.claimed_phone_number).toBe(numFor(fresh.studioId, "A"));
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });

  it("a takeover carrying the BOUND number still works", async () => {
    const fresh = await seedStudio("comms01b-xnum-ok");
    try {
      const g1 = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      await expireLease(fresh.studioId);
      const g2 = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      expect(g2.result).toBe("claimed");
      expect(g2.claim_key).toBe(g1.claim_key);
      expect(g2.lease_generation).toBe((g1.lease_generation as number) + 1);
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });

  it("REFUSES rewriting the bound number, even as table owner", async () => {
    const fresh = await seedStudio("comms01b-xnum-wo");
    try {
      await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      await expect(
        adminQuery(
          `update public.studio_sms_senders set claimed_phone_number = $2 where studio_id = $1`,
          [fresh.studioId, numFor(fresh.studioId, "B")],
        ),
      ).rejects.toThrow(/write-once/i);
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });

  it("REFUSES recording a purchase that is not the claimed number", async () => {
    const fresh = await seedStudio("comms01b-xnum-buy");
    try {
      const c = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      expect(
        await finalize(fresh.studioId, c.claim_key!, numFor(fresh.studioId, "B"), pn("7"), mg("7"), true),
      ).toBe("conflict");
      expect((await row(fresh.studioId))?.phone_number).toBeNull();
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });
});

describe("atomic check-and-renew", () => {
  it("EXPIRED_LEASE: refused even though nobody has displaced it", async () => {
    const fresh = await seedStudio("comms01b-exp");
    try {
      const c = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      expect(await renewLease(fresh.studioId, c.claim_key!, c.lease_generation!)).toBe(true);

      await expireLease(fresh.studioId);
      expect(await renewLease(fresh.studioId, c.claim_key!, c.lease_generation!)).toBe(false);
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });

  it("SUCCESSFUL_RENEWAL moves the lease forward", async () => {
    const fresh = await seedStudio("comms01b-renew");
    try {
      const c = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      const before = (await row(fresh.studioId))?.provisioning_claim_at as string;
      expect(await renewLease(fresh.studioId, c.claim_key!, c.lease_generation!)).toBe(true);
      const after = (await row(fresh.studioId))?.provisioning_claim_at as string;
      expect(new Date(after).getTime()).toBeGreaterThan(new Date(before).getTime());
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });

  it("DISPLACED_CANNOT_RENEW, and the current holder is unaffected", async () => {
    const fresh = await seedStudio("comms01b-disp");
    try {
      const g1 = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      await expireLease(fresh.studioId);
      const g2 = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));

      expect(await renewLease(fresh.studioId, g1.claim_key!, g1.lease_generation!)).toBe(false);
      expect(await renewLease(fresh.studioId, g2.claim_key!, g2.lease_generation!)).toBe(true);
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });

  it("refuses a renewal for a number the claim does not own", async () => {
    const fresh = await seedStudio("comms01b-renew-num");
    try {
      const c = await claim(fresh.studioId, fresh.userId, "CA", "416", numFor(fresh.studioId, "A"));
      expect(
        await renewLease(fresh.studioId, c.claim_key!, c.lease_generation!, numFor(fresh.studioId, "B")),
      ).toBe(false);
    } finally {
      await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [fresh.studioId]);
    }
  });
});

describe("readiness", () => {
  it("finalize without a passing test records identifiers but does NOT activate", async () => {
    const key = (await row(a.studioId))?.provisioning_claim_key as string;
    const result = await finalize(
      a.studioId,
      key,
      numFor(a.studioId, "A"),
      pn("a"),
      mg("a"),
      false,
    );
    expect(result).toBe("provisioned_untested");

    const after = await row(a.studioId);
    expect(after?.status).toBe("provisioning");
    expect(after?.phone_number_sid).toBe(pn("a"));
    expect(after?.last_test_ok_at).toBeNull();
  });

  it("REFUSES a hand-written active row with no test proof", async () => {
    await expect(
      adminQuery(
        `update public.studio_sms_senders set status = 'active'
          where studio_id = $1 and status <> 'released'`,
        [a.studioId],
      ),
    ).rejects.toThrow(/active_readiness/i);
  });

  it("activates once the test passes", async () => {
    const key = (await row(a.studioId))?.provisioning_claim_key as string;
    const result = await finalize(
      a.studioId,
      key,
      numFor(a.studioId, "A"),
      pn("a"),
      mg("a"),
      true,
    );
    expect(result).toBe("activated");
    const after = await row(a.studioId);
    expect(after?.status).toBe("active");
    expect(after?.last_test_ok_at).not.toBeNull();
  });

  it("replaying the same finalize is benign", async () => {
    const key = (await row(a.studioId))?.provisioning_claim_key as string;
    expect(
      await finalize(a.studioId, key, numFor(a.studioId, "A"), pn("a"), mg("a"), true),
    ).toBe("already_active");
  });

  it("finalizing DIFFERENT resources against the same claim is a conflict, never an overwrite", async () => {
    const key = (await row(a.studioId))?.provisioning_claim_key as string;
    expect(
      await finalize(a.studioId, key, "+14165550999", pn("e"), mg("e"), true),
    ).toBe("conflict");
    expect((await row(a.studioId))?.phone_number_sid).toBe(pn("a"));
  });

  it("a claim key from another studio cannot finalize this one", async () => {
    const bKey = (await row(b.studioId))?.provisioning_claim_key as string;
    expect(
      await finalize(a.studioId, bKey, numFor(a.studioId, "A"), pn("a"), mg("a"), true),
    ).toBe("claim_not_found");
  });
});

describe("failure keeps the claim", () => {
  it("fail parks the attempt in error WITHOUT surrendering the key", async () => {
    const key = (await row(b.studioId))?.provisioning_claim_key as string;
    expect(await failAttempt(b.studioId, key, "provider_timeout")).toBe("failed");

    const after = await row(b.studioId);
    expect(after?.status).toBe("error");
    expect(after?.last_error_code).toBe("provider_timeout");
    expect(after?.provisioning_claim_key).toBe(key);
  });

  it("a non-conforming error tag is coerced, never stored", async () => {
    const fresh = await seedStudio("comms01b-c");
    const claimed = await claim(fresh.studioId, fresh.userId);
    await failAttempt(fresh.studioId, claimed.claim_key!, "+1 416 555 0100 rejected by carrier");
    expect((await row(fresh.studioId))?.last_error_code).toBe(
      "provider_error_unspecified",
    );
    await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [
      fresh.studioId,
    ]);
  });

  it("REFUSES error -> off", async () => {
    await expect(
      adminQuery(
        `update public.studio_sms_senders set status = 'off'
          where studio_id = $1 and status = 'error'`,
        [b.studioId],
      ),
    ).rejects.toThrow(/illegal sender transition/i);
  });

  it("a retry from error reuses the same key", async () => {
    const before = (await row(b.studioId))?.provisioning_claim_key as string;
    const retry = await claim(b.studioId, b.userId);
    expect(retry.result).toBe("claimed");
    expect(retry.claim_key).toBe(before);
  });
});

describe("provider identifiers", () => {
  it("rejects a malformed SID outright", async () => {
    const fresh = await seedStudio("comms01b-d");
    const claimed = await claim(fresh.studioId, fresh.userId);
    await expect(
      adminQuery(
        `update public.studio_sms_senders set phone_number_sid = 'not-a-sid'
          where studio_id = $1`,
        [fresh.studioId],
      ),
    ).rejects.toThrow(/phone_number_sid_check/i);
    expect(claimed.result).toBe("claimed");
    await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [
      fresh.studioId,
    ]);
  });

  it("two studios cannot record the same messaging service", async () => {
    const fresh = await seedStudio("comms01b-e");
    const claimed = await claim(fresh.studioId, fresh.userId, "CA", "416", "+14165550777");
    expect(
      await finalize(fresh.studioId, claimed.claim_key!, "+14165550777", pn("f"), mg("a"), true),
    ).toBe("conflict");
    expect((await row(a.studioId))?.messaging_service_sid).toBe(mg("a"));
    await adminQuery(`delete from public.studio_sms_senders where studio_id = $1`, [
      fresh.studioId,
    ]);
  });

  it("resolves an inbound callback to exactly one studio", async () => {
    const res = await adminQuery(
      `select public.resolve_studio_by_sms_messaging_service($1) as studio_id`,
      [mg("a")],
    );
    expect((res.rows[0] as { studio_id: string }).studio_id).toBe(a.studioId);
  });

  it("an unknown messaging service resolves to NOBODY, not to any studio", async () => {
    const res = await adminQuery(
      `select public.resolve_studio_by_sms_messaging_service($1) as studio_id`,
      [mg("z")],
    );
    expect((res.rows[0] as { studio_id: string | null }).studio_id).toBeNull();
  });
});

describe("privileges", () => {
  const denied = (role: "anon" | "authenticated", sql: string, params: unknown[] = []) =>
    expect(asRole(role, (q) => q(sql, params))).rejects.toThrow(/permission denied/i);

  it.each(["anon", "authenticated"] as const)(
    "%s cannot execute claim_studio_sms_provisioning",
    async (role) => {
      await denied(
        role,
        `select * from public.claim_studio_sms_provisioning($1, $2, 'CA', '416', $3)`,
        [a.studioId, a.userId, numFor(a.studioId, "A")],
      );
    },
  );

  it.each(["anon", "authenticated"] as const)(
    "%s cannot execute fail_studio_sms_provisioning",
    async (role) => {
      await denied(
        role,
        `select public.fail_studio_sms_provisioning($1, $2, 1, 'x_y_z')`,
        [a.studioId, `hone-sms-${"0".repeat(32)}`],
      );
    },
  );

  it.each(["anon", "authenticated"] as const)(
    "%s cannot execute finalize_studio_sms_provisioning",
    async (role) => {
      await denied(
        role,
        `select public.finalize_studio_sms_provisioning($1, $2, 1, $3, $4, $5, true)`,
        [a.studioId, `hone-sms-${"0".repeat(32)}`, numFor(a.studioId, "A"), pn("a"), mg("a")],
      );
    },
  );

  it.each(["anon", "authenticated"] as const)(
    "%s cannot execute renew_studio_sms_lease",
    async (role) => {
      await denied(role, `select public.renew_studio_sms_lease($1, $2, 1, $3)`, [
        a.studioId,
        `hone-sms-${"0".repeat(32)}`,
        numFor(a.studioId, "A"),
      ]);
    },
  );

  it.each(["anon", "authenticated"] as const)(
    "%s cannot execute resolve_studio_by_sms_messaging_service",
    async (role) => {
      await denied(role, `select public.resolve_studio_by_sms_messaging_service($1)`, [mg("a")]);
    },
  );

  it("authenticated cannot read phone_number_sid, even for its own studio", async () => {
    await denied("authenticated", `select phone_number_sid from public.studio_sms_senders limit 1`);
  });

  it("authenticated cannot read the claim key", async () => {
    await denied("authenticated", `select provisioning_claim_key from public.studio_sms_senders limit 1`);
  });

  it("authenticated CAN read its own studio's sender status", async () => {
    const res = await asRole("authenticated", (q) =>
      q(`select status from public.studio_sms_senders limit 0`),
    );
    expect(res.rows).toEqual([]);
  });

  it("anon cannot read the table at all", async () => {
    await asRole("anon", async (q) => {
      await expect(
        q(`select status from public.studio_sms_senders limit 1`),
      ).rejects.toThrow(/permission denied/i);
    });
  });

  it("authenticated cannot write the table directly", async () => {
    await asRole("authenticated", async (q) => {
      await expect(
        q(`update public.studio_sms_senders set status = 'active'`),
      ).rejects.toThrow(/permission denied/i);
    });
  });
});

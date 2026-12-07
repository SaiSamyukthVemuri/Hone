import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { waitlistLiftReader } from "@/lib/sms/waitlist-reconsent-store";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupPhoneWideSuppression, type WaitlistLift } from "@/lib/sms/phone-suppression-lookup";
import { candidateRows, pagedSource, type FakeRow } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";

// HON-93 / 0428: the waitlist re-consent lift on the phone-wide STOP read (Privacy addendum D.3.5). The lift is decided in SQL
// (tests/db/waitlist-sms-reconsent-0428.db.test.ts); this proves the application only SUBTRACTS what SQL vouched for:
//   - it is read only when the number is suppressed, and only when the caller is a waitlist path that passed it;
//   - a lifted answer drops the ledger STOP and exactly the row stamps SQL named; any other matched stamp still suppresses;
//   - a failed lift read, or a lift that is not lifted, leaves the number suppressed (fail closed).

const OPTED_OUT = "2026-09-01T10:00:00.000Z";
const TARGET = "+1 (416) 555-7777";

function fakeAdmin(opts: { clients?: readonly FakeRow[]; prospects?: readonly FakeRow[]; ledgerStop?: boolean }) {
  const clientSource = pagedSource(() => opts.clients ?? []);
  const prospectSource = pagedSource(() => opts.prospects ?? []);
  const admin = {
    from: () => clientSource.query(),
    rpc(name: string, args?: Record<string, unknown>) {
      if (name === "sms_send_permission_facts" && opts.ledgerStop) {
        const base = permissionRpc(name, args)!;
        return Promise.resolve({
          ...base,
          data: { ...(base.data as object), keywords: [{ sender: "+15550001111", last_stop_at: OPTED_OUT, last_start_at: null, stop_stands: true }] },
        }) as never;
      }
      const permission = permissionRpc(name, args);
      if (permission) return Promise.resolve(permission) as never;
      return prospectSource.query();
    },
  };
  return admin as unknown as SupabaseClient;
}

const stamped = (id: string) => candidateRows(1, id, {}, { 1: { phone: TARGET, sms_opted_out_at: OPTED_OUT } });
const lifted = (ids: string[]): WaitlistLift => ({ ok: true, lifted: true, clearedRowIds: ids });

describe("the waitlist lift subtracts only what SQL vouched for", () => {
  it("a lifted ledger STOP no longer suppresses", async () => {
    const admin = fakeAdmin({ ledgerStop: true });
    expect(await lookupPhoneWideSuppression(admin, TARGET)).toEqual({ ok: true, suppressed: true });
    expect(await lookupPhoneWideSuppression(admin, TARGET, { assessLift: async () => lifted([]) })).toEqual({ ok: true, suppressed: false });
  });

  it("the row stamps SQL named are dropped; a matched stamp it did not name still suppresses", async () => {
    const prospects = stamped("p");
    const clients = stamped("c");
    const named = String(prospects[0]!.id);
    expect(
      await lookupPhoneWideSuppression(fakeAdmin({ prospects, ledgerStop: true }), TARGET, { assessLift: async () => lifted([named]) }),
    ).toEqual({ ok: true, suppressed: false });
    expect(
      await lookupPhoneWideSuppression(fakeAdmin({ prospects, clients, ledgerStop: true }), TARGET, { assessLift: async () => lifted([named]) }),
    ).toEqual({ ok: true, suppressed: true });
  });

  it("not lifted, or a failed lift read: still suppressed", async () => {
    const admin = fakeAdmin({ ledgerStop: true, prospects: stamped("p") });
    for (const answer of [{ ok: true, lifted: false, clearedRowIds: [] } as WaitlistLift, { ok: false } as WaitlistLift]) {
      expect(await lookupPhoneWideSuppression(admin, TARGET, { assessLift: async () => answer })).toEqual({ ok: true, suppressed: true });
    }
    expect(
      await lookupPhoneWideSuppression(admin, TARGET, {
        assessLift: async () => {
          throw new Error("boom");
        },
      }),
    ).toEqual({ ok: true, suppressed: true });
  });

  it("the lift is read only when the number is suppressed", async () => {
    const lift = vi.fn(async () => lifted([]));
    expect(await lookupPhoneWideSuppression(fakeAdmin({}), TARGET, { assessLift: lift })).toEqual({ ok: true, suppressed: false });
    expect(lift).not.toHaveBeenCalled();
  });

  it("a failed phone-wide read is still ok:false, lift or not", async () => {
    const admin = {
      from: () => pagedSource(() => [], { fail: () => true }).query(),
      rpc: (name: string, args?: Record<string, unknown>) =>
        (permissionRpc(name, args) ? Promise.resolve(permissionRpc(name, args)) : pagedSource(() => []).query()) as never,
    } as unknown as SupabaseClient;
    expect(await lookupPhoneWideSuppression(admin, TARGET, { assessLift: async () => lifted([]) })).toEqual({ ok: false });
  });
});

// Codex P1 on #2015 (50c0d1e1b): the send paths read the lift for the eligibility check and then REUSED that cached answer in the final
// phone-wide lookup. A STOP committed between the two was seen by the lookup's ledger read and then discarded by the stale lift, so a
// text went out after a STOP. The final lookup must assess the lift fresh, after its own ledger read.
describe("the final lookup never reuses an earlier lift assessment", () => {
  const ENTRY = "33333333-3333-4333-8333-333333333333";
  function reconsentDb() {
    const db = {
      lifted: true,
      stateReads: 0,
      order: [] as string[],
      rpc(fn: string) {
        db.order.push(fn);
        if (fn === "waitlist_sms_reconsent_entry") return Promise.resolve({ data: [{ entry_id: ENTRY, phone: TARGET }], error: null });
        if (fn === "waitlist_sms_reconsent_state") {
          db.stateReads++;
          return Promise.resolve({
            data: { liftable: true, lifted: db.lifted, cleared_row_ids: db.lifted ? [ENTRY] : [], paused: false, nonce_used: false },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: { message: fn } });
      },
    };
    return db;
  }

  beforeEach(() => {
    Object.assign(process.env, SMS_HASH_TEST_ENV);
  });

  it("a STOP committed after the eligibility check suppresses the text (the interleaving Codex describes)", async () => {
    const db = reconsentDb();
    const reader = waitlistLiftReader(db, { studioId: "s", entryId: ENTRY });
    expect((await reader()).entryStampCleared).toBe(true); // the eligibility check: lifted
    db.lifted = false; // a STOP commits above the re-consent's watermark
    const admin = fakeAdmin({ ledgerStop: true }); // the final lookup's ledger read sees it
    expect(await lookupPhoneWideSuppression(admin, TARGET, { assessLift: reader })).toEqual({ ok: true, suppressed: true });
  });

  it("every call of the reader is a fresh SQL assessment", async () => {
    const db = reconsentDb();
    const reader = waitlistLiftReader(db, { studioId: "s", entryId: ENTRY });
    await reader();
    await reader();
    expect(db.stateReads).toBe(2);
  });
});

describe("structurally, the lookup takes an assessor and calls it after its own reads", () => {
  it("the assessor runs only after the ledger read has answered", async () => {
    const order: string[] = [];
    const base = fakeAdmin({ ledgerStop: true });
    const admin = {
      from: (...a: unknown[]) => (base as unknown as { from: (...x: unknown[]) => unknown }).from(...a),
      rpc: (name: string, args?: Record<string, unknown>) => {
        const r = (base as unknown as { rpc: (n: string, a?: Record<string, unknown>) => unknown }).rpc(name, args);
        // Only the ledger read is timed; the paged row readers pass through untouched.
        return name === "sms_send_permission_facts" ? Promise.resolve(r).then((v) => (order.push(`read:${name}`), v)) : r;
      },
    } as unknown as SupabaseClient;
    await lookupPhoneWideSuppression(admin, TARGET, {
      assessLift: async () => (order.push("assess"), lifted([])),
    });
    expect(order.indexOf("read:sms_send_permission_facts")).toBeGreaterThan(-1);
    expect(order.indexOf("assess")).toBeGreaterThan(order.indexOf("read:sms_send_permission_facts"));
  });

  it("the option is an assessor function named assessLift; no precomputed lift or `lift` option exists, and the reader caches nothing", () => {
    const lookup = readFileSync("lib/sms/phone-suppression-lookup.ts", "utf8");
    expect(lookup).toMatch(/opts: \{[^}]*\bassessLift\?: \(\) => Promise<WaitlistLift> \}/);
    expect(lookup).not.toMatch(/\blift\?:/);
    const store = readFileSync("lib/sms/waitlist-reconsent-store.ts", "utf8");
    const reader = store.slice(store.indexOf("export function waitlistLiftReader"));
    expect(reader).not.toMatch(/\?\?=|let pending|memo|cache/i);
    for (const f of ["lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"]) {
      // The senders hand over the reader itself, never an awaited result.
      expect(readFileSync(f, "utf8")).toContain("lookupPhoneWideSuppression(args.admin, p, { assessLift: lift })");
      expect(readFileSync(f, "utf8")).not.toMatch(/assessLift:\s*(await|\(\)\s*=>\s*Promise\.resolve)/);
    }
  });
});

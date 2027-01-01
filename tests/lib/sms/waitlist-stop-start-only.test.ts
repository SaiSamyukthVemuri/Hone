import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stubEmptyProviderStopHistory } from "@/tests/lib/sms/helpers/twilio-stop-read";
import type { SupabaseClient } from "@supabase/supabase-js";
import { lookupPhoneWideSuppression } from "@/lib/sms/phone-suppression-lookup";
import { candidateRows, pagedSource, type FakeRow } from "@/tests/lib/sms/helpers/postgrest-pages";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";

const TARGET = "+1 (604) 555-0177";
const X = "+16045550142";
const Y = "+16045550143";
const T1 = "2026-12-01T10:00:00.000Z";
const T2 = "2026-12-02T10:00:00.000Z";

type Keyword = { sender: string | null; last_stop_at: string | null; last_start_at: string | null; stop_stands?: boolean };

function fakeAdmin(opts: { keywords?: Keyword[]; prospects?: readonly FakeRow[] }) {
  const clientSource = pagedSource(() => []);
  const prospectSource = pagedSource(() => opts.prospects ?? []);
  return {
    from: () => clientSource.query(),
    rpc(name: string, args?: Record<string, unknown>) {
      const permission = permissionRpc(name, args);
      if (name === "sms_send_permission_facts" && permission) {
        return Promise.resolve({ ...permission, data: { ...(permission.data as object), stamp_explained: args?.p_row_stop_at === T1, keywords: opts.keywords ?? [] } }) as never;
      }
      if (permission) return Promise.resolve(permission) as never;
      return prospectSource.query();
    },
  } as unknown as SupabaseClient;
}

const stoppedThenStarted = (stopOn: string, startOn: string): Keyword[] =>
  stopOn === startOn
    ? [{ sender: stopOn, last_stop_at: T1, last_start_at: T2, stop_stands: false }]
    : [
        { sender: stopOn, last_stop_at: T1, last_start_at: null, stop_stands: true },
        { sender: startOn, last_stop_at: null, last_start_at: T2, stop_stands: false },
      ];

const send = (admin: SupabaseClient, sender: string, entryStamp: string | null = null) =>
  lookupPhoneWideSuppression(admin, TARGET, { scope: "waitlist_send", sender, entryStamp });

describe("only a real START lifts a waitlist STOP, for the number it was sent to; 0428 lifts none (owner decision, 7 Dec; per number, owner decision, 11 Dec)", () => {
  stubEmptyProviderStopHistory();

  it("a STOP to the studio's number suppresses its waitlist texts until START reaches that number", async () => {
    expect(await send(fakeAdmin({ keywords: [{ sender: X, last_stop_at: T1, last_start_at: null, stop_stands: true }] }), X)).toEqual({
      ok: true,
      suppressed: true,
    });
    expect(await send(fakeAdmin({ keywords: stoppedThenStarted(X, X) }), X)).toEqual({
      ok: true,
      suppressed: false,
    });
  });

  it("per number: a STOP to studio Y does not stop studio X; Y stays stopped until START reaches Y", async () => {
    const admin = fakeAdmin({ keywords: [{ sender: Y, last_stop_at: T1, last_start_at: null, stop_stands: true }] });
    expect(await send(admin, X)).toEqual({ ok: true, suppressed: false });
    expect(await send(admin, Y)).toEqual({ ok: true, suppressed: true });
  });

  it("the entry's own STOP stamp is lifted by a later START to the sender, and only by that", async () => {
    const prospects = candidateRows(1, "p", {}, { 1: { phone: TARGET, sms_opted_out_at: T1 } });
    expect(await send(fakeAdmin({ prospects, keywords: [{ sender: X, last_stop_at: T1, last_start_at: null, stop_stands: true }] }), X, T1)).toEqual({
      ok: true,
      suppressed: true,
    });
    expect(await send(fakeAdmin({ prospects, keywords: stoppedThenStarted(X, X) }), X, T1)).toEqual({
      ok: true,
      suppressed: false,
    });
  });

  it("without a known sender the waitlist answer stays terminal: any STOP suppresses, START or not", async () => {
    expect(await lookupPhoneWideSuppression(fakeAdmin({ keywords: stoppedThenStarted(X, X) }), TARGET)).toEqual({ ok: true, suppressed: true });
  });

  it("a written re-consent cannot lift anything: the lookup takes no lift option and the store exports no lift reader", () => {
    const lookup = readFileSync("lib/sms/phone-suppression-lookup.ts", "utf8");
    expect(lookup).not.toMatch(/assessLift|WaitlistLift|clearedRowIds/);
    const store = readFileSync("lib/sms/waitlist-reconsent-store.ts", "utf8");
    expect(store).not.toMatch(/waitlistLiftReader|entryStampCleared|cleared_row_ids|\blifted\b/);
    for (const f of ["lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts", "lib/waitlist/sms-reconsent.ts"]) {
      expect(readFileSync(f, "utf8"), f).not.toMatch(/assessLift|waitlistLiftReader|entryStampCleared|\blifted\b/);
    }
    expect(existsSync("tests/lib/sms/waitlist-reconsent-lift.test.ts")).toBe(false);
  });
});

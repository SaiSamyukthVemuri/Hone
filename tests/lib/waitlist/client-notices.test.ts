// HON-311 emails 3 and 4: the waitlist invitation reminder and the withdrawn/removed notice. Both ship off.
// Synthetic data only; the database and the 0514 claim store are in-memory fakes, nothing reaches a provider.
import { beforeEach, describe, expect, it } from "vitest";
import {
  REMINDER_MIN_AGE_MS,
  REMINDER_WINDOW_MS,
  runWaitlistInvitationReminderSweep,
  sendWaitlistInvitationReminder,
  sendWaitlistWithdrawnNotice,
  waitlistClientEmailsActivated,
  type WaitlistNoticeDeps,
} from "@/lib/waitlist/client-notices";

const STUDIO = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const INV = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-12-17T12:00:00.000Z");
const H = 3_600_000;
const iso = (offsetMs: number) => new Date(NOW.getTime() + offsetMs).toISOString();
const ON = { HONE_WAITLIST_CLIENT_EMAILS_ENABLED: "true" } as unknown as NodeJS.ProcessEnv;
const TOKENISH = /[a-f0-9]{64}|\/invitation\/|token/i;

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let studioColumnsMissing: boolean;
let claims: Map<string, string>;
let suppress: Map<string, number>;
let claimError: unknown;
let rpcLog: string[];
let sent: Array<{ eventScope: string; to: string; subject: string; text: string; html: string }>;
let afterClaim: (() => void) | null;

function fakeAdmin() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let columns = "";
      const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const q: Record<string, unknown> = {
        select: (c: string) => { columns = c; return q; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
        gt: (c: string, v: string) => { filters.push((r) => String(r[c]) > v); return q; },
        lte: (c: string, v: string) => { filters.push((r) => String(r[c]) <= v); return q; },
        limit: () => Promise.resolve({ data: rows(), error: null }),
        maybeSingle: () => {
          if (table === "studios" && studioColumnsMissing && /send_waitlist_/.test(columns)) {
            const col = /send_waitlist_\w+/.exec(columns)![0];
            return Promise.resolve({ data: null, error: { code: "42703", message: `column studios.${col} does not exist` } });
          }
          return Promise.resolve({ data: rows()[0] ?? null, error: null });
        },
        then: (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(f, r),
      };
      return q;
    },
    rpc(name: string, a: Record<string, unknown>) {
      rpcLog.push(name);
      const key = `${a.p_template_key}/${a.p_dedupe_key}`;
      if (name === "claim_client_email_send") {
        if (claimError) return Promise.resolve({ data: null, error: claimError });
        const st = claims.get(key);
        if (st === "sent" || st === "claimed") return Promise.resolve({ data: "duplicate", error: null });
        if (typeof a.p_suppress_key === "string" && suppress.has(a.p_suppress_key)) return Promise.resolve({ data: "suppressed", error: null });
        claims.set(key, "claimed");
        afterClaim?.();
        return Promise.resolve({ data: "claimed", error: null });
      }
      claims.set(key, a.p_sent ? "sent" : "failed");
      return Promise.resolve({ data: true, error: null });
    },
  };
}

function deps(env: NodeJS.ProcessEnv | undefined = ON): WaitlistNoticeDeps {
  const admin = fakeAdmin();
  return {
    admin: admin as never,
    env,
    now: () => NOW,
    send: async (m) => {
      sent.push(m as never);
      return { ok: true };
    },
  };
}

// Claim with suppression: once a withdrawn notice is sent for an entry, a later one in the window is suppressed.
function rememberSuppression() {
  for (const [k, v] of claims) if (v === "sent" && k.startsWith("waitlist_invitation_withdrawn/entry:")) suppress.set(`waitlist_entry:${k.split(":")[1]}`, 1);
}

function invitation(over: Row = {}): Row {
  return {
    id: INV, studio_id: STUDIO, entry_id: ENTRY, issued_at: iso(-60 * H), expires_at: iso(12 * H),
    redeemed_at: null, expired_at: null, released_at: null, declined_at: null, closed_at: null, ...over,
  };
}

beforeEach(() => {
  tables = {
    studios: [{ id: STUDIO, name: "Synthetic Studio", timezone: "America/Toronto", owner_email: "owner@example.invalid", postcare_contact_email: null, send_waitlist_invitation_reminder_email: true, send_waitlist_withdrawn_email: true }],
    new_client_waitlist_invitations: [invitation()],
    new_client_waitlist_entries: [{ id: ENTRY, studio_id: STUDIO, status: "invited", email: "prospect@example.invalid", released_at: null, removed_at: null }],
    waitlist_followups: [],
  };
  studioColumnsMissing = false;
  claims = new Map();
  suppress = new Map();
  claimError = null;
  rpcLog = [];
  sent = [];
  afterClaim = null;
});

const remind = (env?: NodeJS.ProcessEnv) => sendWaitlistInvitationReminder({ studioId: STUDIO, invitationId: INV }, deps(env));

describe("waitlist client emails: ship disabled", () => {
  it("are off unless the deployment variable is exactly \"true\"; nothing is read, claimed or sent", async () => {
    delete process.env.HONE_WAITLIST_CLIENT_EMAILS_ENABLED;
    expect(waitlistClientEmailsActivated()).toBe(false);
    for (const env of [{}, { HONE_WAITLIST_CLIENT_EMAILS_ENABLED: "1" }] as unknown as NodeJS.ProcessEnv[]) {
      expect(await remind(env)).toBe("disabled");
      expect(await sendWaitlistWithdrawnNotice({ studioId: STUDIO, entryId: ENTRY, action: "release" }, deps(env))).toBe("disabled");
      expect(await runWaitlistInvitationReminderSweep(deps(env))).toEqual({ activated: false, considered: 0, outcomes: {} });
    }
    expect(rpcLog).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("activated, each email still needs its own owner switch (default off)", async () => {
    tables.studios[0].send_waitlist_invitation_reminder_email = false;
    tables.studios[0].send_waitlist_withdrawn_email = null;
    expect(await remind()).toBe("studio_switch_off");
    tables.new_client_waitlist_entries[0].status = "released";
    expect(await sendWaitlistWithdrawnNotice({ studioId: STUDIO, entryId: ENTRY, action: "release" }, deps())).toBe("studio_switch_off");
    expect(sent).toEqual([]);
  });

  it("0522 not applied (missing switch column) reads as off, never an error", async () => {
    studioColumnsMissing = true;
    expect(await remind()).toBe("studio_switch_off");
    expect(await sendWaitlistWithdrawnNotice({ studioId: STUDIO, entryId: ENTRY, action: "remove" }, deps())).toBe("studio_switch_off");
    expect(sent).toEqual([]);
  });
});

describe("invitation reminder", () => {
  it("sends once for a live, due invitation; a second run is a duplicate", async () => {
    expect(await remind()).toBe("sent");
    expect(await remind()).toBe("duplicate");
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("prospect@example.invalid");
    expect(sent[0].eventScope).toBe(`waitlist_invitation_reminder/${INV}`);
  });

  it("carries the expiry and points to the original email, with no link and no token", async () => {
    await remind();
    const { subject, text, html } = sent[0];
    expect(subject).toContain("Reminder: your invitation to book with Synthetic Studio expires soon");
    expect(text).toContain("expires ");
    expect(text).toContain("open the invitation email we sent you on Monday, December 14");
    expect(text).toContain("this reminder does not include the link");
    expect(html).not.toMatch(/<a\s/i);
    expect(text + html).not.toMatch(TOKENISH);
  });

  it("never reminds about a redeemed (booked), declined, withdrawn, closed or expired invitation", async () => {
    const cases: Array<[Row, string]> = [
      [{ redeemed_at: iso(-H) }, "booked"],
      [{ declined_at: iso(-H) }, "stale"],
      [{ released_at: iso(-H) }, "stale"],
      [{ closed_at: iso(-H) }, "stale"],
      [{ expired_at: iso(-H) }, "stale"],
      [{ expires_at: iso(-H) }, "stale"],
      [{ expires_at: iso(30 * 60_000) }, "stale"],
    ];
    for (const [over, outcome] of cases) {
      tables.new_client_waitlist_invitations = [invitation(over)];
      expect(await remind(), JSON.stringify(over)).toBe(outcome);
    }
    expect(sent).toEqual([]);
    expect(rpcLog).toEqual([]);
  });

  it("is not due too early: more than a day left, or issued only a moment ago", async () => {
    tables.new_client_waitlist_invitations = [invitation({ expires_at: iso(REMINDER_WINDOW_MS + H) })];
    expect(await remind()).toBe("not_due");
    tables.new_client_waitlist_invitations = [invitation({ issued_at: iso(-(REMINDER_MIN_AGE_MS - H)) })];
    expect(await remind()).toBe("not_due");
    expect(sent).toEqual([]);
  });

  it("never reminds about a superseded invitation (a newer one was issued to the same person)", async () => {
    tables.new_client_waitlist_invitations = [invitation(), invitation({ id: "55555555-5555-4555-8555-555555555555", issued_at: iso(-10 * H), released_at: iso(-H) })];
    expect(await remind()).toBe("superseded");
  });

  it("skips a person who booked (converted), left the invited state, asked to withdraw, or has no usable address", async () => {
    tables.new_client_waitlist_entries[0].status = "converted";
    expect(await remind()).toBe("booked");
    tables.new_client_waitlist_entries[0].status = "removed";
    expect(await remind()).toBe("stale");
    tables.new_client_waitlist_entries[0].status = "invited";
    tables.waitlist_followups = [{ id: "f1", studio_id: STUDIO, entry_id: ENTRY, kind: "withdrawal" }];
    expect(await remind()).toBe("client_requested");
    tables.waitlist_followups = [];
    tables.new_client_waitlist_entries[0].email = "";
    expect(await remind()).toBe("no_recipient");
    expect(sent).toEqual([]);
  });

  it("an invitation redeemed between the claim and the send is not reminded", async () => {
    afterClaim = () => { tables.new_client_waitlist_invitations[0].redeemed_at = iso(0); };
    expect(await remind()).toBe("send_failed");
    expect(sent).toEqual([]);
  });

  it("without the 0514 claim store nothing is sent", async () => {
    claimError = { code: "PGRST202", message: "function not found" };
    expect(await remind()).toBe("claim_failed");
    expect(sent).toEqual([]);
  });

  it("the sweep reminds each due invitation once, across repeated runs", async () => {
    const first = await runWaitlistInvitationReminderSweep(deps());
    const second = await runWaitlistInvitationReminderSweep(deps());
    expect(first).toEqual({ activated: true, considered: 1, outcomes: { sent: 1 } });
    expect(second.outcomes).toEqual({ duplicate: 1 });
    expect(sent).toHaveLength(1);
  });
});

describe("withdrawn / removed notice", () => {
  const withdraw = (action: "release" | "remove") => sendWaitlistWithdrawnNotice({ studioId: STUDIO, entryId: ENTRY, action }, deps());

  it("an owner withdrawing a live invitation sends the 'invitation withdrawn' notice, once", async () => {
    const at = iso(-60_000);
    tables.new_client_waitlist_invitations = [invitation({ released_at: at })];
    Object.assign(tables.new_client_waitlist_entries[0], { status: "released", released_at: at });
    expect(await withdraw("release")).toBe("sent");
    expect(await withdraw("release")).toBe("duplicate");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain("Your invitation to book with Synthetic Studio was withdrawn");
    expect(sent[0].text).toContain("The link in that email no longer works.");
    expect(sent[0].text + sent[0].html).not.toMatch(TOKENISH);
  });

  it("releasing someone who held no live invitation, or removing them, sends the 'no longer on the waitlist' notice", async () => {
    tables.new_client_waitlist_invitations = [];
    Object.assign(tables.new_client_waitlist_entries[0], { status: "released", released_at: iso(-60_000) });
    await withdraw("release");
    expect(sent[0].subject).toContain("You're no longer on the Synthetic Studio waitlist");
    sent = [];
    claims.clear();
    Object.assign(tables.new_client_waitlist_entries[0], { status: "removed", removed_at: iso(-30_000) });
    await withdraw("remove");
    expect(sent[0].text).toContain("has taken you off its waitlist");
  });

  it("a release followed by a removal of the same person is one notice, not two (0514 suppression)", async () => {
    const at = iso(-60_000);
    tables.new_client_waitlist_invitations = [invitation({ released_at: at })];
    Object.assign(tables.new_client_waitlist_entries[0], { status: "released", released_at: at });
    expect(await withdraw("release")).toBe("sent");
    rememberSuppression();
    Object.assign(tables.new_client_waitlist_entries[0], { status: "removed", removed_at: iso(0) });
    expect(await withdraw("remove")).toBe("suppressed");
    expect(sent).toHaveLength(1);
  });

  it("no notice when the person already booked: a redeemed invitation or a converted entry", async () => {
    tables.new_client_waitlist_invitations = [invitation({ redeemed_at: iso(-H) })];
    Object.assign(tables.new_client_waitlist_entries[0], { status: "removed", removed_at: iso(0) });
    expect(await withdraw("remove")).toBe("booked");
    tables.new_client_waitlist_entries[0].status = "converted";
    expect(await withdraw("remove")).toBe("booked");
    expect(sent).toEqual([]);
  });

  it("no notice when the entry no longer shows the action (stale), or the person asked to leave", async () => {
    tables.new_client_waitlist_entries[0].status = "waiting";
    expect(await withdraw("release")).toBe("stale");
    Object.assign(tables.new_client_waitlist_entries[0], { status: "removed", removed_at: iso(0) });
    tables.waitlist_followups = [{ id: "f1", studio_id: STUDIO, entry_id: ENTRY, kind: "withdrawal" }];
    expect(await withdraw("remove")).toBe("client_requested");
    expect(sent).toEqual([]);
    expect(rpcLog).toEqual([]);
  });
});

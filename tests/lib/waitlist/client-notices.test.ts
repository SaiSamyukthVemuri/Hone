// HON-311 emails 3 and 4: the waitlist invitation reminder and the withdrawn/removed notice. Both ship off.
// Synthetic data only; the database and the 0514 claim store are in-memory fakes, nothing reaches a provider.
import { beforeEach, describe, expect, it, vi } from "vitest";

const alerts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: Record<string, unknown>) => { alerts.push(a); } }));

import {
  REMINDER_MIN_AGE_MS,
  REMINDER_SWEEP_BUDGET_MS,
  REMINDER_SWEEP_PAGE,
  REMINDER_WINDOW_MS,
  runWaitlistInvitationReminderSweep,
  sendWaitlistInvitationReminder,
  sendWaitlistWithdrawnNotice,
  sendWaitlistWithdrawnNoticeSafely,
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
let suppressKeys: Map<string, string>;
let sendOk: boolean;
let claimError: unknown;
let recordError: unknown;
let rpcLog: string[];
let readLog: string[];
let readError: unknown;
let sent: Array<{ eventScope: string; to: string; subject: string; text: string; html: string }>;
let afterClaim: (() => void) | null;

// Like the real database: service_role holds nothing on the waitlist tables, so the emails read them only through 0522's three
// functions, which this fake mirrors (studio-scoped, switch and claim aware, paged by expiry then id).
const SERVICE_ROLE_DENIED = new Set(["new_client_waitlist_entries", "new_client_waitlist_invitations", "waitlist_followups"]);
const TERMINAL = ["redeemed_at", "expired_at", "released_at", "declined_at", "closed_at"];
const invitationsOf = (entryId: unknown, studioId: unknown) => tables.new_client_waitlist_invitations.filter((i) => i.entry_id === entryId && i.studio_id === studioId);
const askedToLeave = (entryId: unknown, studioId: unknown) =>
  tables.waitlist_followups.some((f) => f.entry_id === entryId && f.studio_id === studioId && f.kind === "withdrawal" && f.status !== "kept");
const reads: Record<string, (a: Record<string, unknown>) => Row[]> = {
  read_waitlist_invitation_for_client_email: (a) => {
    const i = tables.new_client_waitlist_invitations.find((x) => x.id === a.p_invitation_id && x.studio_id === a.p_studio_id);
    const e = i && tables.new_client_waitlist_entries.find((x) => x.id === i.entry_id && x.studio_id === i.studio_id);
    if (!i || !e) return [];
    return [{ ...i, superseded: invitationsOf(i.entry_id, i.studio_id).some((n) => n.id !== i.id && String(n.issued_at) >= String(i.issued_at)),
      entry_status: e.status, entry_email: e.email, withdrawal_requested: askedToLeave(i.entry_id, i.studio_id) }];
  },
  read_waitlist_entry_for_client_email: (a) => {
    const e = tables.new_client_waitlist_entries.find((x) => x.id === a.p_entry_id && x.studio_id === a.p_studio_id);
    if (!e) return [];
    const own = invitationsOf(e.id, e.studio_id);
    return [{ ...e, redeemed: own.some((i) => i.redeemed_at), withdrawal_requested: askedToLeave(e.id, e.studio_id),
      withdrawn_invitation_id: own.find((i) => i.released_at && i.released_at === e.released_at)?.id ?? null }];
  },
  list_waitlist_invitations_to_remind: (a) => {
    const at = (r: Row) => `${r.expires_at}|${r.id}`;
    return tables.new_client_waitlist_invitations
      .filter((i) => TERMINAL.every((c) => !i[c]) && i.delivery_disposition && i.delivery_disposition !== "refused")
      .filter((i) => String(i.expires_at) > String(a.p_expires_after) && String(i.expires_at) <= String(a.p_expires_by) && String(i.issued_at) <= String(a.p_issued_by))
      .filter((i) => tables.studios.some((s) => s.id === i.studio_id && s.send_waitlist_invitation_reminder_email === true))
      .filter((i) => tables.new_client_waitlist_entries.some((e) => e.id === i.entry_id && e.status === "invited"))
      .filter((i) => claims.get(`waitlist_invitation_reminder/invitation:${i.id}`) !== "sent")
      .filter((i) => a.p_after_id === null || at(i) > `${a.p_after_expires_at}|${a.p_after_id}`)
      .sort((x, y) => (at(x) < at(y) ? -1 : 1))
      .slice(0, Number(a.p_limit))
      .map((i) => ({ id: i.id, studio_id: i.studio_id, expires_at: i.expires_at }));
  },
};

function fakeAdmin() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let columns = "";
      const q: Record<string, unknown> = {
        select: (c: string) => { columns = c; return q; },
        eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
        maybeSingle: () => {
          if (SERVICE_ROLE_DENIED.has(table)) {
            return Promise.resolve({ data: null, error: { code: "42501", message: `permission denied for table ${table}` } });
          }
          if (table === "studios" && studioColumnsMissing && /send_waitlist_/.test(columns)) {
            const col = /send_waitlist_\w+/.exec(columns)![0];
            return Promise.resolve({ data: null, error: { code: "42703", message: `column studios.${col} does not exist` } });
          }
          return Promise.resolve({ data: (tables[table] ?? []).find((x) => filters.every((f) => f(x))) ?? null, error: null });
        },
      };
      return q;
    },
    rpc(name: string, a: Record<string, unknown>) {
      if (reads[name]) {
        readLog.push(name);
        return Promise.resolve(readError ? { data: null, error: readError } : { data: reads[name](a), error: null });
      }
      rpcLog.push(name);
      const key = `${a.p_template_key}/${a.p_dedupe_key}`;
      if (name === "claim_client_email_send") {
        if (claimError) return Promise.resolve({ data: null, error: claimError });
        const st = claims.get(key);
        if (st === "sent" || st === "claimed") return Promise.resolve({ data: st === "sent" ? "duplicate" : "in_flight", error: null });
        if (typeof a.p_suppress_key === "string") {
          if ([...suppressKeys].some(([k, s]) => k !== key && s === a.p_suppress_key && claims.get(k) === "sent")) return Promise.resolve({ data: "suppressed", error: null });
          suppressKeys.set(key, a.p_suppress_key);
        }
        claims.set(key, "claimed");
        afterClaim?.();
        return Promise.resolve({ data: "claimed", error: null });
      }
      if (recordError) return Promise.resolve({ data: null, error: recordError });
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
      return { ok: sendOk };
    },
  };
}

function invitation(over: Row = {}): Row {
  return {
    id: INV, studio_id: STUDIO, entry_id: ENTRY, issued_at: iso(-60 * H), expires_at: iso(12 * H),
    redeemed_at: null, expired_at: null, released_at: null, declined_at: null, closed_at: null,
    delivery_disposition: "accepted", ...over,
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
  suppressKeys = new Map();
  sendOk = true;
  alerts.length = 0;
  claimError = null;
  recordError = null;
  rpcLog = [];
  readLog = [];
  readError = null;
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
      expect(await runWaitlistInvitationReminderSweep(deps(env))).toEqual({ activated: false, considered: 0, outcomes: {}, complete: true });
    }
    expect(rpcLog).toEqual([]);
    expect(readLog).toEqual([]);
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

  it("a reminder whose result is not recorded is counted apart from sent ones", async () => {
    recordError = { code: "57014" };
    const { outcomes } = await runWaitlistInvitationReminderSweep(deps());
    expect(outcomes.sent).toBeUndefined();
    expect(outcomes.send_unrecorded).toBe(sent.length);
    expect(sent.length).toBeGreaterThan(0);
  });

  it("the sweep reminds each due invitation once, across repeated runs", async () => {
    const first = await runWaitlistInvitationReminderSweep(deps());
    const second = await runWaitlistInvitationReminderSweep(deps());
    expect(first).toEqual({ activated: true, considered: 1, outcomes: { sent: 1 }, complete: true });
    expect(second).toEqual({ activated: true, considered: 0, outcomes: {}, complete: true });
    expect(sent).toHaveLength(1);
  });

  const many = (count: number, studioId = STUDIO, prefix = "a") => {
    for (let n = 0; n < count; n += 1) {
      const id = `${prefix}${String(n).padStart(4, "0")}`;
      tables.new_client_waitlist_invitations.push(invitation({ id: `inv-${id}`, entry_id: `entry-${id}`, studio_id: studioId, expires_at: iso(2 * H) }));
      tables.new_client_waitlist_entries.push({ id: `entry-${id}`, studio_id: studioId, status: "invited", email: `${id}@example.invalid`, released_at: null, removed_at: null });
    }
  };

  it("more due invitations than one page are all reminded in one run, once each", async () => {
    many(REMINDER_SWEEP_PAGE * 2 + 5);
    const run = await runWaitlistInvitationReminderSweep(deps());
    expect(run).toEqual({ activated: true, considered: REMINDER_SWEEP_PAGE * 2 + 6, outcomes: { sent: REMINDER_SWEEP_PAGE * 2 + 6 }, complete: true });
    expect(new Set(sent.map((m) => m.to)).size).toBe(sent.length);
  });

  it("a page full of people who cannot be reminded does not hold back the next one", async () => {
    many(REMINDER_SWEEP_PAGE);
    for (const e of tables.new_client_waitlist_entries.slice(1)) tables.waitlist_followups.push({ id: `f-${e.id}`, studio_id: STUDIO, entry_id: e.id, kind: "withdrawal" });
    const run = await runWaitlistInvitationReminderSweep(deps());
    expect(run.outcomes).toEqual({ client_requested: REMINDER_SWEEP_PAGE, sent: 1 });
    expect(sent.map((m) => m.to)).toEqual(["prospect@example.invalid"]);
  });

  it("studios with the switch off take no place in the page", async () => {
    const other = "99999999-9999-4999-8999-999999999999";
    tables.studios.push({ ...tables.studios[0], id: other, send_waitlist_invitation_reminder_email: false });
    many(REMINDER_SWEEP_PAGE + 1, other);
    const run = await runWaitlistInvitationReminderSweep(deps());
    expect(run).toMatchObject({ considered: 1, outcomes: { sent: 1 } });
  });

  it("a run that reaches its time budget stops, says so, and the next run finishes without repeating anyone", async () => {
    many(4);
    let t = 0;
    const first = await runWaitlistInvitationReminderSweep(deps(), () => (t += REMINDER_SWEEP_BUDGET_MS / 3));
    expect(first.complete).toBe(false);
    expect(first.considered).toBeGreaterThan(0);
    const second = await runWaitlistInvitationReminderSweep(deps());
    expect(second.complete).toBe(true);
    expect(sent).toHaveLength(5);
    expect(new Set(sent.map((m) => m.to)).size).toBe(5);
  });

  it("an invitation whose own email was refused or never sent is not reminded: there is no email to point to", async () => {
    for (const delivery_disposition of ["refused", null]) {
      tables.new_client_waitlist_invitations = [invitation({ delivery_disposition })];
      expect(await remind()).toBe("not_delivered");
      expect((await runWaitlistInvitationReminderSweep(deps())).considered).toBe(0);
    }
    expect(sent).toEqual([]);
  });

  it("another studio cannot remind about this invitation", async () => {
    const other = "99999999-9999-4999-8999-999999999999";
    tables.studios.push({ ...tables.studios[0], id: other });
    expect(await sendWaitlistInvitationReminder({ studioId: other, invitationId: INV }, deps())).toBe("read_failed");
    expect(await sendWaitlistWithdrawnNotice({ studioId: other, entryId: ENTRY, action: "release" }, deps())).toBe("read_failed");
    expect(sent).toEqual([]);
  });

  it("while Hone has closed the studio nobody is reminded or told, nothing is claimed, and the reminder goes out after it reopens", async () => {
    tables.studios[0].hone_closed_at = iso(-H);
    expect(await remind()).toBe("studio_closed");
    expect(await sendWaitlistWithdrawnNoticeSafely({ studioId: STUDIO, entryId: ENTRY, action: "release" }, deps())).toBe("studio_closed");
    expect([rpcLog, sent, alerts]).toEqual([[], [], []]);
    tables.studios[0].hone_closed_at = null;
    expect(await remind()).toBe("sent");
  });

  it("a refused read sends nothing and claims nothing", async () => {
    readError = { code: "42501", message: "permission denied" };
    expect(await remind()).toBe("read_failed");
    await expect(runWaitlistInvitationReminderSweep(deps())).rejects.toThrow("waitlist_reminder_sweep_read_failed");
    expect(rpcLog).toEqual([]);
    expect(sent).toEqual([]);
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
    Object.assign(tables.new_client_waitlist_entries[0], { status: "removed", removed_at: iso(0) });
    expect(await withdraw("remove")).toBe("suppressed");
    expect(sent).toHaveLength(1);
  });

  it("withdrawing a NEW invitation days later sends its own notice", async () => {
    const release = (id: string, at: string) => {
      tables.new_client_waitlist_invitations.push(invitation({ id, released_at: at }));
      Object.assign(tables.new_client_waitlist_entries[0], { status: "released", released_at: at });
      return withdraw("release");
    };
    tables.new_client_waitlist_invitations = [];
    expect(await release(INV, iso(-240 * H))).toBe("sent");
    expect(await release("55555555-5555-4555-8555-555555555555", iso(-60_000))).toBe("sent");
    expect(sent).toHaveLength(2);
    Object.assign(tables.new_client_waitlist_entries[0], { status: "removed", removed_at: iso(0) });
    expect(await withdraw("remove")).toBe("suppressed");
  });

  describe("a notice that does not go", () => {
    const safely = (action: "release" | "remove" = "release") => sendWaitlistWithdrawnNoticeSafely({ studioId: STUDIO, entryId: ENTRY, action }, deps());
    beforeEach(() => {
      Object.assign(tables.new_client_waitlist_entries[0], { status: "released", released_at: iso(-60_000) });
    });

    it.each([
      ["send_failed", () => { sendOk = false; }],
      ["read_failed", () => { readError = { code: "57014" }; }],
      ["claim_failed", () => { claimError = { code: "57014" }; }],
      ["send_unrecorded", () => { recordError = { code: "57014" }; }],
    ] as const)("%s raises one alert naming the entry and no address", async (outcome, arrange) => {
      arrange();
      expect(await safely()).toBe(outcome);
      expect(alerts).toEqual([expect.objectContaining({
        severity: "warning", event: "waitlist_withdrawn_email_unconfirmed", studioId: STUDIO,
        safeDetails: { email_template: "waitlist_invitation_withdrawn", waitlist_entry: ENTRY, action: "release", outcome },
      })]);
      expect(JSON.stringify(alerts)).not.toContain("prospect@");
    });

    it("a sent, repeated, switched-off or inactive notice raises none", async () => {
      expect(await safely()).toBe("sent");
      expect(await safely()).toBe("duplicate");
      tables.studios[0].send_waitlist_withdrawn_email = false;
      sendOk = false;
      expect(await safely()).toBe("studio_switch_off");
      expect(await sendWaitlistWithdrawnNoticeSafely({ studioId: STUDIO, entryId: ENTRY, action: "release" }, deps({} as NodeJS.ProcessEnv))).toBe("disabled");
      expect(alerts).toEqual([]);
    });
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

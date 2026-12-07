// Golden path: waitlist. The spec is tests/golden/models/waitlist.model.ts.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { latestCheckValues, latestSqlFunction } from "../../scripts/golden-paths.mjs";
import { check, mutate } from "./machine";
import { OUTCOMES, REPLACE_ROUND_ALLOWANCE, STATUSES, consumed, makeWaitlistModel, replace, statusesOf, waitlistModel as model, type Entry, type Invitation, type World } from "./models/waitlist.model";

// One exhaustive run feeds every assertion below that needs the full space.
const full = check(model, { statusOf: statusesOf });

// Every migration read once, comments stripped (the per-call scans of the registry helpers cost ~70 ms each).
const MIGRATIONS = "supabase/migrations";
const strip = (sql: string) => sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
const SQL = readdirSync(MIGRATIONS)
  .filter((x) => /^\d{4}_.+\.sql$/.test(x))
  .sort()
  .map((file) => ({ file, sql: strip(readFileSync(path.join(MIGRATIONS, file), "utf8")) }));
/** latestSqlFunction over the cached migrations: same rule (the last create ... as $tag$ ... $tag$). Pinned equal below. */
function fnText(name: string): string {
  let found: string | null = null;
  for (const { sql } of SQL) {
    for (const m of sql.matchAll(new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${name}\\s*\\(`, "gi"))) {
      const rest = sql.slice(m.index);
      const tag = /\bas\s+(\$\w*\$)/i.exec(rest);
      if (!tag) continue;
      const end = rest.indexOf(tag[1], tag.index + tag[0].length);
      if (end >= 0) found = rest.slice(0, end + tag[1].length);
    }
  }
  expect(found, `sql function ${name}`).not.toBeNull();
  return found!;
}
const at = (text: string, re: RegExp) => {
  const i = text.search(re);
  expect(i, `${re} not found`).toBeGreaterThanOrEqual(0);
  return i;
};
/** The four outcome columns a predicate requires to be null, as model outcome names. */
const nullOutcomes = (text: string) => [...new Set([...text.matchAll(/\b(?:\w+\.)?(redeemed|expired|released|declined)_at\s+is\s+null/g)].map((m) => m[1]))].sort();
const ENDED = OUTCOMES.filter((o) => o !== "live").sort();

describe("waitlist spec: every reachable state", () => {
  it("holds every invariant and every action can fire", () => {
    expect(full.violation, full.violation?.trace.join("\n")).toBeNull();
    expect([...full.fired].sort()).toEqual(model.actions.map((a) => a.name).sort());
    expect(full.states).toBeGreaterThan(10000);
  });
});

describe("waitlist spec is tied to the real code", () => {
  it("entry status domain equals new_client_waitlist_entries_status_check (no 'declined' entry status)", () => {
    expect(latestCheckValues({ constraint: "new_client_waitlist_entries_status_check", table: "new_client_waitlist_entries", column: "status" })?.values).toEqual([...STATUSES].sort());
  });

  it("the cached function reader agrees with the registry's latestSqlFunction", () => {
    expect(fnText("replace_waitlist_invitation")).toBe(latestSqlFunction("replace_waitlist_invitation")!.text);
  });

  it("the model's entry edges equal new_client_waitlist_entries_transition_guard exactly", () => {
    const fn = fnText("new_client_waitlist_entries_transition_guard");
    const listed = [...fn.matchAll(/\(\s*'(\w+)'\s*,\s*'(\w+)'\s*\)/g)].map((m) => `${m[1]}->${m[2]}`);
    const keyed = [...fn.matchAll(/old\.status\s*=\s*'(\w+)'\s+and\s+new\.status\s*=\s*'(\w+)'/g)].map((m) => `${m[1]}->${m[2]}`);
    expect(listed.length).toBeGreaterThan(0);
    // decline_waitlist_invitation_with_answers runs invited -> released -> waiting in one transaction; the model's one
    // atomic step records it as invited -> waiting, so expand it into the two writes the trigger sees.
    expect(fnText("decline_waitlist_invitation_with_answers")).toMatch(/set status = 'released'[\s\S]*?status = 'invited';[\s\S]*?set status = 'waiting'[\s\S]*?status = 'released';/);
    const modelEdges = [...full.edges].flatMap((e) => (e === "invited->waiting" ? ["invited->released", "released->waiting"] : [e]));
    expect([...new Set(modelEdges)].sort()).toEqual([...listed, ...keyed].sort());
  });

  it("one live invitation per entry, and at most one outcome: the index and CHECK the model's outcome field is", () => {
    let idx: string | null = null;
    for (const { sql } of SQL) for (const m of sql.matchAll(/create\s+unique\s+index\s+(?:if\s+not\s+exists\s+)?new_client_waitlist_invitations_one_live_per_entry\b([\s\S]*?);/gi)) idx = m[1];
    expect(idx).not.toBeNull();
    expect(idx!).toMatch(/\(\s*entry_id\s*\)/);
    expect(nullOutcomes(idx!)).toEqual(ENDED);
    let one: string | null = null;
    for (const { sql } of SQL) for (const m of sql.matchAll(/add\s+constraint\s+new_client_waitlist_invitations_one_terminal_outcome_check\s+check\s*\(([\s\S]*?)\)\s*;/gi)) one = m[1];
    expect([...new Set([...one!.matchAll(/(redeemed|expired|released|declined)_at\s+is\s+not\s+null/g)].map((m) => m[1]))].sort()).toEqual(ENDED);
    expect(one!).toMatch(/<=\s*1/);
  });

  it("issue: open round with room, claimed entry, no live invitation -> invited", () => {
    const scoped = fnText("issue_scoped_new_client_waitlist_invitation");
    expect(scoped).toMatch(/'no_round_open'/);
    expect(scoped).toMatch(/v_consumed\s*>=\s*v_allowance\s+then\s+return\s+query\s+select\s+'round_full'/);
    expect(scoped).toMatch(/issue_new_client_waitlist_invitation\(/);
    const base = fnText("issue_new_client_waitlist_invitation");
    expect(base).toMatch(/if\s+v_status\s*<>\s*'claimed'\s+then/);
    const already = /if\s+exists\s*\(([\s\S]*?)\)\s+then\s+return\s+query\s+select\s+'already_invited'/.exec(base)?.[1] ?? "";
    expect(nullOutcomes(already)).toEqual(ENDED);
    expect(base).toMatch(/set\s+status\s*=\s*'invited'[\s\S]*?status\s*=\s*'claimed'/);
    const used = fnText("waitlist_admission_round_consumed");
    expect(used).toMatch(/i\.redeemed_at is not null/);
    expect(used).toMatch(/i\.expires_at\s*>\s*clock_timestamp\(\)/);
  });

  it("redeem: live (no outcome), unexpired, proof capability matches", () => {
    const fn = fnText("redeem_new_client_waitlist_invitation_verified");
    const notLive = /if\s+(r\.redeemed_at[\s\S]*?)then\s+return\s+query\s+select\s+'not_live'/.exec(fn)?.[1] ?? "";
    expect([...new Set([...notLive.matchAll(/r\.(redeemed|expired|released|declined)_at\s+is\s+not\s+null/g)].map((m) => m[1]))].sort()).toEqual(ENDED);
    expect(notLive).toMatch(/r\.expires_at\s*<=\s*v_now/);
    expect(fn).toMatch(/'proof_required'/);
    expect(fn).toMatch(/r\.proof_capability_hash\s*<>\s*encode\(extensions\.digest\(p_raw_capability/);
    expect(fn).toMatch(/set\s+redeemed_at\s*=\s*v_now/);
  });

  it("redeem-and-book: redeem then book inside one exception block, so a refused booking rolls the redemption back", () => {
    const fn = fnText("redeem_and_book_waitlist_invitation");
    const block = /\bbegin\b([\s\S]*?)\bexception\s+when\s+sqlstate\s+'WA313'/i.exec(fn)?.[1] ?? "";
    const redeem = at(block, /redeem_new_client_waitlist_invitation_verified\(/);
    const book = at(block, /create_public_appointment_for_new_client\(/);
    const link = at(block, /insert\s+into\s+public\.waitlist_invitation_bookings/);
    expect(redeem).toBeLessThan(book);
    expect(book).toBeLessThan(link);
    expect(block).toMatch(/v_red\.result\s+is\s+distinct\s+from\s+'redeemed'\s+then\s+raise\s+exception/);
    expect(block).toMatch(/v_row\.appointment_id\s+is\s+null\s+then\s+raise\s+exception/);
    // the booking converts through record_new_client_waitlist_conversion: invited + a redeemed invitation
    expect(fnText("create_public_appointment_for_new_client")).toMatch(/create_waitlist_public_appointment\(/);
    expect(fnText("create_waitlist_public_appointment")).toMatch(/record_new_client_waitlist_conversion\(/);
    const conv = fnText("record_new_client_waitlist_conversion");
    expect(conv).toMatch(/set\s+status\s*=\s*'converted'[\s\S]*?status\s*=\s*'invited'\s+and\s+exists\s*\([\s\S]*?i\.redeemed_at\s+is\s+not\s+null/);
  });

  it("replace: refuses a redeemed, ended or elapsed invitation and an open follow-up, then release -> requeue -> claim -> issue", () => {
    const fn = fnText("replace_waitlist_invitation");
    expect(fn).toMatch(/v_status\s*<>\s*'invited'/);
    expect(fn).toMatch(/v_old\.redeemed_at is not null then\s+return query select 'invitation_redeemed'/);
    expect(fn).toMatch(/v_old\.expired_at is not null or v_old\.released_at is not null or v_old\.declined_at is not null then\s+return query select 'invitation_ended'/);
    expect(fn).toMatch(/v_old\.expires_at\s*<=\s*pg_catalog\.clock_timestamp\(\) then\s+return query select 'invitation_expired'/);
    expect(fn).toMatch(/f\.status = 'open'\) then\s+return query select 'pending_owner_review'/);
    const steps = ["release_new_client_waitlist_entry", "requeue_new_client_waitlist_entry", "claim_new_client_waitlist_entry", "issue_scoped_new_client_waitlist_invitation"].map((s) => at(fn, new RegExp(`public\\.${s}\\(`)));
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(fn).toMatch(new RegExp(`values\\s*\\(p_studio_id,\\s*${REPLACE_ROUND_ALLOWANCE},`));
  });

  it("release, requeue and expire refuse an entry that holds a redemption; remove refuses claimed, invited and converted", () => {
    expect(fnText("release_new_client_waitlist_entry")).toMatch(/status in \('claimed','invited','expired'\)\s+and not exists \([\s\S]*?redeemed_at is not null\)/);
    expect(fnText("requeue_new_client_waitlist_entry")).toMatch(/status in \('released','expired'\)\s+and not exists \([\s\S]*?redeemed_at is not null\)/);
    expect(fnText("expire_new_client_waitlist_invitation")).toMatch(/v_expires\s*>\s*v_decision_at then\s+return 'not_expired'/);
    const rm = fnText("remove_new_client_waitlist_entry");
    expect(rm).toMatch(/v_status in \('claimed','invited'\) then return 'release_required'/);
    expect(rm).toMatch(/v_status = 'converted' then return 'not_removable'/);
  });

  it("replace never refuses for a full round: it closes it and opens one with allowance 100 (over-invite)", () => {
    const e = (status: Entry["status"]): Entry => ({ status, followupOpen: false, manualLinked: false, bookings: 0, everConverted: false });
    const inv = (entry: number, round: number): Invitation => ({ entry, round, outcome: "live", lapsed: false, redemptions: 0, booked: false, replaced: false });
    const w: World = { entries: [e("invited"), e("invited")], invs: [inv(0, 0), inv(1, 1)], rounds: [{ allowance: 1, open: false }, { allowance: 1, open: true }] };
    expect(consumed(w, 1)).toBe(1);
    const r = replace(w, 0)!;
    expect(r).not.toBeNull();
    expect(r.rounds.map((x) => [x.allowance, x.open])).toEqual([[1, false], [1, false], [REPLACE_ROUND_ALLOWANCE, true]]);
    expect(r.invs.map((x) => [x.outcome, x.round, x.replaced])).toEqual([["released", 0, true], ["live", 1, false], ["live", 2, false]]);
  });
});

describe("broken specs must fail: the checker catches each bug class", () => {
  const setInv = (w: World, i: number, p: Partial<Invitation>): World => ({ ...w, invs: w.invs.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const setEntry = (w: World, e: number, p: Partial<Entry>): World => ({ ...w, entries: w.entries.map((x, j) => (j === e ? { ...x, ...p, everConverted: x.everConverted || p.status === "converted" } : x)) });
  const hasRedeemed = (w: World, e: number) => w.invs.some((i) => i.entry === e && i.outcome === "redeemed");
  const cases: [string, ReturnType<typeof mutate<World>>, string][] = [
    ["redeem ignores liveness: a used token redeems again", mutate(model, "redeem", (w) => w.invs.flatMap((x, i) => ((x.outcome === "live" && !x.lapsed) || x.outcome === "redeemed" ? [setInv(w, i, { outcome: "redeemed", redemptions: x.redemptions + 1 })] : []))), "RedeemedAtMostOnce"],
    ["redeem ignores expires_at", mutate(model, "redeem", (w) => w.invs.flatMap((x, i) => (x.outcome === "live" ? [setInv(w, i, { outcome: "redeemed", redemptions: 1 })] : []))), "NoRedeemOrDeclineAfterExpiry"],
    [
      "replace issues a new invitation without releasing the old one",
      mutate(model, "replace", (w) =>
        w.invs.length >= 2 ? [] : w.invs.flatMap((x, i) => (x.outcome === "live" && !x.lapsed && w.entries[x.entry].status === "invited" ? [{ ...setInv(w, i, { replaced: true }), invs: [...setInv(w, i, { replaced: true }).invs, { ...x, replaced: false }] }] : [])),
      ),
      "OneLiveInvitationPerEntry",
    ],
    ["requeue ignores the redemption", mutate(model, "requeue", (w) => w.entries.flatMap((x, e) => (x.status === "released" || x.status === "expired" ? [setEntry(w, e, { status: "waiting" })] : []))), "RedeemedEntryNeverRequeued"],
    ["remove accepts a converted entry", mutate(model, "remove", (w) => w.entries.flatMap((x, e) => (["waiting", "released", "expired", "converted"].includes(x.status) ? [setEntry(w, e, { status: "removed" })] : []))), "ConvertedIsTerminal"],
    [
      "issue ignores the round allowance",
      mutate(model, "issue", (w) =>
        w.invs.length >= 2
          ? []
          : w.entries.flatMap((x, e) => {
              const r = w.rounds.findIndex((y) => y.open);
              if (r < 0 || x.status !== "claimed" || w.invs.some((i) => i.entry === e && i.outcome === "live")) return [];
              return [setEntry({ ...w, invs: [...w.invs, { entry: e, round: r, outcome: "live", lapsed: false, redemptions: 0, booked: false, replaced: false }] }, e, { status: "invited" })];
            }),
      ),
      "RoundAllowanceRespected",
    ],
    ["book-after-redeem ignores the entry status: a converted entry books again", mutate(model, "bookAfterRedeem", (w) => w.entries.flatMap((x, e) => (hasRedeemed(w, e) ? [setEntry(w, e, { status: "converted", bookings: x.bookings + 1 })] : []))), "OneBookingPerEntry"],
    [
      "redeem-and-book converts without redeeming: the token stays live on a converted entry",
      makeWaitlistModel({ redeemAndBook: (w, i) => (w.invs[i].outcome === "live" && !w.invs[i].lapsed && w.entries[w.invs[i].entry].status === "invited" ? setEntry(setInv(w, i, { booked: true }), w.invs[i].entry, { status: "converted", bookings: 1 }) : null) }),
      "LiveInvitationImpliesInvited",
    ],
  ];
  it.each(cases)("%s", (_name, mutant, invariant) => {
    const r = check(mutant);
    expect(r.violation?.invariant).toBe(invariant);
  });
});

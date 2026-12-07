import type { ActionResult, Invariant, Program, Step, Store, Tx } from "./lock-model";
export const STUDIOS = "studios";
export const ROUNDS = "studio_waitlist_admission_rounds";
export const ENTRIES = "new_client_waitlist_entries";
export const INVITATIONS = "new_client_waitlist_invitations";
export const MODELED_TABLES = [STUDIOS, ROUNDS, ENTRIES, INVITATIONS] as const;
export const INITIAL: Store = {
  "round:open": "X",
  invitations: "I",
  "inv:I:entry": "E",
  "inv:I:round": "X",
  "inv:I:state": "live",
  "entry:E:status": "invited",
  "entry:E:latest": "I",
  "entry:E2:status": "claimed",
  "entry:E2:latest": null,
};
const lock = (table: string, label: string, row: (tx: Tx) => string | null): Step => ({ kind: "lock", table, label, row });
const act = (label: string, run: (tx: Tx) => ActionResult): Step => ({ kind: "act", label, run });
const invitationIds = (tx: Tx) => (tx.read("invitations") ?? "").split(",").filter(Boolean);
function liveInvitationOf(tx: Tx, entry: string): string | null {
  return invitationIds(tx).find((id) => tx.read(`inv:${id}:entry`) === entry && tx.read(`inv:${id}:state`) === "live") ?? null;
}
export function insertInvitation(tx: Tx, id: string, entry: string, round: string | null, replaces: string | null): void {
  tx.write("invitations", [...invitationIds(tx), id].join(","));
  tx.write(`inv:${id}:entry`, entry);
  tx.write(`inv:${id}:round`, round);
  tx.write(`inv:${id}:state`, "live");
  tx.write(`inv:${id}:replaces`, replaces);
  tx.write(`entry:${entry}:latest`, id);
  tx.write(`entry:${entry}:status`, "invited");
}
function releaseSteps(entry: string, refusal: (code: string) => string): Step[] {
  return [
    lock(ENTRIES, `release: lock entry ${entry}`, () => entry),
    act("release: find the live invitation (unlocked)", (tx) => {
      tx.locals.live = liveInvitationOf(tx, entry);
    }),
    lock(INVITATIONS, "release: lock the live invitation", (tx) => tx.locals.live),
    act("release: stamp released", (tx) => {
      const live = tx.locals.live;
      if (live && tx.read(`inv:${live}:state`) === "live") tx.write(`inv:${live}:state`, "released");
      if (invitationIds(tx).some((id) => tx.read(`inv:${id}:entry`) === entry && tx.read(`inv:${id}:state`) === "redeemed")) {
        return { abort: refusal("already_redeemed") };
      }
      tx.write(`entry:${entry}:status`, "released");
    }),
  ];
}
const requeueAndClaim = (entry: string): Step =>
  act("requeue and claim the entry", (tx) => {
    tx.write(`entry:${entry}:status`, "claimed");
  });
function issueSteps(
  id: string,
  entry: string,
  replaces: (tx: Tx) => string | null,
  outcome: { committed: string; refusal: (code: string) => string },
): Step[] {
  return [
    lock(STUDIOS, "issue: lock studio", () => "S"),
    act("issue: find the open round (unlocked)", (tx) => {
      tx.locals.open = tx.read("round:open");
    }),
    lock(ROUNDS, "issue: lock the open round", (tx) => tx.locals.open),
    lock(ENTRIES, `issue: lock entry ${entry}`, () => entry),
    act("issue: insert the new invitation", (tx) => {
      if (tx.read(`entry:${entry}:status`) !== "claimed") return { abort: outcome.refusal("not_claimed") };
      if (liveInvitationOf(tx, entry)) return { abort: outcome.refusal("already_invited") };
      insertInvitation(tx, id, entry, tx.locals.open, replaces(tx));
    }),
    lock(INVITATIONS, "issue: stamp the new invitation's scope", () => id),
    act("issue: commit", () => ({ commit: outcome.committed })),
  ];
}
const REPLACE_OUTCOME = { committed: "replaced", refusal: (code: string) => `refused:${code}` };
export function redeem(invitation: string): Program {
  return {
    name: `redeem(${invitation})`,
    steps: [
      act("find the invitation's round (unlocked)", (tx) => {
        tx.locals.round = tx.read(`inv:${invitation}:round`);
      }),
      lock(ROUNDS, "lock the invitation's round", (tx) => tx.locals.round),
      lock(INVITATIONS, `lock invitation ${invitation}`, () => invitation),
      act("stamp redeemed", (tx) => {
        if (tx.read(`inv:${invitation}:state`) !== "live") return { abort: "not_live" };
        tx.write(`inv:${invitation}:state`, "redeemed");
        return { commit: "redeemed" };
      }),
    ],
  };
}
function replaceChecks(tx: Tx, entry: string, expected: string, discovered: string | null | undefined) {
  const old = tx.read(`entry:${entry}:latest`);
  if (tx.read(`entry:${entry}:status`) !== "invited" || old === null) return { abort: "no_live_invitation" };
  if (discovered !== undefined && old !== discovered) return { abort: "state_changed" };
  if (old !== expected) return { abort: "state_changed" };
  if (tx.read(`inv:${old}:state`) === "redeemed") return { abort: "invitation_redeemed" };
  if (discovered !== undefined && tx.read(`inv:${old}:state`) !== "live") return { abort: "invitation_ended" };
  tx.locals.old = old;
}
export function replace(entry: string, expected: string, name = "replace"): Program {
  return {
    name,
    steps: [
      lock(STUDIOS, "lock studio", () => "S"),
      act("find the latest invitation and its round (unlocked)", (tx) => {
        tx.locals.disc = tx.read(`entry:${entry}:latest`);
        tx.locals.discRound = tx.locals.disc ? tx.read(`inv:${tx.locals.disc}:round`) : null;
      }),
      lock(ROUNDS, "lock that round", (tx) => tx.locals.discRound),
      lock(ENTRIES, `lock entry ${entry}`, () => entry),
      act("re-read under the locks", (tx) => replaceChecks(tx, entry, expected, tx.locals.disc)),
      ...releaseSteps(entry, REPLACE_OUTCOME.refusal),
      requeueAndClaim(entry),
      ...issueSteps(`${name}:new`, entry, (tx) => tx.locals.old, REPLACE_OUTCOME),
    ],
  };
}
export function replace0363(entry: string, expected: string, name = "replace@0363"): Program {
  return {
    name,
    steps: [
      lock(STUDIOS, "lock studio", () => "S"),
      lock(ENTRIES, `lock entry ${entry}`, () => entry),
      act("read the latest invitation", (tx) => replaceChecks(tx, entry, expected, undefined)),
      ...releaseSteps(entry, REPLACE_OUTCOME.refusal),
      requeueAndClaim(entry),
      ...issueSteps(`${name}:new`, entry, (tx) => tx.locals.old, REPLACE_OUTCOME),
    ],
  };
}
export function decline(invitation: string): Program {
  return {
    name: `decline(${invitation})`,
    steps: [
      act("find the invitation's entry (unlocked, immutable)", (tx) => {
        tx.locals.entry = tx.read(`inv:${invitation}:entry`);
      }),
      lock(ENTRIES, "lock the entry", (tx) => tx.locals.entry),
      lock(INVITATIONS, `lock invitation ${invitation}`, () => invitation),
      act("stamp declined", (tx) => {
        if (tx.read(`inv:${invitation}:state`) !== "live") return { abort: "not_live" };
        tx.write(`inv:${invitation}:state`, "declined");
        tx.write(`entry:${tx.locals.entry}:status`, "declined");
        return { commit: "declined" };
      }),
    ],
  };
}
export function release(entry: string): Program {
  return {
    name: `release(${entry})`,
    steps: [...releaseSteps(entry, (code) => code), act("commit", () => ({ commit: "released" }))],
  };
}
export function admit(entry: string): Program {
  return {
    name: `admit(${entry})`,
    steps: [
      lock(STUDIOS, "lock studio", () => "S"),
      ...issueSteps(`admit(${entry}):new`, entry, () => null, { committed: "invited", refusal: (code) => code }),
    ],
  };
}
export const INVARIANTS: readonly Invariant[] = [
  {
    name: "an entry has at most one live invitation",
    holds: (db) => {
      const ids = (db.invitations ?? "").split(",").filter(Boolean);
      const live = ids.filter((id) => db[`inv:${id}:state`] === "live").map((id) => db[`inv:${id}:entry`]);
      return new Set(live).size === live.length;
    },
  },
  {
    name: "a redeemed invitation is never replaced",
    holds: (db) => {
      const ids = (db.invitations ?? "").split(",").filter(Boolean);
      return ids.every((id) => {
        const replaced = db[`inv:${id}:replaces`];
        return !replaced || db[`inv:${replaced}:state`] !== "redeemed";
      });
    },
  },
];

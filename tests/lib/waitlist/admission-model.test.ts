import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACTION_LABEL,
  ACTION_RESULT_STATUS,
  ADMISSION_ACTIONS,
  STATUS_LABEL,
  STATUS_MEANING,
  WAITLIST_ENTRY_STATUSES,
  actionAvailability,
  actionHelp,
  actionLabel,
  statusMeaning,
  type AdmissionAction,
  type WaitlistEntryStatus,
} from "@/lib/waitlist/admission-model";
const MIGRATION = readFileSync(
  join(process.cwd(), "supabase/migrations/0188_new_client_waitlist_invitations.sql"),
  "utf8",
);
describe("the vocabulary is the DATABASE's, derived not copied", () => {
  it("matches the shipped status CHECK exactly", () => {
    const m = MIGRATION.match(/check \(status in \(([^)]*)\)\)/);
    expect(m, "0188 no longer declares a status CHECK in the expected shape").toBeTruthy();
    const shipped = [...m![1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!);
    expect(shipped.length).toBeGreaterThanOrEqual(5);
    expect([...WAITLIST_ENTRY_STATUSES].sort()).toEqual([...shipped].sort());
  });
  it("every shipped status has a label and an operational meaning", () => {
    for (const s of WAITLIST_ENTRY_STATUSES) {
      expect(STATUS_LABEL[s], s).toBeTruthy();
      expect(STATUS_MEANING[s], s).toBeTruthy();
      expect(STATUS_MEANING[s].toLowerCase()).not.toBe(STATUS_LABEL[s].toLowerCase());
    }
  });
  it("`declined` is NOT a status, because the database has no such concept", () => {
    expect(MIGRATION.toLowerCase()).not.toMatch(/declin/);
    expect(WAITLIST_ENTRY_STATUSES).not.toContain("declined" as WaitlistEntryStatus);
  });
  it("`released` and `removed` stay distinguishable", () => {
    expect(STATUS_MEANING.released).not.toBe(STATUS_MEANING.removed);
    expect(STATUS_LABEL.released).not.toBe(STATUS_LABEL.removed);
  });
});
describe("the model offers only actions a studio can actually perform", () => {
  it("is exactly the six wired lifecycle commands", () => {
    expect([...ADMISSION_ACTIONS]).toEqual([
      "claim",
      "expire",
      "release",
      "requeue",
      "remove",
      "close",
    ]);
    for (const unwired of ["invite", "reinvite"]) {
      expect(ADMISSION_ACTIONS as ReadonlyArray<string>).not.toContain(unwired);
      expect(Object.keys(ACTION_LABEL)).not.toContain(unwired);
    }
    for (const action of ADMISSION_ACTIONS) expect(ACTION_LABEL[action], action).toBeTruthy();
  });
});
function labelOutcomes(
  label: (a: AdmissionAction, s: WaitlistEntryStatus) => string,
): Map<string, Set<WaitlistEntryStatus>> {
  const byLabel = new Map<string, Set<WaitlistEntryStatus>>();
  for (const status of WAITLIST_ENTRY_STATUSES) {
    for (const action of ADMISSION_ACTIONS) {
      if (action === "claim") continue;
      if (!actionAvailability(action, status, { invitationElapsed: true }).available) {
        continue;
      }
      const key = label(action, status);
      if (!byLabel.has(key)) byLabel.set(key, new Set());
      byLabel.get(key)!.add(ACTION_RESULT_STATUS[action]);
    }
  }
  return byLabel;
}
describe("the practitioner's vocabulary is not the implementation's", () => {
  it("NO rendered vocabulary leaks a transition word; `claimed` is READY TO INVITE", () => {
    expect(STATUS_LABEL.claimed).toBe("Ready to invite");
    expect(STATUS_MEANING.claimed).not.toMatch(/\bheld\b/i);
    for (const status of WAITLIST_ENTRY_STATUSES) {
      expect(STATUS_LABEL[status], status).not.toMatch(/\bclaim/i);
      expect(STATUS_MEANING[status], status).not.toMatch(/\bclaim/i);
    }
    expect(Object.keys(STATUS_LABEL)).toHaveLength(WAITLIST_ENTRY_STATUSES.length);
  });
  it("RELEASE READS DIFFERENTLY depending on what it ends", () => {
    expect(actionLabel("release", "claimed")).toBe("Set aside");
    expect(actionLabel("release", "invited")).toBe("Cancel invitation");
  });
  it("RELEASE NEVER CLAIMS TO RETURN ANYONE TO THE WAITLIST", () => {
    expect(ACTION_RESULT_STATUS.release).toBe("released");
    expect(ACTION_RESULT_STATUS.requeue).toBe("waiting");
    for (const status of WAITLIST_ENTRY_STATUSES) {
      expect(actionLabel("release", status), status).not.toMatch(/return to waitlist/i);
    }
    for (const status of ["expired", "released"] as const) {
      expect(actionLabel("requeue", status)).toBe("Return to waitlist");
    }
  });
  it("the outcome table AGREES WITH THE SHIPPED SQL, derived not asserted", () => {
    const m0189 = readFileSync(
      join(process.cwd(), "supabase/migrations/0189_waitlist_invitation_wall_clock_expiry.sql"),
      "utf8",
    );
    const release = m0189.slice(
      m0189.indexOf("function public.release_new_client_waitlist_entry"),
    );
    expect(release.length).toBeGreaterThan(200);
    expect(release).toMatch(/set status = 'released'/);
    expect(release).not.toMatch(/set status = 'waiting'/);
    const requeue = MIGRATION.slice(
      MIGRATION.indexOf("function public.requeue_new_client_waitlist_entry"),
    );
    expect(requeue.length).toBeGreaterThan(200);
    expect(requeue).toMatch(/set status\s+= 'waiting'/);
  });
  it("TWO CONTROLS THAT DO DIFFERENT THINGS CAN NEVER SHARE A LABEL", () => {
    const outcomesByLabel = labelOutcomes((a, s) => actionLabel(a, s));
    for (const [label, outcomes] of outcomesByLabel) {
      expect(
        [...outcomes],
        `"${label}" is shown on controls that leave the entry in different states`,
      ).toHaveLength(1);
    }
    expect(outcomesByLabel.size).toBeGreaterThan(2);
    expect([...outcomesByLabel.keys()]).toContain("Return to waitlist");
  });
  it("NEGATIVE CONTROL — the OLD labelling is caught by that rule", () => {
    const oldLabel = (a: AdmissionAction, s: WaitlistEntryStatus) =>
      a === "release" && s === "claimed" ? "Return to waitlist" : actionLabel(a, s);
    const outcomesByLabel = labelOutcomes(oldLabel);
    const shared = outcomesByLabel.get("Return to waitlist")!;
    expect(shared, "the old copy must collide, or this control proves nothing").toBeDefined();
    expect([...shared].sort()).toEqual(["released", "waiting"]);
  });
  it("SET ASIDE carries the consequence its verb does not", () => {
    const help = actionHelp("release", "claimed");
    expect(help).toBeTruthy();
    expect(help).toMatch(/ready to invite/i);
    expect(help).toMatch(/return them to the waitlist later/i);
    expect(actionHelp("requeue", "released")).toBeNull();
    expect(actionHelp("release", "invited")).toBeNull();
  });
  it("no label a practitioner can ACTUALLY BE SHOWN says `claim` or `release`", () => {
    const rendered: string[] = [];
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const action of ADMISSION_ACTIONS) {
        if (action === "claim") continue;
        const verdict = actionAvailability(action, status, { invitationElapsed: true });
        if (!verdict.available) continue;
        const label = actionLabel(action, status);
        rendered.push(`${action}/${status}=${label}`);
        expect(label, `${action}/${status}`).not.toMatch(/\bclaim|\brelease\b/i);
      }
    }
    expect(rendered.length).toBeGreaterThan(4);
    expect(rendered).toContain("release/invited=Cancel invitation");
    expect(rendered).toContain("release/claimed=Set aside");
  });
  it("THE WIRING IS UNTOUCHED — claim is still a modelled action", () => {
    expect(ACTION_LABEL.claim).toBe("Claim");
  });
});
const REDEEMED = { invitationRedeemed: true } as const;
const LIVE = { invitationRedeemed: false } as const;
const UNKNOWN = { invitationFactsUnknown: true } as const;
type Context = Parameters<typeof actionAvailability>[2];
const reasonOf = (v: ReturnType<typeof actionAvailability>) => (v.available ? "" : v.reason);
const AVAILABILITY = [
  ["claim", "waiting", undefined, true],
  ...(["claimed", "invited", "expired", "released"] as const).map(
    (s) => ["claim", s, undefined, false],
  ),
  ["expire", "invited", undefined, false],
  ["expire", "invited", { invitationElapsed: true }, true],
  ...(["waiting", "claimed", "expired", "released"] as const).map(
    (s) => ["expire", s, { invitationElapsed: true }, /no invitation/i],
  ),
  ["release", "invited", LIVE, true],
  ["release", "invited", REDEEMED, /already been used/i],
  ["expire", "invited", { ...REDEEMED, invitationElapsed: true }, /already been used/i],
  ["release", "invited", UNKNOWN, /could not be checked/i],
  ["expire", "invited", UNKNOWN, false],
  ...(["claimed", "invited"] as const).map((s) => ["remove", s, undefined, /release it first/i]),
  ...(["waiting", "expired", "released"] as const).map((s) => ["remove", s, undefined, true]),
  ...(["invited", "claimed"] as const).map((s) => ["release", s, undefined, true]),
  ...(["waiting", "expired", "released"] as const).map((s) => ["release", s, undefined, false]),
  ["requeue", "waiting", undefined, /already in the queue/i],
  ["requeue", "released", undefined, true],
  ["requeue", "expired", undefined, true],
  ["close", "invited", LIVE, false],
  ["close", "invited", { ...UNKNOWN, ...REDEEMED }, /could not be checked/i],
  ["requeue", "released", REDEEMED, [/already used an invitation/i, /remove/i]],
  ["remove", "released", REDEEMED, true],
  ["requeue", "released", LIVE, true],
  ["requeue", "released", {}, true],
  ["requeue", "expired", REDEEMED, true],
  ["requeue", "released", UNKNOWN, /could not be checked/i],
] as Array<[AdmissionAction, WaitlistEntryStatus, Context, boolean | RegExp | RegExp[]]>;
describe("every action, on every state, is decided AND explained", () => {
  it("an unavailable action always carries an actionable reason", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const action of ADMISSION_ACTIONS) {
        const verdict = actionAvailability(action, status);
        if (verdict.available) continue;
        expect(verdict.reason, `${action}/${status}`).toBeTruthy();
        expect(verdict.reason.length, `${action}/${status}`).toBeGreaterThan(15);
        expect(verdict.reason, `${action}/${status}`).not.toMatch(
          /invalid_input|not_owner|entry_id|null|undefined/,
        );
        expect(verdict.reason.trim().endsWith("."), `${action}/${status}`).toBe(true);
      }
    }
  });
  it("NON-VACUITY — some actions really are available", () => {
    const available = WAITLIST_ENTRY_STATUSES.flatMap((s) =>
      ADMISSION_ACTIONS.filter((a) => actionAvailability(a, s).available),
    );
    expect(available.length).toBeGreaterThan(5);
  });
  it.each(AVAILABILITY)("%s on %s %j -> %s", (action, status, context, expected) => {
    const verdict = actionAvailability(action, status, context);
    expect(verdict.available).toBe(expected === true);
    for (const reason of [expected].flat()) {
      if (reason instanceof RegExp) expect(reasonOf(verdict)).toMatch(reason);
    }
  });
  it("EXPIRE IS NOT CANCELLATION — it is withheld until the clock has run out", () => {
    const live = actionAvailability("expire", "invited", { invitationElapsed: false });
    expect(live.available).toBe(false);
    expect(reasonOf(live)).toMatch(/has not run out yet/i);
    expect(reasonOf(live)).toContain(actionLabel("release", "invited"));
  });
  it("a closed entry offers nothing, and says which kind of closed it is", () => {
    for (const action of ADMISSION_ACTIONS) {
      const booked = actionAvailability(action, "converted");
      const removed = actionAvailability(action, "removed");
      expect(booked.available, action).toBe(false);
      expect(removed.available, action).toBe(false);
      expect(reasonOf(booked)).toMatch(/already booked/i);
      expect(reasonOf(removed)).toMatch(/removed/i);
      expect(reasonOf(booked)).not.toBe(reasonOf(removed));
    }
  });
});
describe("the status sentence never contradicts the row's own controls", () => {
  it("a live invitation keeps the plain sentence, and claims no delivery", () => {
    const live = statusMeaning("invited", LIVE);
    expect(live).toMatch(/has not been used yet/i);
    expect(live).not.toMatch(/\bsent\b|\bis out\b|\bdelivered\b|\bemail(ed)?\b/i);
  });
  it("NO default `invited` sentence claims the email reached anyone", () => {
    for (const context of [{}, LIVE, UNKNOWN, { invitationElapsed: true }, REDEEMED]) {
      expect(
        statusMeaning("invited", context),
        `${JSON.stringify(context)} claims delivery`,
      ).not.toMatch(/\bsent\b|\bis out\b|\bdelivered\b|\breceived\b/i);
    }
    expect(statusMeaning("invited", { invitationElapsed: true })).toMatch(/ran out/i);
    expect(statusMeaning("invited", REDEEMED)).toMatch(/has been used/i);
    expect(statusMeaning("invited", REDEEMED)).not.toMatch(/not yet been used/i);
    expect(statusMeaning("invited", UNKNOWN)).toMatch(/could not be checked/i);
    expect(statusMeaning("invited", UNKNOWN)).not.toMatch(
      /has been used|not yet been used|ran out/i,
    );
  });
  it("the no-context default is NEUTRAL, so it cannot be wrong", () => {
    expect(STATUS_MEANING.invited).not.toMatch(/used/i);
  });
  it("every other status is unchanged by context", () => {
    for (const s of WAITLIST_ENTRY_STATUSES) {
      if (s === "invited" || s === "released") continue;
      expect(statusMeaning(s, REDEEMED), s).toBe(STATUS_MEANING[s]);
      expect(statusMeaning(s, UNKNOWN), s).toBe(STATUS_MEANING[s]);
    }
  });
  it("a released row with NO redemption still says it can be returned", () => {
    for (const ctx of [LIVE, {}]) {
      expect(statusMeaning("released", ctx)).toMatch(/back in line/i);
    }
  });
  it("the released SECTION default is NEUTRAL, so it cannot contradict a row", () => {
    expect(STATUS_MEANING.released).not.toMatch(/back in line|return them/i);
    expect(STATUS_MEANING.released).not.toMatch(/cannot/i);
    expect(statusMeaning("released", LIVE)).not.toBe(STATUS_MEANING.released);
  });
  it("a CLOSED released row stops promising a return, and names the remedy", () => {
    const line = statusMeaning("released", REDEEMED);
    expect(line).not.toBe(STATUS_MEANING.released);
    expect(line, "the row still promises a return the command refuses").not.toMatch(
      /back in line|return them/i,
    );
    expect(line).toMatch(/remove/i);
  });
  it("and an UNREADABLE invitation says so rather than promising either way", () => {
    const line = statusMeaning("released", UNKNOWN);
    expect(line).toMatch(/could not be checked/i);
    expect(line).not.toMatch(/back in line/i);
  });
});
describe("close — availability is the exact complement of release", () => {
  it("the redeemed, invited row HAS a control now, and it is this one", () => {
    const offered = ADMISSION_ACTIONS.filter(
      (a) => actionAvailability(a, "invited", REDEEMED).available,
    );
    expect(offered).toEqual(["close"]);
  });
  it("release and close are never BOTH available on the same row", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const context of [REDEEMED, LIVE, UNKNOWN, {}]) {
        const both =
          actionAvailability("close", status, context).available &&
          actionAvailability("release", status, context).available;
        expect(both, `${status} offers both release and close`).toBe(false);
      }
    }
  });
  it("is withheld on every status except `invited`", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      if (status === "invited") continue;
      const verdict = actionAvailability("close", status, REDEEMED);
      expect(verdict.available, status).toBe(false);
      expect(reasonOf(verdict).length > 0, status).toBe(true);
    }
  });
  it("points an un-redeemed row at the control that row actually shows", () => {
    const reason = reasonOf(actionAvailability("close", "invited", LIVE));
    expect(reason).toContain(actionLabel("release", "invited"));
    expect(reason).not.toMatch(/\bRelease\b/);
  });
});
describe("close — the label may only promise what the command delivers", () => {
  it("lands the entry in `released`, and says so beside the button", () => {
    expect(ACTION_RESULT_STATUS.close).toBe("released");
    expect(actionHelp("close", "invited")).toMatch(/Released/);
  });
  it("NEVER promises a return to the waitlist — the consequence is irreversible", () => {
    const help = actionHelp("close", "invited") ?? "";
    for (const promise of [
      /return them to the waitlist/i,
      /can (return|put) them back/i,
      /you can return them/i,
      /booking is recorded instead/i,
    ]) {
      expect(help, `the help still promises: ${promise}`).not.toMatch(promise);
    }
    expect(help).toMatch(/cannot be put back on the waitlist/i);
    expect(help).toMatch(/remove/i);
    expect(help).toMatch(/join again/i);
    expect(help).toMatch(/record that booking/i);
    expect(
      actionAvailability("requeue", ACTION_RESULT_STATUS.close, REDEEMED).available,
      "the help is honest only while requeue is actually withheld",
    ).toBe(false);
  });
  it("never promises a return to the waitlist, and does not say `cancel`", () => {
    expect(ACTION_LABEL.close).not.toMatch(/waitlist/i);
    expect(actionLabel("close", "invited")).toBe(ACTION_LABEL.close);
    expect(ACTION_RESULT_STATUS.close).not.toBe("waiting");
    expect(ACTION_LABEL.close.toLowerCase()).not.toContain("cancel");
    expect(ACTION_LABEL.close).not.toBe(actionLabel("release", "invited"));
  });
});
describe("close — the sentence beside it agrees with it", () => {
  it("the redeemed status line claims neither that the entry is stuck nor delivery", () => {
    const line = statusMeaning("invited", REDEEMED);
    expect(line).toMatch(/been used/i);
    expect(line).not.toMatch(/stays here/i);
    expect(line).toMatch(/no booking has been recorded/i);
    expect(line).not.toMatch(/sent|arriv|deliver|email/i);
  });
});

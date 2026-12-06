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
  });

  it("this module implements no ranking of its own", () => {
    const SRC = readFileSync(join(process.cwd(), "lib/waitlist/admission-model.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(SRC).not.toMatch(/\.sort\(|\brank\b|\bscore\b|\bpriority\b/i);
    expect(SRC).toMatch(/export function actionAvailability/);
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
  it("`claimed` is shown as READY TO INVITE, never as a claim or a hold", () => {
    expect(STATUS_LABEL.claimed).toBe("Ready to invite");
    expect(STATUS_LABEL.claimed).not.toMatch(/claim(?!$)|held/i);
    expect(STATUS_MEANING.claimed).not.toMatch(/\bclaim|\bheld\b/i);
  });

  it("NO rendered state vocabulary leaks an internal transition word", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      expect(STATUS_LABEL[status], status).not.toMatch(/\bclaim/i);
      expect(STATUS_MEANING[status], status).not.toMatch(/\bclaim/i);
    }
    expect(Object.keys(STATUS_LABEL)).toHaveLength(WAITLIST_ENTRY_STATUSES.length);
    expect(STATUS_LABEL.claimed.length).toBeGreaterThan(3);
  });

  it("RELEASE READS DIFFERENTLY depending on what it ends", () => {
    expect(actionLabel("release", "claimed")).toBe("Set aside");
    expect(actionLabel("release", "invited")).toBe("Cancel invitation");
    expect(actionLabel("release", "claimed")).not.toBe(
      actionLabel("release", "invited"),
    );
  });

  it("RELEASE NEVER CLAIMS TO RETURN ANYONE TO THE WAITLIST", () => {
    expect(ACTION_RESULT_STATUS.release).toBe("released");
    expect(ACTION_RESULT_STATUS.requeue).toBe("waiting");
    for (const status of WAITLIST_ENTRY_STATUSES) {
      expect(actionLabel("release", status), status).not.toMatch(/return to waitlist/i);
    }
    expect(actionLabel("requeue", "released")).toBe("Return to waitlist");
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

  it("requeue reads as returning someone to the waitlist", () => {
    for (const status of ["expired", "released"] as const) {
      expect(actionLabel("requeue", status)).toBe("Return to waitlist");
    }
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

  it("THE WIRING IS UNTOUCHED — claim is still a modelled, available action", () => {
    expect(ADMISSION_ACTIONS as ReadonlyArray<string>).toContain("claim");
    expect(actionAvailability("claim", "waiting").available).toBe(true);
    expect(ACTION_LABEL.claim).toBe("Claim");
  });
});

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

  it("EXPIRE IS NOT CANCELLATION — it is withheld until the clock has run out", () => {
    const live = actionAvailability("expire", "invited", { invitationElapsed: false });
    expect(live.available).toBe(false);
    expect((live as { reason: string }).reason).toMatch(/has not run out yet/i);
    expect((live as { reason: string }).reason).toContain(
      actionLabel("release", "invited"),
    );
    expect((live as { reason: string }).reason).toMatch(/cancel invitation/i);

    expect(actionAvailability("expire", "invited").available).toBe(false);

    expect(
      actionAvailability("expire", "invited", { invitationElapsed: true }).available,
    ).toBe(true);
  });

  it("expire is never offered where there is no invitation at all", () => {
    for (const s of ["waiting", "claimed", "expired", "released"] as const) {
      const v = actionAvailability("expire", s, { invitationElapsed: true });
      expect(v.available, s).toBe(false);
      expect((v as { reason: string }).reason, s).toMatch(/no invitation/i);
    }
  });

  it("claim is offered only on a waiting entry", () => {
    expect(actionAvailability("claim", "waiting").available).toBe(true);
    for (const s of ["claimed", "invited", "expired", "released"] as const) {
      expect(actionAvailability("claim", s).available, s).toBe(false);
    }
  });

  it("REDEEMED withholds Release, even though the entry is still `invited`", () => {
    const live = actionAvailability("release", "invited", { invitationRedeemed: false });
    expect(live.available).toBe(true);

    const used = actionAvailability("release", "invited", { invitationRedeemed: true });
    expect(used.available).toBe(false);
    expect((used as { reason: string }).reason).toMatch(/already been used/i);
  });

  it("REDEEMED also withholds Record expired", () => {
    const used = actionAvailability("expire", "invited", {
      invitationElapsed: true,
      invitationRedeemed: true,
    });
    expect(used.available).toBe(false);
    expect((used as { reason: string }).reason).toMatch(/already been used/i);
  });

  it("UNKNOWN invitation facts withhold Release — unknown is not `not redeemed`", () => {
    const unknown = actionAvailability("release", "invited", {
      invitationFactsUnknown: true,
    });
    expect(unknown.available).toBe(false);
    expect((unknown as { reason: string }).reason).toMatch(/could not be checked/i);

    expect(
      actionAvailability("release", "invited", { invitationRedeemed: false }).available,
    ).toBe(true);
  });

  it("UNKNOWN invitation facts withhold Record expired too", () => {
    expect(
      actionAvailability("expire", "invited", { invitationFactsUnknown: true }).available,
    ).toBe(false);
  });

  it("Remove is withheld where the command would answer release_required", () => {
    for (const s of ["claimed", "invited"] as const) {
      const v = actionAvailability("remove", s);
      expect(v.available, s).toBe(false);
      expect((v as { reason: string }).reason, s).toMatch(/release it first/i);
    }
    for (const s of ["waiting", "expired", "released"] as const) {
      expect(actionAvailability("remove", s).available, s).toBe(true);
    }
  });

  it("release ends a hold or a live invitation, and nothing else", () => {
    expect(actionAvailability("release", "invited").available).toBe(true);
    expect(actionAvailability("release", "claimed").available).toBe(true);
    for (const s of ["waiting", "expired", "released"] as const) {
      expect(actionAvailability("release", s).available, s).toBe(false);
    }
  });

  it("requeue is refused where they are already queued, with that reason", () => {
    const v = actionAvailability("requeue", "waiting");
    expect(v.available).toBe(false);
    expect((v as { reason: string }).reason).toMatch(/already in the queue/i);
    expect(actionAvailability("requeue", "released").available).toBe(true);
    expect(actionAvailability("requeue", "expired").available).toBe(true);
  });

  it("a closed entry offers nothing, and says which kind of closed it is", () => {
    for (const action of ADMISSION_ACTIONS) {
      const booked = actionAvailability(action, "converted");
      const removed = actionAvailability(action, "removed");
      expect(booked.available, action).toBe(false);
      expect(removed.available, action).toBe(false);
      expect((booked as { reason: string }).reason).toMatch(/already booked/i);
      expect((removed as { reason: string }).reason).toMatch(/removed/i);
      expect((booked as { reason: string }).reason).not.toBe(
        (removed as { reason: string }).reason,
      );
    }
  });

  it("every action carries the label the page renders", () => {
    for (const action of ADMISSION_ACTIONS) {
      expect(ACTION_LABEL[action], action).toBeTruthy();
    }
  });
});

describe("the status sentence never contradicts the row's own controls", () => {
  it("a REDEEMED invited entry is not described as unused", () => {
    const used = statusMeaning("invited", { invitationRedeemed: true });
    expect(used).toMatch(/has been used/i);
    expect(used).not.toMatch(/not yet been used/i);
  });

  it("an ELAPSED invitation says so", () => {
    expect(statusMeaning("invited", { invitationElapsed: true })).toMatch(/ran out/i);
  });

  it("UNKNOWN says it could not be checked, and claims nothing else", () => {
    const unknown = statusMeaning("invited", { invitationFactsUnknown: true });
    expect(unknown).toMatch(/could not be checked/i);
    expect(unknown).not.toMatch(/has been used|not yet been used|ran out/i);
  });

  it("a live invitation keeps the plain sentence, and claims no delivery", () => {
    const live = statusMeaning("invited", { invitationRedeemed: false });
    expect(live).toMatch(/has not been used yet/i);
    expect(live).not.toMatch(/\bsent\b|\bis out\b|\bdelivered\b|\bemail(ed)?\b/i);
  });

  it("NO default `invited` sentence claims the email reached anyone", () => {
    for (const context of [
      {},
      { invitationRedeemed: false },
      { invitationFactsUnknown: true },
      { invitationElapsed: true },
      { invitationRedeemed: true },
    ]) {
      expect(
        statusMeaning("invited", context),
        `${JSON.stringify(context)} claims delivery`,
      ).not.toMatch(/\bsent\b|\bis out\b|\bdelivered\b|\breceived\b/i);
    }
    expect(statusMeaning("invited", { invitationElapsed: true })).toMatch(/ran out/i);
    expect(statusMeaning("invited", { invitationRedeemed: true })).toMatch(/been used/i);
    expect(statusMeaning("invited", { invitationFactsUnknown: true })).toMatch(
      /could not be checked/i,
    );
  });

  it("the no-context default is NEUTRAL, so it cannot be wrong", () => {
    expect(STATUS_MEANING.invited).not.toMatch(/used/i);
  });

  it("every other status is unchanged by context", () => {
    for (const s of WAITLIST_ENTRY_STATUSES) {
      if (s === "invited" || s === "released") continue;
      expect(statusMeaning(s, { invitationRedeemed: true }), s).toBe(STATUS_MEANING[s]);
      expect(statusMeaning(s, { invitationFactsUnknown: true }), s).toBe(STATUS_MEANING[s]);
    }
  });

  it("a released row with NO redemption still says it can be returned", () => {
    for (const ctx of [{ invitationRedeemed: false }, {}]) {
      expect(statusMeaning("released", ctx)).toMatch(/back in line/i);
    }
  });

  it("the released SECTION default is NEUTRAL, so it cannot contradict a row", () => {
    expect(STATUS_MEANING.released).not.toMatch(/back in line|return them/i);
    expect(STATUS_MEANING.released).not.toMatch(/cannot/i);
    expect(STATUS_MEANING.released).not.toBe(STATUS_MEANING.removed);
    expect(statusMeaning("released", { invitationRedeemed: false })).not.toBe(
      STATUS_MEANING.released,
    );
  });

  it("a CLOSED released row stops promising a return, and names the remedy", () => {
    const line = statusMeaning("released", { invitationRedeemed: true });
    expect(line).not.toBe(STATUS_MEANING.released);
    expect(line, "the row still promises a return the command refuses").not.toMatch(
      /back in line|return them/i,
    );
    expect(line).toMatch(/remove/i);
    expect(actionAvailability("requeue", "released", { invitationRedeemed: true }).available).toBe(
      false,
    );
  });

  it("and an UNREADABLE invitation says so rather than promising either way", () => {
    const line = statusMeaning("released", { invitationFactsUnknown: true });
    expect(line).toMatch(/could not be checked/i);
    expect(line).not.toMatch(/back in line/i);
  });
});

const REDEEMED = { invitationRedeemed: true } as const;
const LIVE = { invitationRedeemed: false } as const;
const UNKNOWN = { invitationFactsUnknown: true } as const;

describe("close — availability is the exact complement of release", () => {
  it("the redeemed, invited row HAS a control now, and it is this one", () => {
    const offered = ADMISSION_ACTIONS.filter(
      (a) => actionAvailability(a, "invited", REDEEMED).available,
    );
    expect(offered).toEqual(["close"]);
  });

  it("and on a LIVE invitation the model offers release, never close", () => {
    expect(actionAvailability("close", "invited", LIVE).available).toBe(false);
    expect(actionAvailability("release", "invited", LIVE).available).toBe(true);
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
      expect(verdict.available === false && verdict.reason.length > 0, status).toBe(true);
    }
  });

  it("FAILS CLOSED when the invitation could not be read", () => {
    const verdict = actionAvailability("close", "invited", {
      invitationFactsUnknown: true,
      invitationRedeemed: true,
    });
    expect(verdict.available).toBe(false);
    expect(verdict.available === false && verdict.reason).toMatch(/could not be checked/i);
  });

  it("points an un-redeemed row at the control that row actually shows", () => {
    const verdict = actionAvailability("close", "invited", LIVE);
    expect(verdict.available).toBe(false);
    const reason = verdict.available === false ? verdict.reason : "";
    expect(reason).toContain(actionLabel("release", "invited"));
    expect(reason).not.toMatch(/\bRelease\b/);
  });
});

describe("close — the label may only promise what the command delivers", () => {
  it("lands the entry in `released`, and says so beside the button", () => {
    expect(ACTION_RESULT_STATUS.close).toBe("released");
    const help = actionHelp("close", "invited");
    expect(help, "close has no consequence sentence").not.toBeNull();
    expect(help).toMatch(/Released/);
  });

  it("NEVER promises a return to the waitlist — the consequence is irreversible", () => {
    const help = actionHelp("close", "invited") ?? "";
    for (const promise of [
      /return them to the waitlist/i,
      /can (return|put) them back/i,
      /you can return them/i,
    ]) {
      expect(help, `the help still promises: ${promise}`).not.toMatch(promise);
    }
    expect(help).toMatch(/cannot be put back on the waitlist/i);
    expect(help).toMatch(/remove/i);
    expect(help).toMatch(/join again/i);
    expect(
      actionAvailability("requeue", ACTION_RESULT_STATUS.close, REDEEMED).available,
      "the help is honest only while requeue is actually withheld",
    ).toBe(false);
  });

  it("no longer advertises the repair 0201 retired", () => {
    const help = actionHelp("close", "invited") ?? "";
    expect(help, "the help still promises the retired repair").not.toMatch(
      /booking is recorded instead/i,
    );
    expect(help).toMatch(/record that booking/i);
  });

  it("never promises a return to the waitlist, which takes a second control", () => {
    expect(ACTION_LABEL.close).not.toMatch(/waitlist/i);
    expect(actionLabel("close", "invited")).toBe(ACTION_LABEL.close);
    expect(ACTION_RESULT_STATUS.close).not.toBe("waiting");
    expect(ACTION_RESULT_STATUS.requeue).toBe("waiting");
  });

  it("does not say `cancel`, because there is nothing left to cancel", () => {
    expect(ACTION_LABEL.close.toLowerCase()).not.toContain("cancel");
    expect(ACTION_LABEL.close).not.toBe(actionLabel("release", "invited"));
  });
});

describe("close — the sentence beside it agrees with it", () => {
  it("the redeemed status line no longer claims the entry is stuck", () => {
    const line = statusMeaning("invited", REDEEMED);
    expect(line).toMatch(/been used/i);
    expect(line).not.toMatch(/stays here/i);
    expect(line).toMatch(/no booking has been recorded/i);
  });

  it("and it still says nothing about delivery, which the row cannot prove", () => {
    expect(statusMeaning("invited", REDEEMED)).not.toMatch(/sent|arriv|deliver|email/i);
  });
});

describe("close — the exit is one-way, and the surface says so before the command does", () => {
  it("requeue is withheld on a released entry whose invitation was used", () => {
    const verdict = actionAvailability("requeue", "released", REDEEMED);
    expect(verdict.available).toBe(false);
    const reason = verdict.available === false ? verdict.reason : "";
    expect(reason).toMatch(/already used an invitation/i);
    expect(reason).toMatch(/remove/i);
  });

  it("and remove IS offered there, so the lifecycle still terminates", () => {
    expect(actionAvailability("remove", "released", REDEEMED).available).toBe(true);
  });

  it("an ORDINARY released entry is still requeueable — the narrowing is not a ban", () => {
    expect(actionAvailability("requeue", "released", LIVE).available).toBe(true);
    expect(actionAvailability("requeue", "released", {}).available).toBe(true);
    expect(actionAvailability("requeue", "expired", REDEEMED).available).toBe(true);
  });

  it("FAILS CLOSED on a released entry whose invitation could not be read", () => {
    const verdict = actionAvailability("requeue", "released", UNKNOWN);
    expect(verdict.available).toBe(false);
    expect(verdict.available === false && verdict.reason).toMatch(/could not be checked/i);
  });
});

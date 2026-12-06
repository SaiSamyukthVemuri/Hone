import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  WAITLIST_ENTRY_STATUSES,
  actionAvailability,
  type AdmissionContext,
  type WaitlistEntryStatus,
} from "@/lib/waitlist/admission-model";
import {
  ALLOWED_DAYS_PRESET_VALUES,
  invitationHasRunOut,
  normalizeInvitationContext,
  practitionerStatusDetail,
  BOOKING_WINDOW_PRESETS,
  INVITE_TO_BOOK_STATUSES,
  ACTION_CAPABILITIES,
  PRACTITIONER_ACTIONS,
  PRACTITIONER_ACTION_LABEL,
  PRACTITIONER_STATUS_LABEL,
  UNKNOWN_INVITATION_FAILS_CLOSED,
  WEEKDAYS_IN_DISPLAY_ORDER,
  activeAllowedDaysPreset,
  activeWindowPreset,
  controlState,
  delegateFor,
  draftToInviteInput,
  DEFAULT_BOOKING_WINDOW_DAYS,
  emptyDraft,
  entryActionSurface,
  practitionerActionAvailability,
  practitionerStatusLabel,
  readyToBind,
  sendState,
  validateDraft,
  waitlistDomId,
  type InviteDraft,
  type PractitionerAction,
  type PractitionerActionItem,
} from "@/lib/waitlist/b4-invitation-draft";
import { RESEND_MINTS_A_NEW_LINK } from "@/lib/waitlist/invite-to-book-contract";
import type { AdapterCapabilities } from "@/lib/waitlist/invite-to-book-contract";
const ROOT = process.cwd();
const CONTEXTS: ReadonlyArray<{ name: string; context: AdmissionContext }> = [
  { name: "no invitation facts", context: {} },
  { name: "live, unused", context: { invitationElapsed: false, invitationRedeemed: false } },
  { name: "elapsed", context: { invitationElapsed: true, invitationRedeemed: false } },
  { name: "redeemed", context: { invitationRedeemed: true } },
  { name: "facts unreadable", context: { invitationFactsUnknown: true } },
  {
    name: "elapsed AND unreadable (incoherent input)",
    context: { invitationElapsed: true, invitationFactsUnknown: true },
  },
];
function surfaceItems(
  status: WaitlistEntryStatus,
  context: AdmissionContext,
): PractitionerActionItem[] {
  const surface = entryActionSurface(status, context);
  return [...(surface.primary ? [surface.primary] : []), ...surface.secondary];
}
const caps = (over: Partial<AdapterCapabilities> = {}): AdapterCapabilities => ({
  enforcesScope: true,
  canResend: true,
  canCancel: true,
  canReturnToWaitlist: true,
  canRemove: true,
  ...over,
});
describe("DOM ids are unique per entry, injectively", () => {
  it("never maps two distinct entries onto one namespace", () => {
    const entries = [
      "a/b", "a:b", "a-b", "a_b", "a.b", "a b", "a#b", "a@b",
      "a_2f_b", "a_5f_b", "wl-a-b",
      "", "a", "A", "0",
      "\u00e9", "\u4e2d\u6587", '"q"', "<script>",
    ];
    const seen = new Map<string, string>();
    for (const entry of entries) {
      const id = waitlistDomId(entry, "reason-remove");
      const previous = seen.get(id);
      expect(
        previous,
        `${JSON.stringify(entry)} and ${JSON.stringify(previous)} share the id ${id}`,
      ).toBeUndefined();
      seen.set(id, entry);
      expect(id, `${JSON.stringify(entry)} produced an unusable id`).toMatch(
        /^[A-Za-z][A-Za-z0-9_-]*$/,
      );
    }
    expect(seen.size).toBe(entries.length);
  });
  it("keeps the entry and the suffix from bleeding into each other", () => {
    expect(waitlistDomId("a", "b-c")).not.toBe(waitlistDomId("a-b", "c"));
  });
});
describe("the state machine is invisible", () => {
  it("offers no Claim, Claim next, Reinvite or Record expired — by any spelling", () => {
    const actionVocabulary = [
      ...PRACTITIONER_ACTIONS,
      ...Object.values(PRACTITIONER_ACTION_LABEL),
    ]
      .join(" ")
      .toLowerCase();
    for (const forbidden of ["claim", "reinvite", "re-invite", "expire"]) {
      expect(
        actionVocabulary,
        `"${forbidden}" is a database verb, not a practitioner's action`,
      ).not.toContain(forbidden);
    }
    const everythingRendered = [
      ...Object.values(PRACTITIONER_STATUS_LABEL),
      ...Object.values(PRACTITIONER_ACTION_LABEL),
    ]
      .join(" ")
      .toLowerCase();
    for (const forbidden of ["record expired", "claim", "reinvite"]) {
      expect(everythingRendered, `"${forbidden}" reached the practitioner`).not.toContain(
        forbidden,
      );
    }
    expect(Object.values(PRACTITIONER_STATUS_LABEL)).toContain("Invitation expired");
  });
  it("never names an internal status in anything a practitioner reads", () => {
    const internal = ["claimed", "released", "converted", "requeue"];
    const rendered: string[] = [...Object.values(PRACTITIONER_STATUS_LABEL)];
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const { context } of CONTEXTS) {
        rendered.push(practitionerStatusLabel(status, context));
        for (const action of PRACTITIONER_ACTIONS) {
          const verdict = practitionerActionAvailability(action, status, context);
          if (!verdict.available) rendered.push(verdict.reason);
        }
      }
    }
    const text = rendered.join(" ").toLowerCase();
    for (const word of internal) {
      expect(text, `"${word}" leaked into practitioner-facing copy`).not.toContain(word);
    }
  });
  it("an elapsed invitation reads as expired, though the entry is still `invited`", () => {
    expect(practitionerStatusLabel("invited", { invitationElapsed: true, invitationRedeemed: false })).toBe(
      "Invitation expired",
    );
    expect(practitionerStatusLabel("invited", { invitationElapsed: false, invitationRedeemed: false })).toBe(
      "Invitation created",
    );
    expect(
      practitionerStatusLabel("invited", {
        invitationElapsed: true,
        invitationRedeemed: true,
      }),
    ).toBe("Invitation created");
  });
  it("a previously invited person who is eligible again gets the ordinary invite", () => {
    for (const status of INVITE_TO_BOOK_STATUSES) {
      const surface = entryActionSurface(status);
      expect(surface.primary?.action).toBe("invite_to_book");
      expect(surface.primary?.label).toBe("Invite to book");
    }
    const everySendingControl = WAITLIST_ENTRY_STATUSES.flatMap((status) =>
      CONTEXTS.flatMap(({ context }) =>
        surfaceItems(status, context).filter((i) => i.action === "invite_to_book"),
      ),
    );
    expect(new Set(everySendingControl.map((i) => i.label)).size).toBeLessThanOrEqual(1);
  });
});
describe("every verdict is the live model's, not a second copy of it", () => {
  it("never offers a control the live model refuses, and diverges ONLY where it fails closed", () => {
    const divergences: string[] = [];
    let inspected = 0;
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const { name, context } of CONTEXTS) {
        for (const item of surfaceItems(status, context)) {
          const delegate = delegateFor(item.action, status);
          if (delegate === null) continue;
          const live = actionAvailability(delegate, status, context);
          inspected += 1;
          expect(
            !item.available || live.available,
            `${item.action}@${status} (${name}) is offered while ${delegate} refuses it`,
          ).toBe(true);
          if (item.available !== live.available) {
            divergences.push(`${item.action}@${status}@${name}`);
          }
        }
      }
    }
    expect(divergences.sort()).toEqual([
      "cancel_invitation@invited@no invitation facts",
      "remove_from_waitlist@invited@elapsed AND unreadable (incoherent input)",
      "resend_invitation@invited@no invitation facts",
    ]);
    expect(inspected).toBeGreaterThan(20);
  });
  it("treats MISSING or PARTIAL invitation facts as unknown, not as a live invitation", () => {
    const partial: ReadonlyArray<[string, AdmissionContext | undefined]> = [
      ["no context", undefined],
      ["empty context", {}],
      ["elapsed only", { invitationElapsed: false }],
      ["elapsed only, true", { invitationElapsed: true }],
      ["a key with no fact", { invitationElapsed: undefined }],
      [
        "redemption stated, elapsed present but undefined",
        { invitationRedeemed: false, invitationElapsed: undefined },
      ],
      ["not-redeemed only", { invitationRedeemed: false }],
      ["facts-unknown explicitly false, nothing else", { invitationFactsUnknown: false }],
    ];
    for (const [label, context] of partial) {
      expect(
        normalizeInvitationContext("invited", context),
        `${label} was accepted as complete`,
      ).toEqual({ invitationFactsUnknown: true });
      const actions = surfaceItems("invited", context as AdmissionContext);
      for (const action of ["resend_invitation", "cancel_invitation"] as const) {
        expect(
          actions.find((i) => i.action === action)!.available,
          `${label}: ${action} was offered on incomplete facts`,
        ).toBe(false);
      }
      expect(actions.map((i) => i.action)).not.toContain("return_to_waitlist");
      expect(practitionerStatusDetail("invited", context as AdmissionContext)).toContain(
        "could not be checked",
      );
      expect(practitionerStatusLabel("invited", context as AdmissionContext)).toBe(
        "Invitation created",
      );
    }
  });
  it("accepts the three shapes that ARE complete, and keeps their controls", () => {
    const complete: ReadonlyArray<[string, AdmissionContext]> = [
      ["explicitly unreadable", { invitationFactsUnknown: true }],
      ["redeemed", { invitationRedeemed: true }],
      ["live and unused", { invitationElapsed: false, invitationRedeemed: false }],
      ["run out, unused", { invitationElapsed: true, invitationRedeemed: false }],
    ];
    for (const [label, context] of complete) {
      expect(
        normalizeInvitationContext("invited", context),
        `${label} was discarded as incomplete`,
      ).toEqual(context);
    }
    const live = surfaceItems("invited", {
      invitationElapsed: false,
      invitationRedeemed: false,
    });
    expect(live.find((i) => i.action === "resend_invitation")!.available).toBe(true);
    expect(live.find((i) => i.action === "cancel_invitation")!.available).toBe(true);
  });
  it("discards every flag that accompanies an unknown invitation", () => {
    const CANONICAL = { invitationFactsUnknown: true };
    const cases: ReadonlyArray<[string, AdmissionContext]> = [
      ["unknown + redeemed", { invitationFactsUnknown: true, invitationRedeemed: true }],
      ["unknown + elapsed", { invitationFactsUnknown: true, invitationElapsed: true }],
      [
        "unknown + both",
        {
          invitationFactsUnknown: true,
          invitationRedeemed: true,
          invitationElapsed: true,
        },
      ],
      ["unknown alone", { invitationFactsUnknown: true }],
    ];
    for (const [label, context] of cases) {
      expect(
        normalizeInvitationContext("invited", context),
        `${label} kept a companion flag`,
      ).toEqual(CANONICAL);
      const detail = practitionerStatusDetail("invited", context);
      expect(detail).toContain("could not be checked");
      expect(detail, `${label}: claimed the invitation was used`).not.toContain("have used");
      expect(detail, `${label}: claimed the invitation ran out`).not.toContain("ran out");
      expect(practitionerStatusLabel("invited", context)).not.toBe("Invitation expired");
      for (const item of surfaceItems("invited", context)) {
        expect(item.available, `${label}: ${item.action} was offered`).toBe(false);
        const reason = item.available === false ? item.reason : "";
        expect(reason, `${label}: ${item.action} asserted a fact`).toContain(
          "could not be checked",
        );
      }
      expect(surfaceItems("invited", context).map((i) => i.action)).not.toContain(
        "return_to_waitlist",
      );
    }
    for (const status of WAITLIST_ENTRY_STATUSES) {
      expect(
        normalizeInvitationContext(status, {
          invitationFactsUnknown: true,
          invitationRedeemed: true,
        }),
      ).toEqual(CANONICAL);
    }
  });
  it("preserves a READABLE redeemed or elapsed invitation, unchanged", () => {
    const redeemed = { invitationRedeemed: true };
    expect(normalizeInvitationContext("invited", redeemed)).toEqual(redeemed);
    expect(practitionerStatusDetail("invited", redeemed)).toContain("have used");
    const removeOnRedeemed = surfaceItems("invited", redeemed).find(
      (i) => i.action === "remove_from_waitlist",
    )!;
    expect(
      removeOnRedeemed.available === false ? removeOnRedeemed.reason : "",
    ).toContain("already used their invitation");
    expect(
      removeOnRedeemed.available === false ? removeOnRedeemed.reason : "",
    ).not.toContain("Cancel their invitation first");
    const elapsed = { invitationElapsed: true, invitationRedeemed: false };
    expect(normalizeInvitationContext("invited", elapsed)).toEqual(elapsed);
    expect(practitionerStatusLabel("invited", elapsed)).toBe("Invitation expired");
    expect(entryActionSurface("invited", elapsed).primary?.action).toBe(
      "return_to_waitlist",
    );
  });
  it("does not give a non-invited row invitation semantics", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      if (status === "invited") continue;
      expect(normalizeInvitationContext(status, undefined)).toEqual({});
      expect(normalizeInvitationContext(status, {})).toEqual({});
    }
    expect(entryActionSurface("waiting").primary?.action).toBe("invite_to_book");
    expect(entryActionSurface("waiting").primary?.available).toBe(true);
    expect(entryActionSurface("released").primary?.available).toBe(true);
  });
  it("lets unreadable facts beat a stale elapsed flag, everywhere at once", () => {
    const unreadable = { invitationFactsUnknown: true, invitationElapsed: true };
    const verdict = practitionerActionAvailability("return_to_waitlist", "invited", unreadable);
    expect(verdict.available === false && verdict.reason).toBe(
      UNKNOWN_INVITATION_FAILS_CLOSED,
    );
    expect(invitationHasRunOut(unreadable)).toBe(false);
    expect(practitionerStatusLabel("invited", unreadable)).toBe("Invitation created");
    expect(practitionerStatusDetail("invited", unreadable)).toContain("could not be checked");
    const actions = surfaceItems("invited", unreadable).map((i) => i.action);
    expect(actions).toContain("cancel_invitation");
    expect(actions).toContain("resend_invitation");
    expect(actions).not.toContain("return_to_waitlist");
    for (const item of surfaceItems("invited", unreadable)) {
      expect(item.available, `${item.action} was offered on unreadable facts`).toBe(false);
    }
    const remove = surfaceItems("invited", unreadable).find(
      (i) => i.action === "remove_from_waitlist",
    )!;
    const reason = remove.available === false ? remove.reason : "";
    expect(reason).not.toContain("Return them to the waitlist");
    expect(reason).toContain("could not be checked");
    const readable = {
      invitationFactsUnknown: false,
      invitationElapsed: true,
      invitationRedeemed: false,
    };
    expect(invitationHasRunOut(readable)).toBe(true);
    expect(practitionerStatusLabel("invited", readable)).toBe("Invitation expired");
    const readableActions = surfaceItems("invited", readable);
    expect(readableActions.map((i) => i.action)).toContain("return_to_waitlist");
    expect(
      readableActions.find((i) => i.action === "remove_from_waitlist")!.available,
    ).toBe(true);
  });
  it("reads a closed entry's refusal from the live model rather than restating it", () => {
    for (const status of ["converted", "removed"] as const) {
      for (const action of PRACTITIONER_ACTIONS) {
        const ours = practitionerActionAvailability(action, status);
        const live = actionAvailability("claim", status);
        expect(ours).toEqual(live);
      }
      const viaClaim = actionAvailability("claim", status);
      for (const live of ["expire", "release", "requeue", "remove"] as const) {
        expect(actionAvailability(live, status)).toEqual(viaClaim);
      }
    }
  });
});
describe("`Invite to book` accepts exactly the statuses the database can reach", () => {
  it("derives its domain from 0188's own transition table", () => {
    const sql = readFileSync(
      join(ROOT, "supabase/migrations/0188_new_client_waitlist_invitations.sql"),
      "utf8",
    );
    const edges = [...sql.matchAll(/\(\s*'(\w+)'\s*,\s*'(\w+)'\s*\)/g)].map((m) => [
      m[1],
      m[2],
    ]);
    expect(edges.length).toBeGreaterThan(10);
    const reachesClaimed = WAITLIST_ENTRY_STATUSES.filter(
      (s) => s === "claimed" || edges.some(([from, to]) => from === s && to === "claimed"),
    );
    expect(new Set(INVITE_TO_BOOK_STATUSES)).toEqual(new Set(reachesClaimed));
  });
  it("sends `expired` and `released` back to the queue instead", () => {
    for (const status of ["expired", "released"] as const) {
      const surface = entryActionSurface(status);
      expect(surface.primary?.action).toBe("return_to_waitlist");
      const invite = practitionerActionAvailability("invite_to_book", status);
      expect(invite.available).toBe(false);
    }
  });
});
describe("the row's action surface", () => {
  it("gives a closed entry nothing at all", () => {
    for (const status of ["converted", "removed"] as const) {
      expect(entryActionSurface(status)).toEqual({ primary: null, secondary: [] });
    }
  });
  it("leaves a live invitation with no primary action", () => {
    const surface = entryActionSurface("invited", { invitationElapsed: false, invitationRedeemed: false });
    expect(surface.primary).toBeNull();
    expect(surface.secondary.map((i) => i.action)).toEqual([
      "resend_invitation",
      "cancel_invitation",
      "remove_from_waitlist",
    ]);
  });
  it("promotes `Return to waitlist` once the invitation has run out", () => {
    const surface = entryActionSurface("invited", { invitationElapsed: true, invitationRedeemed: false });
    expect(surface.primary?.action).toBe("return_to_waitlist");
    expect(surface.secondary.map((i) => i.action)).not.toContain("cancel_invitation");
  });
  it("renders an elapsed invitation EXACTLY as the expired entry it becomes", () => {
    const elapsed = entryActionSurface("invited", { invitationElapsed: true, invitationRedeemed: false });
    const expired = entryActionSurface("expired");
    const shape = (s: ReturnType<typeof entryActionSurface>) => ({
      primary: s.primary
        ? { action: s.primary.action, label: s.primary.label, available: s.primary.available }
        : null,
      secondary: s.secondary.map((i) => ({
        action: i.action,
        label: i.label,
        available: i.available,
        destructive: i.destructive,
      })),
    });
    expect(shape(elapsed)).toEqual(shape(expired));
    const reasons = (s: ReturnType<typeof entryActionSurface>) =>
      [...(s.primary ? [s.primary] : []), ...s.secondary]
        .map((i) => (i.available ? null : i.reason))
        .filter(Boolean);
    expect(reasons(elapsed)).toEqual(reasons(expired));
    expect(practitionerStatusLabel("invited", { invitationElapsed: true, invitationRedeemed: false })).toBe(
      practitionerStatusLabel("expired"),
    );
  });
  it("refuses to resend into a window that has already closed", () => {
    const verdict = practitionerActionAvailability("resend_invitation", "invited", {
      invitationElapsed: true,
      invitationRedeemed: false,
    });
    expect(verdict.available).toBe(false);
    expect(verdict.available === false && verdict.reason).toContain("Return them to the waitlist");
    expect(
      practitionerActionAvailability("resend_invitation", "invited", {
        invitationElapsed: false,
        invitationRedeemed: false,
      }).available,
    ).toBe(true);
  });
  it("never leaves a legacy held entry without a way out", () => {
    const actions = surfaceItems("claimed", {}).map((i) => i.action);
    expect(actions).toContain("invite_to_book");
    expect(actions).toContain("return_to_waitlist");
  });
  it("names the exit the row actually offers when removal is blocked", () => {
    const removeReason = (context: AdmissionContext) => {
      const item = surfaceItems("invited", context).find(
        (i) => i.action === "remove_from_waitlist",
      )!;
      return item.available === false ? item.reason : null;
    };
    expect(removeReason({ invitationElapsed: false, invitationRedeemed: false })).toContain(
      "Cancel their invitation",
    );
    expect(removeReason({ invitationElapsed: true, invitationRedeemed: false })).toBeNull();
  });
  it("never names a control the row is not showing, at any status or context", () => {
    const VERBS: ReadonlyArray<[string, PractitionerAction]> = [
      ["Cancel their invitation", "cancel_invitation"],
      ["Return them to the waitlist", "return_to_waitlist"],
    ];
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const { name, context } of CONTEXTS) {
        const shown = surfaceItems(status, context);
        const actions = new Set(shown.map((i) => i.action));
        for (const item of shown) {
          if (item.available) continue;
          for (const [phrase, action] of VERBS) {
            if (!item.reason.includes(phrase)) continue;
            expect(
              actions.has(action),
              `${status} (${name}): "${item.label}" points at ${action}, which this row does not show`,
            ).toBe(true);
          }
        }
      }
    }
  });
  it("marks exactly the two irreversible actions destructive", () => {
    const destructive = new Set(
      WAITLIST_ENTRY_STATUSES.flatMap((s) =>
        CONTEXTS.flatMap(({ context }) =>
          surfaceItems(s, context).filter((i) => i.destructive).map((i) => i.action),
        ),
      ),
    );
    expect(destructive).toEqual(new Set(["cancel_invitation", "remove_from_waitlist"]));
  });
});
describe("wiring state is not eligibility", () => {
  it("explains an unwired control by naming that control", () => {
    for (const item of surfaceItems("waiting", {})) {
      const state = controlState(item, null);
      expect(state.disabled).toBe(true);
      expect(state.reason).toContain(item.label);
      expect(state.reason?.toLowerCase()).not.toContain("sending is not available");
    }
  });
  it("keeps the eligibility reason when the entry itself forbids the action", () => {
    const item = surfaceItems("invited", { invitationRedeemed: true }).find(
      (i) => i.action === "resend_invitation",
    )!;
    expect(item.available).toBe(false);
    expect(controlState(item, null).reason).toBe(
      item.available === false ? item.reason : null,
    );
  });
  it("gates each action on the capabilities it actually needs — the full matrix", () => {
    const find = (
      status: WaitlistEntryStatus,
      context: AdmissionContext,
      action: PractitionerAction,
    ) => surfaceItems(status, context).find((i) => i.action === action)!;
    const live = { invitationElapsed: false, invitationRedeemed: false };
    const resend = find("invited", live, "resend_invitation");
    const cancel = find("invited", live, "cancel_invitation");
    const invite = find("waiting", {}, "invite_to_book");
    const requeue = find("released", {}, "return_to_waitlist");
    const remove = find("waiting", {}, "remove_from_waitlist");
    expect(resend.available).toBe(true);
    expect(controlState(resend, caps({ enforcesScope: false })).reason).toContain("booking window");
    expect(controlState(resend, caps({ canResend: true, enforcesScope: false })).disabled).toBe(true);
    expect(controlState(resend, caps({ canResend: false, enforcesScope: true })).disabled).toBe(true);
    expect(controlState(resend, caps()).disabled).toBe(false);
    expect(controlState(invite, caps({ enforcesScope: false })).disabled).toBe(false);
    expect(controlState(invite, null).disabled).toBe(true);
    expect(controlState(cancel, caps({ canCancel: false })).disabled).toBe(true);
    expect(controlState(cancel, caps({ enforcesScope: false })).disabled).toBe(false);
    expect(controlState(requeue, caps({ canReturnToWaitlist: false })).disabled).toBe(true);
    expect(controlState(requeue, caps({ enforcesScope: false })).disabled).toBe(false);
    expect(controlState(remove, caps({ canRemove: false })).disabled).toBe(true);
    expect(controlState(remove, caps({ enforcesScope: false })).disabled).toBe(false);
  });
  it("is not ready to bind, because no adapter exists", () => {
    expect(readyToBind(null)).toBe(false);
    expect(readyToBind(caps({ enforcesScope: false }))).toBe(false);
    expect(readyToBind(caps())).toBe(true);
  });
});
describe("the composer's draft", () => {
  const draft = (over: Partial<InviteDraft> = {}): InviteDraft => ({
    ...emptyDraft(),
    serviceId: "svc-1",
    ...over,
  });
  it("treats NO SERVICE as incomplete, and no permitted day as an error", () => {
    const noService = validateDraft(draft({ serviceId: null }));
    expect(noService.ok).toBe(false);
    expect(noService.ok === false && noService.errors.service).toBeTruthy();
    expect(validateDraft(draft({ allowedWeekdays: null })).ok).toBe(true);
    const empty = validateDraft(draft({ allowedWeekdays: [] }));
    expect(empty.ok).toBe(false);
    expect(empty.ok === false && empty.errors.days).toBeTruthy();
  });
  it("bounds the booking window", () => {
    expect(validateDraft(draft({ windowDays: 1 })).ok).toBe(true);
    expect(validateDraft(draft({ windowDays: 365 })).ok).toBe(true);
    for (const bad of [0, 366, 7.5]) {
      expect(validateDraft(draft({ windowDays: bad })).ok, `${bad}`).toBe(false);
    }
  });
  it("hands the adapter nothing at all for an invalid draft", () => {
    expect(draftToInviteInput("e1", draft({ serviceId: null }))).toBeNull();
    expect(draftToInviteInput("e1", draft())).toEqual({
      entryId: "e1",
      scope: { serviceId: "svc-1", windowDays: DEFAULT_BOOKING_WINDOW_DAYS, allowedWeekdays: null },
    });
  });
  it("refuses a service that is no longer selectable instead of widening the scope", () => {
    const withService = draft({ serviceId: "svc-gone" });
    expect(validateDraft(withService).ok).toBe(true);
    const judged = validateDraft(withService, { serviceIds: ["svc-1", "svc-2"] });
    expect(judged.ok).toBe(false);
    expect(judged.ok === false && judged.errors.service).toBeTruthy();
    expect(draftToInviteInput("e1", withService, { serviceIds: ["svc-1"] })).toBeNull();
    expect(sendState(withService, null, { serviceIds: ["svc-1"] }).disabled).toBe(true);
    expect(validateDraft(withService, { serviceIds: ["svc-gone"] }).ok).toBe(true);
    const unchosen = validateDraft(draft({ serviceId: null }), { serviceIds: [] });
    expect(unchosen.ok).toBe(false);
    expect(unchosen.ok === false && unchosen.errors.service).toBeTruthy();
  });
  it("derives the pressed preset from the value, so the two cannot disagree", () => {
    expect(activeWindowPreset(7)).toBe(7);
    expect(activeWindowPreset(9)).toBe("custom");
    expect(activeAllowedDaysPreset(null)).toBe("every");
    expect(activeAllowedDaysPreset([1, 2, 3, 4, 5])).toBe("weekdays");
    expect(activeAllowedDaysPreset([5, 4, 3, 2, 1])).toBe("weekdays");
    expect(activeAllowedDaysPreset([6, 0])).toBe("weekends");
    expect(activeAllowedDaysPreset([1, 3])).toBe("custom");
    for (const [preset, value] of Object.entries(ALLOWED_DAYS_PRESET_VALUES)) {
      expect(activeAllowedDaysPreset(value)).toBe(preset);
    }
  });
  it("renders weekdays Monday-first while keeping Sunday at index 0", () => {
    expect(WEEKDAYS_IN_DISPLAY_ORDER.map((d) => d.label)).toEqual([
      "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun",
    ]);
    expect(WEEKDAYS_IN_DISPLAY_ORDER.map((d) => d.index)).toEqual([1, 2, 3, 4, 5, 6, 0]);
    expect(WEEKDAYS_IN_DISPLAY_ORDER.find((d) => d.label === "Sun")?.index).toBe(0);
  });
  it("blocks the send for a fixable field before blaming the missing service", () => {
    const broken = sendState(draft({ windowDays: 999 }), null);
    expect(broken.disabled).toBe(true);
    expect(broken.reason).toContain("highlighted");
    const unbound = sendState(draft(), null);
    expect(unbound.disabled).toBe(true);
    expect(unbound.reason).toContain("Invite to book");
    const unscoped = sendState(draft(), caps({ enforcesScope: false }));
    expect(unscoped.disabled).toBe(true);
    expect(unscoped.reason).toContain("booking window");
  });
  it("offers presets that are all inside the bounds they claim", () => {
    for (const preset of BOOKING_WINDOW_PRESETS) {
      expect(validateDraft(draft({ windowDays: preset.days })).ok).toBe(true);
    }
  });
});
describe("the invited row describes a LIFECYCLE, never a delivery", () => {
  const DELIVERY_WORDS = /\bsent\b|\bdelivered\b|\bis out\b|\breceived\b|reached them|\bthey have a (live )?booking link\b/i;
  const INVITED_CONTEXTS: Array<[string, AdmissionContext]> = [
    ["no facts at all", {}],
    ["facts unreadable", { invitationFactsUnknown: true }],
    ["live and unused", { invitationElapsed: false, invitationRedeemed: false }],
    ["elapsed", { invitationElapsed: true, invitationRedeemed: false }],
    ["redeemed", { invitationElapsed: false, invitationRedeemed: true }],
    ["partial facts", { invitationElapsed: false }],
  ];
  it("never implies the email was sent, delivered or received", () => {
    for (const [name, context] of INVITED_CONTEXTS) {
      const detail = practitionerStatusDetail("invited", context);
      expect(detail, `${name}: "${detail}" claims delivery`).not.toMatch(DELIVERY_WORDS);
      const label = practitionerStatusLabel("invited", context);
      expect(label, `${name}: "${label}" claims delivery`).not.toMatch(DELIVERY_WORDS);
    }
  });
  it("says the invitation EXISTS when its state cannot be read", () => {
    const unknown = practitionerStatusDetail("invited", { invitationFactsUnknown: true });
    expect(unknown).toBe(
      "An invitation exists. Its current state could not be checked just now.",
    );
    expect(unknown).not.toMatch(/has been used|has not been used|ran out/i);
  });
  it("keeps the facts the row DOES carry specific", () => {
    expect(
      practitionerStatusDetail("invited", { invitationElapsed: false, invitationRedeemed: true }),
    ).toMatch(/used their invitation/i);
    expect(
      practitionerStatusDetail("invited", { invitationElapsed: true, invitationRedeemed: false }),
    ).toMatch(/ran out/i);
    expect(
      practitionerStatusDetail("invited", { invitationElapsed: false, invitationRedeemed: false }),
    ).toBe("Their invitation is active and has not been used yet.");
  });
  it("uses ONE vocabulary before the invitation exists too", () => {
    const beforeInvitation = practitionerStatusDetail("claimed", {});
    expect(beforeInvitation).toBe("Held for this studio. No invitation has been created yet.");
    expect(beforeInvitation).not.toMatch(/\bsent\b/i);
    const cannotResend = practitionerActionAvailability("resend_invitation", "claimed", {});
    expect(cannotResend.available).toBe(false);
    if (!cannotResend.available) {
      expect(cannotResend.reason).not.toMatch(/\bsent\b/i);
      expect(cannotResend.reason).toMatch(/no invitation has been created/i);
    }
  });
  it("keeps the base invited label delivery-neutral", () => {
    expect(PRACTITIONER_STATUS_LABEL.invited).toBe("Invitation created");
    expect(PRACTITIONER_STATUS_LABEL.invited).not.toMatch(DELIVERY_WORDS);
  });
  it("extends the same rule to every ACTION LABEL", () => {
    for (const [action, label] of Object.entries(PRACTITIONER_ACTION_LABEL)) {
      expect(label, `${action}: "${label}" claims delivery`).not.toMatch(DELIVERY_WORDS);
      expect(label, `${action}: "${label}" claims a previous send`).not.toMatch(
        /\bresend\b|send again/i,
      );
    }
    expect(PRACTITIONER_ACTION_LABEL.resend_invitation).toBe("Replace invitation");
  });
  it("keeps the internal identifier and its capability gate, and changes only the words", () => {
    expect(PRACTITIONER_ACTIONS).toContain("resend_invitation");
    expect(Object.keys(PRACTITIONER_ACTION_LABEL)).toContain("resend_invitation");
    expect(ACTION_CAPABILITIES.resend_invitation).toEqual(["canResend", "enforcesScope"]);
  });
  it("never claims a previous send in an action REFUSAL either", () => {
    for (const status of WAITLIST_ENTRY_STATUSES) {
      for (const action of PRACTITIONER_ACTIONS) {
        for (const [name, context] of INVITED_CONTEXTS) {
          const verdict = practitionerActionAvailability(action, status, context);
          if (verdict.available) continue;
          expect(
            verdict.reason,
            `${action}@${status} (${name}): "${verdict.reason}" claims a send`,
          ).not.toMatch(/\bresend\b|\bsent\b|send again/i);
        }
      }
    }
  });
  it("still discloses that replacing MINTS A NEW LINK and window", () => {
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/new booking link/i);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/expiry window/i);
    expect(RESEND_MINTS_A_NEW_LINK).toMatch(/earlier link stops working/i);
    expect(RESEND_MINTS_A_NEW_LINK).not.toMatch(DELIVERY_WORDS);
    expect(RESEND_MINTS_A_NEW_LINK).not.toMatch(/\bresending\b/i);
  });
});
